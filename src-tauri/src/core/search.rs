use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SearchMode {
    /// Combined Obsidian Omnisearch-style scoring across filename, tags, and content
    Omni,
    /// fzf-style fuzzy filename & relative path search
    Files,
    /// Fuzzy + substring body content search with line number & snippet
    Content,
    /// Obsidian-style #tag fuzzy filtering across all notes
    Tags,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchHit {
    pub path: String,
    pub relative_path: String,
    pub title: String,
    pub snippet: String,
    pub line: Option<usize>,
    pub tags: Vec<String>,
    pub score: i64,
    pub matched_by: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagCount {
    pub tag: String,
    pub count: usize,
}

/// Notes with this tag are put away: the Explorer leaves them out
pub const ARCHIVE_TAG: &str = "archive";

/// A note as plugins see it, without its text
#[derive(Debug, Clone, Serialize)]
pub struct NoteInfo {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    /// Unix milliseconds
    pub modified: u64,
    /// The YAML between the `---` lines
    pub frontmatter: String,
    pub tasks: Vec<NoteTask>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NoteTask {
    pub line: usize,
    pub text: String,
    pub done: bool,
}

fn note_tasks(lines: &[String]) -> Vec<NoteTask> {
    let mut fenced = false;
    let mut tasks = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        let text = line.trim_start();
        if text.starts_with("```") || text.starts_with("~~~") {
            fenced = !fenced;
        }
        let item = ["- ", "* ", "+ "].iter().find_map(|mark| text.strip_prefix(mark));
        let Some(rest) = item.filter(|_| !fenced) else { continue };
        let done = match rest.get(..4) {
            Some("[ ] ") => false,
            Some("[x] " | "[X] ") => true,
            _ => continue,
        };
        tasks.push(NoteTask { line: at + 1, text: rest[4..].trim().to_string(), done });
    }
    tasks
}

struct IndexedDoc {
    title: String,
    relative_path: String,
    raw_content: String,
    lines: Vec<String>,
    tags: Vec<String>,
    modified: Option<SystemTime>,
}

/// Centralized fzf-style fuzzy search & tag index shared across all Nib windows.
/// Supports 4 search modes: Omni, Files, Content, and Tags.
pub struct SearchIndex {
    docs: HashMap<PathBuf, IndexedDoc>,
    inline_tag_re: Regex,
    /// Folders opened as a workspace, whose notes are kept indexed
    roots: HashSet<PathBuf>,
}

/// Tags listed under `tags:` in the frontmatter, lowercased and without quotes or `#`.
fn frontmatter_tags(content: &str) -> Vec<String> {
    let mut lines = content.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Vec::new();
    }
    let clean = |raw: &str| {
        raw.trim()
            .trim_matches(|c| c == '"' || c == '\'' || c == '#')
            .to_lowercase()
    };
    let mut tags = Vec::new();
    let mut in_list = false;
    for line in lines {
        let line = line.trim_end();
        if line == "---" || line == "..." {
            return tags.into_iter().filter(|t: &String| !t.is_empty()).collect();
        }
        let item = line.trim_start();
        if in_list && (item.starts_with("- ") || item == "-") {
            tags.push(clean(item.trim_start_matches('-')));
            continue;
        }
        if !line.starts_with(char::is_whitespace) && !line.is_empty() {
            in_list = false;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        if matches!(key.to_lowercase().as_str(), "tags" | "tag") {
            let value = value.trim();
            in_list = value.is_empty();
            let separators: &[char] = if value.starts_with('[') { &[','] } else { &[',', ' '] };
            tags.extend(
                value
                    .trim_matches(|c| c == '[' || c == ']')
                    .split(separators)
                    .map(clean),
            );
        }
    }
    // Never closed, so it is not frontmatter
    Vec::new()
}

fn is_note(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(str::to_lowercase)
            .as_deref(),
        Some("md" | "markdown" | "mdx" | "txt")
    )
}

impl SearchIndex {
    pub fn new() -> Self {
        Self {
            docs: HashMap::new(),
            // Matches Obsidian-style #tag and nested #project/nib (ignoring headings / hex colors)
            inline_tag_re: Regex::new(r"(?:^|\s)#([\p{L}\p{N}_\-/]+)")
                .expect("valid inline tag regex"),
            roots: HashSet::new(),
        }
    }

    /// Indexes a workspace folder: reads notes that are new or changed and forgets deleted ones.
    pub fn index_directory(&mut self, root: &Path) {
        self.roots.insert(root.to_path_buf());
        self.reindex(root);
    }

    /// Catches up with changes made outside Nib, in `dir` or the workspace containing it.
    pub fn refresh(&mut self, dir: &Path) {
        let root = self.roots.iter().find(|root| dir.starts_with(root)).cloned();
        if let Some(root) = root {
            self.reindex(&root);
        }
    }

    fn reindex(&mut self, root: &Path) {
        let mut seen = HashSet::new();
        self.walk_and_index(root, root, 0, &mut seen);
        self.docs
            .retain(|path, _| !path.starts_with(root) || seen.contains(path));
    }

    pub fn notes(&self, root: &Path) -> Vec<NoteInfo> {
        let mut notes: Vec<NoteInfo> = self
            .docs
            .iter()
            .filter_map(|(path, doc)| {
                let relative = path.strip_prefix(root).ok()?;
                let modified = doc
                    .modified
                    .or_else(|| fs::metadata(path).and_then(|m| m.modified()).ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
                let frontmatter = doc
                    .raw_content
                    .strip_prefix("---\n")
                    .and_then(|rest| rest.split_once("\n---"))
                    .map_or("", |(yaml, _)| yaml);
                Some(NoteInfo {
                    path: relative.to_string_lossy().replace('\\', "/"),
                    title: doc.title.clone(),
                    tags: doc.tags.clone(),
                    modified: modified.map_or(0, |d| d.as_millis() as u64),
                    frontmatter: frontmatter.to_string(),
                    tasks: note_tasks(&doc.lines),
                })
            })
            .collect();
        notes.sort_by(|a, b| a.path.cmp(&b.path));
        notes
    }

    pub fn is_archived(&self, path: &Path) -> bool {
        self.docs
            .get(path)
            .is_some_and(|doc| doc.tags.iter().any(|tag| tag == ARCHIVE_TAG))
    }

    fn walk_and_index(
        &mut self,
        root: &Path,
        dir: &Path,
        depth: usize,
        seen: &mut HashSet<PathBuf>,
    ) {
        if depth > 12 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "target") {
                continue;
            }
            if path.is_dir() {
                self.walk_and_index(root, &path, depth + 1, seen);
            } else if is_note(&path) {
                seen.insert(path.clone());
                let modified = entry.metadata().and_then(|m| m.modified()).ok();
                if modified.is_some()
                    && self.docs.get(&path).is_some_and(|doc| doc.modified == modified)
                {
                    continue;
                }
                if let Ok(content) = fs::read_to_string(&path) {
                    let rel = path
                        .strip_prefix(root)
                        .unwrap_or(&path)
                        .to_string_lossy()
                        .to_string();
                    self.upsert_with_rel(&path, &rel, &content);
                    if let Some(doc) = self.docs.get_mut(&path) {
                        doc.modified = modified;
                    }
                }
            }
        }
    }

    /// Takes over a file that was just written; only notes are searched.
    pub fn upsert(&mut self, path: &Path, content: &str) {
        if !is_note(path) {
            return;
        }
        let rel = self
            .docs
            .get(path)
            .map(|d| d.relative_path.clone())
            .unwrap_or_else(|| {
                path.file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| path.to_string_lossy().to_string())
            });
        self.upsert_with_rel(path, &rel, content);
    }

    pub fn upsert_with_rel(&mut self, path: &Path, relative_path: &str, content: &str) {
        let title = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".to_string());
        let tags = self.extract_tags(content);
        let lines = content.lines().map(|l| l.to_string()).collect();

        self.docs.insert(
            path.to_path_buf(),
            IndexedDoc {
                title,
                relative_path: relative_path.to_string(),
                raw_content: content.to_string(),
                lines,
                tags,
                modified: None,
            },
        );
    }

    pub fn remove(&mut self, path: &Path) {
        self.docs.remove(path);
    }

    fn extract_tags(&self, content: &str) -> Vec<String> {
        let mut set = HashSet::new();

        // 1. YAML frontmatter
        set.extend(frontmatter_tags(content));

        // 2. Inline #tags outside fenced code blocks
        let mut in_fence = false;
        for line in content.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                in_fence = !in_fence;
                continue;
            }
            if in_fence {
                continue;
            }
            for cap in self.inline_tag_re.captures_iter(line) {
                if let Some(m) = cap.get(1) {
                    let tag = m.as_str();
                    // Skip pure hex colors like #fff or #1d1d1f
                    if (tag.len() == 3 || tag.len() == 6)
                        && tag.chars().all(|c| c.is_ascii_hexdigit())
                    {
                        continue;
                    }
                    set.insert(tag.to_lowercase());
                }
            }
        }

        let mut tags: Vec<String> = set.into_iter().collect();
        tags.sort();
        tags
    }

    pub fn list_tags(&self, query: Option<&str>, root_dir: Option<&Path>) -> Vec<TagCount> {
        let canonical_root = root_dir.map(|r| r.canonicalize().unwrap_or_else(|_| r.to_path_buf()));
        let mut counts: HashMap<String, usize> = HashMap::new();
        for (path, doc) in &self.docs {
            if let Some(ref root) = canonical_root {
                let p = path.canonicalize().unwrap_or_else(|_| path.clone());
                if !p.starts_with(root) {
                    continue;
                }
            }
            for tag in &doc.tags {
                *counts.entry(tag.clone()).or_insert(0) += 1;
            }
        }
        let q = query.unwrap_or("").trim().trim_start_matches('#');
        let mut list: Vec<(i64, TagCount)> = counts
            .into_iter()
            .filter_map(|(tag, count)| {
                if q.is_empty() {
                    Some((count as i64, TagCount { tag, count }))
                } else {
                    fuzzy_score(q, &tag).map(|s| (s, TagCount { tag, count }))
                }
            })
            .collect();

        list.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.tag.cmp(&b.1.tag)));
        list.into_iter().map(|(_, tc)| tc).collect()
    }

    pub fn search(
        &self,
        query: &str,
        mode: SearchMode,
        tag_filter: Option<&str>,
        root_dir: Option<&Path>,
        limit: usize,
    ) -> Vec<SearchHit> {
        let canonical_root = root_dir.map(|r| r.canonicalize().unwrap_or_else(|_| r.to_path_buf()));
        let q = query.trim();
        let q_chars = prepare_query_chars(q);
        let q_lower = q.to_lowercase();
        let active_tag = tag_filter
            .map(|t| t.trim().trim_start_matches('#').to_lowercase())
            .filter(|t| !t.is_empty());

        let mut hits = Vec::new();

        for (path, doc) in &self.docs {
            if let Some(ref root) = canonical_root {
                let p = path.canonicalize().unwrap_or_else(|_| path.clone());
                if !p.starts_with(root) {
                    continue;
                }
            }
            // Optional tag filter (matches exact or nested prefix like #work -> #work/nib)
            if let Some(ref tf) = active_tag {
                let has_tag = doc
                    .tags
                    .iter()
                    .any(|t| t == tf || t.starts_with(&format!("{tf}/")));
                if !has_tag {
                    continue;
                }
            }

            if q.is_empty() && hits.len() >= limit {
                continue;
            }

            match mode {
                SearchMode::Files => {
                    let score = if q_chars.is_empty() {
                        Some(1)
                    } else {
                        let s_title = fuzzy_score_prepared(&q_chars, &doc.title).map(|s| s * 3);
                        let s_rel = fuzzy_score_prepared(&q_chars, &doc.relative_path).map(|s| s * 2);
                        s_title.max(s_rel)
                    };
                    if let Some(s) = score {
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet: doc.relative_path.clone(),
                            line: None,
                            tags: doc.tags.clone(),
                            score: s,
                            matched_by: vec!["file".into()],
                        });
                    }
                }
                SearchMode::Content => {
                    if q.is_empty() {
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet: first_preview_line(&doc.raw_content),
                            line: Some(1),
                            tags: doc.tags.clone(),
                            score: 1,
                            matched_by: vec!["content".into()],
                        });
                    } else if let Some((best_score, line_no, snippet)) =
                        best_content_match(&q_chars, &q_lower, &doc.lines)
                    {
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet,
                            line: Some(line_no),
                            tags: doc.tags.clone(),
                            score: best_score,
                            matched_by: vec!["content".into()],
                        });
                    }
                }
                SearchMode::Tags => {
                    if doc.tags.is_empty() {
                        continue;
                    }
                    let tag_q = q.trim_start_matches('#');
                    let tag_q_chars = prepare_query_chars(tag_q);
                    let score = if tag_q_chars.is_empty() {
                        Some(doc.tags.len() as i64)
                    } else {
                        doc.tags
                            .iter()
                            .filter_map(|t| fuzzy_score_prepared(&tag_q_chars, t))
                            .max()
                    };
                    if let Some(s) = score {
                        let snippet = doc
                            .tags
                            .iter()
                            .map(|t| format!("#{t}"))
                            .collect::<Vec<_>>()
                            .join(" ");
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet,
                            line: None,
                            tags: doc.tags.clone(),
                            score: s,
                            matched_by: vec!["tag".into()],
                        });
                    }
                }
                SearchMode::Omni => {
                    if q.is_empty() {
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet: first_preview_line(&doc.raw_content),
                            line: None,
                            tags: doc.tags.clone(),
                            score: 1,
                            matched_by: vec!["omni".into()],
                        });
                        continue;
                    }

                    // Support inline `#tag` tokens inside Omni queries (e.g. "#work rust")
                    let mut tag_tokens = Vec::new();
                    let mut text_tokens = Vec::new();
                    for tok in q.split_whitespace() {
                        if let Some(t) = tok.strip_prefix('#') {
                            if !t.is_empty() {
                                tag_tokens.push(t.to_lowercase());
                            }
                        } else {
                            text_tokens.push(tok);
                        }
                    }

                    // If explicit #tag tokens are present, note must fuzzy-match all of them
                    let mut total_score: i64 = 0;
                    let mut matched_by = Vec::new();
                    let mut tag_ok = true;
                    for tt in &tag_tokens {
                        let tt_chars = prepare_query_chars(tt);
                        if let Some(ts) = doc
                            .tags
                            .iter()
                            .filter_map(|t| fuzzy_score_prepared(&tt_chars, t))
                            .max()
                        {
                            total_score += ts * 4;
                        } else {
                            tag_ok = false;
                            break;
                        }
                    }
                    if !tag_ok {
                        continue;
                    }
                    if !tag_tokens.is_empty() {
                        matched_by.push("tag".into());
                    }

                    let text_q = text_tokens.join(" ");
                    let mut matched_line: Option<usize> = None;
                    let mut snippet = String::new();

                    if !text_q.is_empty() {
                        let text_q_chars = prepare_query_chars(&text_q);
                        let text_q_lower = text_q.to_lowercase();
                        if let Some(fs) = fuzzy_score_prepared(&text_q_chars, &doc.title) {
                            total_score += fs * 5;
                            matched_by.push("file".into());
                        } else if let Some(ps) =
                            fuzzy_score_prepared(&text_q_chars, &doc.relative_path)
                        {
                            total_score += ps * 3;
                            matched_by.push("file".into());
                        }

                        if let Some(ts) = doc
                            .tags
                            .iter()
                            .filter_map(|t| fuzzy_score_prepared(&text_q_chars, t))
                            .max()
                        {
                            total_score += ts * 4;
                            if !matched_by.iter().any(|m| m == "tag") {
                                matched_by.push("tag".into());
                            }
                        }

                        if let Some((cs, ln, sn)) =
                            best_content_match(&text_q_chars, &text_q_lower, &doc.lines)
                        {
                            total_score += cs * 2;
                            matched_line = Some(ln);
                            snippet = sn;
                            matched_by.push("content".into());
                        }
                    }

                    if total_score > 0 {
                        if snippet.is_empty() {
                            snippet = first_preview_line(&doc.raw_content);
                        }
                        hits.push(SearchHit {
                            path: path.to_string_lossy().to_string(),
                            relative_path: doc.relative_path.clone(),
                            title: doc.title.clone(),
                            snippet,
                            line: matched_line,
                            tags: doc.tags.clone(),
                            score: total_score,
                            matched_by,
                        });
                    }
                }
            }
        }

        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
        hits.truncate(limit);
        hits
    }
}

fn prepare_query_chars(query: &str) -> Vec<char> {
    query
        .chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// fzf-inspired subsequence fuzzy matcher with bonuses for consecutive chars,
/// word boundaries (`-`, `_`, `/`, ` `, camelCase), and start-of-string matches.
pub fn fuzzy_score(query: &str, target: &str) -> Option<i64> {
    let q_chars = prepare_query_chars(query);
    fuzzy_score_prepared(&q_chars, target)
}

fn fuzzy_score_prepared(q_chars: &[char], target: &str) -> Option<i64> {
    if q_chars.is_empty() {
        return Some(1);
    }

    let mut qi = 0usize;
    let mut score: i64 = 0;
    let mut consecutive: i64 = 0;
    let mut prev_match_idx: Option<usize> = None;
    let mut prev_raw: Option<char> = None;
    let mut target_len: usize = 0;

    for (ti, tc_raw) in target.chars().enumerate() {
        target_len = ti + 1;
        let tc = if tc_raw.is_ascii() {
            tc_raw.to_ascii_lowercase()
        } else {
            tc_raw.to_lowercase().next().unwrap_or(tc_raw)
        };

        if qi < q_chars.len() && tc == q_chars[qi] {
            score += 16;
            if prev_match_idx.map(|p| p + 1 == ti).unwrap_or(false) {
                consecutive += 1;
                score += consecutive * 10;
            } else {
                consecutive = 0;
            }
            if ti == 0 {
                score += 24;
            } else if let Some(prev) = prev_raw {
                if matches!(prev, '/' | '\\' | '-' | '_' | ' ' | '.')
                    || (prev.is_lowercase() && tc_raw.is_uppercase())
                {
                    score += 18;
                }
            }
            prev_match_idx = Some(ti);
            qi += 1;
        }
        prev_raw = Some(tc_raw);
    }

    if qi == q_chars.len() {
        // Prefer shorter, tighter matches
        let length_penalty = (target_len as i64 - q_chars.len() as i64).max(0);
        Some((score - length_penalty).max(1))
    } else {
        None
    }
}

fn contains_ignore_ascii_case(haystack: &str, needle_lower_ascii: &[u8]) -> bool {
    let h = haystack.as_bytes();
    if needle_lower_ascii.is_empty() {
        return true;
    }
    if h.len() < needle_lower_ascii.len() {
        return false;
    }
    h.windows(needle_lower_ascii.len())
        .any(|w| w.eq_ignore_ascii_case(needle_lower_ascii))
}

fn best_content_match(
    q_chars: &[char],
    q_lower: &str,
    lines: &[String],
) -> Option<(i64, usize, String)> {
    let q_is_ascii = q_lower.is_ascii();
    let q_ascii_bytes = q_lower.as_bytes();
    let exact_bonus = 120 + (q_lower.len() as i64 * 12);
    let mut best: Option<(i64, usize)> = None;

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Fast exact substring bonus + fzf subsequence fallback
        let has_exact = if q_is_ascii && trimmed.is_ascii() {
            contains_ignore_ascii_case(trimmed, q_ascii_bytes)
        } else {
            trimmed.to_lowercase().contains(q_lower)
        };
        let score = if has_exact {
            Some(exact_bonus)
        } else {
            fuzzy_score_prepared(q_chars, trimmed)
        };

        if let Some(s) = score {
            if best.map(|b| s > b.0).unwrap_or(true) {
                best = Some((s, idx));
            }
        }
    }

    best.map(|(s, idx)| {
        let snippet: String = lines[idx].trim().chars().take(120).collect();
        (s, idx + 1, snippet)
    })
}

/// First line of the note itself, so a list of notes does not show "tags:" again and again.
fn first_preview_line(content: &str) -> String {
    let body = content
        .strip_prefix("---\n")
        .and_then(|rest| rest.split_once("\n---\n"))
        .map_or(content, |(_, body)| body);
    body.lines()
        .map(|line| line.trim_start_matches('#').trim())
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(120).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_index() -> SearchIndex {
        let mut idx = SearchIndex::new();
        idx.upsert_with_rel(
            Path::new("/vault/projects/nib-architecture.md"),
            "projects/nib-architecture.md",
            "---\ntags: [rust, project/nib]\n---\n# Nib Architecture\nBuilt with Tauri v2 and CodeMirror 6.\nColor #1d1d1f should not be a tag.\n```rust\n// #not_a_tag\n```\nAlso #tauri\n",
        );
        idx.upsert_with_rel(
            Path::new("/vault/daily/2026-11-21.md"),
            "daily/2026-11-21.md",
            "# Daily Note\nTesting Cloudflare R2 WebP upload pipeline. #work #cloud\n",
        );
        idx
    }

    #[test]
    fn fuzzy_matcher_scores_subsequences_and_boundaries() {
        let s1 = fuzzy_score("nibarch", "nib-architecture").expect("should match");
        let s2 = fuzzy_score("nibarch", "xxnxxixxbxxaxxrxxcxxhxx").expect("should match");
        assert!(s1 > s2);
        assert!(fuzzy_score("zzz", "nib-architecture").is_none());
    }

    #[test]
    fn extracts_frontmatter_and_inline_tags_excluding_hex_and_code() {
        let idx = sample_index();
        let tags = idx.list_tags(None, None);
        let names: Vec<&str> = tags.iter().map(|t| t.tag.as_str()).collect();
        assert!(names.contains(&"rust"));
        assert!(names.contains(&"project/nib"));
        assert!(names.contains(&"tauri"));
        assert!(names.contains(&"work"));
        assert!(!names.contains(&"1d1d1f"));
        assert!(!names.contains(&"not_a_tag"));
    }

    #[test]
    fn reads_only_the_tags_property_of_the_frontmatter() {
        let quoted = "---\naliases:\n  - other\ntags:\n  - \"AI\"\n  - 研究\n  - Archive\ncssclasses:\n  - wide\n---\n";
        assert_eq!(frontmatter_tags(quoted), ["ai", "研究", "archive"]);
        assert_eq!(frontmatter_tags("---\ntags: daily, log\n---\n"), ["daily", "log"]);
        assert_eq!(frontmatter_tags("---\ntags: [a, 'b c']\n---\n"), ["a", "b c"]);
        assert!(frontmatter_tags("---\nmytags: [a]\n---\n").is_empty());
        assert!(frontmatter_tags("---\ntags: [a]\nno end").is_empty());
    }

    #[test]
    fn describes_notes_for_plugins() {
        let mut idx = SearchIndex::new();
        let text = "---\nstatus: draft\n---\n- [ ] one\n  * [x] 二つ目\n```\n- [ ] code\n```\n- [link](x)\n";
        idx.upsert(Path::new("/vault/a/n.md"), text);
        idx.upsert(Path::new("/other/m.md"), "");
        let notes = idx.notes(Path::new("/vault"));
        assert_eq!(notes.len(), 1);
        assert_eq!((notes[0].path.as_str(), notes[0].frontmatter.as_str()), ("a/n.md", "status: draft"));
        let tasks: Vec<_> = notes[0].tasks.iter().map(|t| (t.line, t.text.as_str(), t.done)).collect();
        assert_eq!(tasks, [(4, "one", false), (5, "二つ目", true)]);
    }

    #[test]
    fn refresh_follows_changes_made_outside_the_app() {
        let root = std::env::temp_dir().join(format!("nib-index-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let (kept, gone) = (root.join("kept.md"), root.join("gone.md"));
        fs::write(&kept, "hello").unwrap();
        fs::write(&gone, "bye").unwrap();
        let mut idx = SearchIndex::new();
        idx.index_directory(&root);
        assert!(!idx.is_archived(&kept));

        fs::remove_file(&gone).unwrap();
        fs::write(&kept, "---\ntags: [archive]\n---\nhello").unwrap();
        let later = SystemTime::now() + std::time::Duration::from_secs(5);
        fs::File::options().write(true).open(&kept).unwrap().set_modified(later).unwrap();
        idx.refresh(&root);
        assert!(idx.is_archived(&kept));
        assert!(!idx.docs.contains_key(&gone));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn four_search_modes_work() {
        let idx = sample_index();

        // 1. Files mode
        let files = idx.search("nibarch", SearchMode::Files, None, None, 10);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].title, "nib-architecture");

        // 2. Content mode (returns exact matched line)
        let content = idx.search("Cloudflare R2", SearchMode::Content, None, None, 10);
        assert_eq!(content.len(), 1);
        assert_eq!(content[0].title, "2026-11-21");
        assert_eq!(content[0].line, Some(2));

        // 3. Tags mode (nested prefix filter #project -> #project/nib)
        let tagged = idx.search("", SearchMode::Tags, Some("project"), None, 10);
        assert_eq!(tagged.len(), 1);
        assert_eq!(tagged[0].title, "nib-architecture");

        // 4. Omni mode with inline #tag + text
        let omni = idx.search("#work webp", SearchMode::Omni, None, None, 10);
        assert_eq!(omni.len(), 1);
        assert_eq!(omni[0].title, "2026-11-21");

        // 5. Root dir scoping isolates unrelated vaults
        let other_vault = idx.search("nibarch", SearchMode::Files, None, Some(Path::new("/other")), 10);
        assert!(other_vault.is_empty());
    }
}
