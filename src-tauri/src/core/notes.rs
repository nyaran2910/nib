#![cfg_attr(mobile, allow(dead_code))]
//! Notes of a vault for the command line and the MCP server: in the vault's folder, or straight
//! in Cloudflare R2 so an assistant on any machine can work with them.
//!
//! Every write returns the note's new ETag (MD5 of its bytes); passing it back as `if_match`
//! refuses the write when someone changed the note meanwhile. Writes to R2 touch the vault's
//! change marker, so open apps pull them within seconds.

use crate::core::config::VaultSyncState;
use crate::core::git_sync::should_skip_rel_path;
use crate::core::r2_sync::{md5_hex, normalize_r2_prefix, touch_head};
use crate::providers::storage::{ConditionalObject, R2StorageProvider};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

pub const TRASH_DIR: &str = ".trash";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Entry {
    pub path: String,
    pub size: u64,
    pub modified: String,
    pub etag: String,
}

enum Backend {
    Local(PathBuf),
    R2 { r2: R2StorageProvider, prefix: String },
}

pub struct NoteStore {
    backend: Backend,
    /// R2: notes read so far by ETag, so search reads only what changed
    cache: Mutex<HashMap<String, (String, String)>>,
    pub vault: Option<VaultSyncState>,
}

pub fn is_note_path(rel: &str) -> bool {
    let lower = rel.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

/// A path inside the vault: relative, without `..`, with `/` separators.
pub fn clean_rel(raw: &str) -> Result<String, String> {
    let rel = raw.trim().trim_start_matches("./").trim_start_matches('/').replace('\\', "/");
    if rel.is_empty() {
        return Err("A note path is required.".to_string());
    }
    if !Path::new(&rel).components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("“{raw}” is not a path inside the vault."));
    }
    Ok(rel)
}

/// Adds `.md` when a note path has no extension.
pub fn note_rel(raw: &str) -> Result<String, String> {
    let rel = clean_rel(raw)?;
    let has_ext = Path::new(&rel).extension().is_some();
    Ok(if has_ext { rel } else { format!("{rel}.md") })
}

fn hidden(rel: &str) -> bool {
    should_skip_rel_path(rel) || rel.split('/').any(|seg| seg.starts_with('.'))
}

impl NoteStore {
    pub fn local(root: PathBuf, vault: Option<VaultSyncState>) -> Self {
        Self { backend: Backend::Local(root), cache: Mutex::new(HashMap::new()), vault }
    }

    pub fn r2(r2: R2StorageProvider, vault: VaultSyncState) -> Self {
        let prefix = normalize_r2_prefix(&vault.r2_prefix);
        Self { backend: Backend::R2 { r2, prefix }, cache: Mutex::new(HashMap::new()), vault: Some(vault) }
    }

    pub fn is_remote(&self) -> bool {
        matches!(self.backend, Backend::R2 { .. })
    }

    pub fn describe(&self) -> String {
        match &self.backend {
            Backend::Local(root) => root.display().to_string(),
            Backend::R2 { r2, prefix } => format!("r2://{}/{}", r2.bucket, prefix),
        }
    }

    fn key(prefix: &str, rel: &str) -> String {
        if prefix.is_empty() { rel.to_string() } else { format!("{prefix}/{rel}") }
    }

    /// Every file of the vault (hidden folders such as `.git`, `.trash` and `.nib-sync` left out).
    pub async fn list(&self) -> Result<Vec<Entry>, String> {
        match &self.backend {
            Backend::Local(root) => {
                let mut out = Vec::new();
                walk_local(root, root, &mut out);
                out.sort_by(|a, b| a.path.cmp(&b.path));
                Ok(out)
            }
            Backend::R2 { r2, prefix } => {
                let lp = if prefix.is_empty() { String::new() } else { format!("{prefix}/") };
                let mut out: Vec<Entry> = r2
                    .list_objects(&lp)
                    .await
                    .map_err(|e| e.to_string())?
                    .into_iter()
                    .filter_map(|o| {
                        let rel = o.key.strip_prefix(&lp)?.to_string();
                        (!rel.is_empty() && !rel.ends_with('/') && !hidden(&rel)).then_some(Entry {
                            path: rel,
                            size: o.size,
                            modified: o.last_modified,
                            etag: o.etag,
                        })
                    })
                    .collect();
                out.sort_by(|a, b| a.path.cmp(&b.path));
                Ok(out)
            }
        }
    }

    /// A note's text and ETag; `None` when there is no such file.
    pub async fn read(&self, rel: &str) -> Result<Option<(String, String)>, String> {
        let rel = clean_rel(rel)?;
        let bytes = match &self.backend {
            Backend::Local(root) => match fs::read(root.join(&rel)) {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(format!("Failed to read {rel}: {e}")),
            },
            Backend::R2 { r2, prefix } => {
                match r2.get_object_if_changed(&Self::key(prefix, &rel), None).await.map_err(|e| e.to_string())? {
                    ConditionalObject::Found { bytes, .. } => bytes,
                    ConditionalObject::Missing => return Ok(None),
                    ConditionalObject::NotModified => return Ok(None),
                }
            }
        };
        let etag = md5_hex(&bytes);
        let text = String::from_utf8(bytes).map_err(|_| format!("{rel} is not text."))?;
        Ok(Some((text, etag)))
    }

    /// Every note with its text. R2 downloads only notes changed since they were last read,
    /// thirty-two at a time.
    pub async fn read_notes(&self) -> Result<Vec<(Entry, String)>, String> {
        let entries: Vec<Entry> = self.list().await?.into_iter().filter(|e| is_note_path(&e.path)).collect();
        let mut out = Vec::with_capacity(entries.len());
        let mut missing = Vec::new();
        for entry in entries {
            let cached = self
                .cache
                .lock()
                .ok()
                .and_then(|c| c.get(&entry.path).filter(|(etag, _)| *etag == entry.etag).map(|(_, t)| t.clone()));
            match cached {
                Some(t) => out.push((entry, t)),
                None => missing.push(entry),
            }
        }
        match &self.backend {
            Backend::Local(_) => {
                for entry in missing {
                    if let Some((t, _)) = self.read(&entry.path).await? {
                        out.push((entry, t));
                    }
                }
            }
            Backend::R2 { r2, prefix } => {
                let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(32));
                let mut set = tokio::task::JoinSet::new();
                for entry in missing {
                    let (r2, key, sem) = (r2.clone(), Self::key(prefix, &entry.path), sem.clone());
                    set.spawn(async move {
                        let _permit = sem.acquire_owned().await.map_err(|e| e.to_string())?;
                        let bytes = r2.get_object(&key).await.map_err(|e| e.to_string())?;
                        Ok::<_, String>((entry, String::from_utf8_lossy(&bytes).to_string()))
                    });
                }
                while let Some(res) = set.join_next().await {
                    let (entry, text) = res.map_err(|e| e.to_string())??;
                    if let Ok(mut c) = self.cache.lock() {
                        c.insert(entry.path.clone(), (entry.etag.clone(), text.clone()));
                    }
                    out.push((entry, text));
                }
                out.sort_by(|a, b| a.0.path.cmp(&b.0.path));
            }
        }
        Ok(out)
    }

    /// Writes a file. With `if_match`, only when the file still has that ETag (empty string:
    /// only when it does not exist yet). Returns the new ETag.
    pub async fn write(&self, rel: &str, text: &str, if_match: Option<&str>) -> Result<String, String> {
        let rel = clean_rel(rel)?;
        if let Some(expected) = if_match {
            let current = self.read(&rel).await?.map(|(_, etag)| etag).unwrap_or_default();
            if current != expected.trim_matches('"') {
                return Err(format!(
                    "{rel} changed since it was read (ETag {current}). Fetch it again and retry."
                ));
            }
        }
        let bytes = text.as_bytes().to_vec();
        let etag = md5_hex(&bytes);
        match &self.backend {
            Backend::Local(root) => {
                let full = root.join(&rel);
                if let Some(parent) = full.parent() {
                    fs::create_dir_all(parent).map_err(|e| format!("Failed to create folder for {rel}: {e}"))?;
                }
                fs::write(&full, &bytes).map_err(|e| format!("Failed to write {rel}: {e}"))?;
            }
            Backend::R2 { r2, prefix } => {
                r2.put_object(&Self::key(prefix, &rel), content_type(&rel), bytes)
                    .await
                    .map_err(|e| e.to_string())?;
                touch_head(r2, prefix).await?;
                if let Ok(mut c) = self.cache.lock() {
                    c.insert(rel.clone(), (etag.clone(), text.to_string()));
                }
            }
        }
        Ok(etag)
    }

    async fn remove(&self, rel: &str) -> Result<(), String> {
        match &self.backend {
            Backend::Local(root) => {
                let full = root.join(rel);
                fs::remove_file(&full).map_err(|e| format!("Failed to delete {rel}: {e}"))?;
                let mut dir = full.parent();
                while let Some(d) = dir {
                    if d == root.as_path() || fs::remove_dir(d).is_err() {
                        break;
                    }
                    dir = d.parent();
                }
                Ok(())
            }
            Backend::R2 { r2, prefix } => {
                r2.delete_object(&Self::key(prefix, rel)).await.map_err(|e| e.to_string())?;
                touch_head(r2, prefix).await?;
                if let Ok(mut c) = self.cache.lock() {
                    c.remove(rel);
                }
                Ok(())
            }
        }
    }

    /// Moves a note to `.trash/<date>/` inside the vault, where it can be taken back from.
    pub async fn trash(&self, rel: &str) -> Result<String, String> {
        let rel = clean_rel(rel)?;
        let (text, _) = self.read(&rel).await?.ok_or_else(|| format!("{rel} was not found."))?;
        let target = format!("{TRASH_DIR}/{}/{rel}", Utc::now().format("%Y-%m-%d"));
        self.write(&target, &text, None).await?;
        self.remove(&rel).await?;
        Ok(target)
    }

    /// Renames or moves a file.
    pub async fn rename(&self, from: &str, to: &str) -> Result<(), String> {
        let (from, to) = (clean_rel(from)?, clean_rel(to)?);
        if from == to {
            return Ok(());
        }
        if self.read(&to).await?.is_some() {
            return Err(format!("{to} already exists."));
        }
        let (text, _) = self.read(&from).await?.ok_or_else(|| format!("{from} was not found."))?;
        self.write(&to, &text, Some("")).await?;
        self.remove(&from).await
    }
}

fn walk_local(root: &Path, dir: &Path, out: &mut Vec<Entry>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(rel) = path.strip_prefix(root) else { continue };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if hidden(&rel) {
            continue;
        }
        if path.is_dir() {
            walk_local(root, &path, out);
        } else if let Ok(meta) = entry.metadata() {
            let modified = meta
                .modified()
                .ok()
                .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
                .unwrap_or_default();
            // Notes are small and their ETag is what writes are checked against; other files
            // (pictures) are only listed, so their size and time stand in
            let etag = if is_note_path(&rel) {
                fs::read(&path).map(|b| md5_hex(&b)).unwrap_or_default()
            } else {
                format!("{}-{}", meta.len(), modified)
            };
            out.push(Entry { path: rel, size: meta.len(), modified, etag });
        }
    }
}

fn content_type(rel: &str) -> &'static str {
    if is_note_path(rel) {
        "text/markdown; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/// `(frontmatter without the fences, body)`.
pub fn split_frontmatter(text: &str) -> (Option<&str>, &str) {
    let rest = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n"));
    let Some(rest) = rest else { return (None, text) };
    let mut offset = 0;
    for line in rest.split_inclusive('\n') {
        if line.trim_end() == "---" {
            return (Some(&rest[..offset]), &rest[offset + line.len()..]);
        }
        offset += line.len();
    }
    (None, text)
}

fn yaml_scalar(raw: &str) -> Value {
    let t = raw.trim();
    if t.is_empty() || t == "~" || t == "null" {
        return Value::Null;
    }
    if (t.starts_with('"') && t.ends_with('"') && t.len() >= 2) || (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2) {
        return Value::String(t[1..t.len() - 1].to_string());
    }
    match t {
        "true" | "yes" => return Value::Bool(true),
        "false" | "no" => return Value::Bool(false),
        _ => {}
    }
    if let Ok(n) = t.parse::<i64>() {
        return Value::from(n);
    }
    if let Ok(f) = t.parse::<f64>() {
        if f.is_finite() {
            return Value::from(f);
        }
    }
    if t.starts_with('[') && t.ends_with(']') {
        let inner = &t[1..t.len() - 1];
        if inner.trim().is_empty() {
            return Value::Array(Vec::new());
        }
        return Value::Array(inner.split(',').map(yaml_scalar).collect());
    }
    Value::String(t.to_string())
}

/// Properties of a note: the simple YAML Nib and Obsidian write (`key: value`, `key: [a, b]`,
/// and lists of `- item`).
pub fn properties(text: &str) -> Map<String, Value> {
    let mut map = Map::new();
    let Some(fm) = split_frontmatter(text).0 else { return map };
    let mut current_list: Option<String> = None;
    for line in fm.lines() {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        let indented = line.starts_with(' ') || line.starts_with('\t');
        if indented || line.starts_with("- ") {
            if let (Some(key), Some(item)) = (current_list.as_ref(), line.trim().strip_prefix("- ")) {
                if let Some(Value::Array(items)) = map.get_mut(key) {
                    items.push(yaml_scalar(item));
                }
            }
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_string();
            if v.trim().is_empty() {
                map.insert(key.clone(), Value::Array(Vec::new()));
                current_list = Some(key);
            } else {
                map.insert(key, yaml_scalar(v));
                current_list = None;
            }
        }
    }
    // A key with nothing under it was not a list
    for v in map.values_mut() {
        if matches!(v, Value::Array(a) if a.is_empty()) {
            *v = Value::Null;
        }
    }
    map
}

fn yaml_value(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => {
            let plain = !s.is_empty()
                && !s.contains([':', '#', '[', ']', '{', '}', ',', '"', '\'', '\n'])
                && !s.starts_with(['-', '?', '!', '&', '*', '>', '|', '%', '@', ' '])
                && !matches!(s.as_str(), "true" | "false" | "yes" | "no" | "null")
                && s.parse::<f64>().is_err();
            if plain { s.clone() } else { serde_json::to_string(s).unwrap_or_default() }
        }
        Value::Array(items) => format!("[{}]", items.iter().map(yaml_value).collect::<Vec<_>>().join(", ")),
        Value::Object(_) => serde_json::to_string(v).unwrap_or_default(),
    }
}

/// Sets and removes properties, keeping the order and the body.
pub fn set_properties(text: &str, set: &Map<String, Value>, remove: &[String]) -> String {
    let (fm, body) = split_frontmatter(text);
    let mut lines: Vec<String> = Vec::new();
    let mut done: Vec<String> = Vec::new();
    let mut skipping_list = false;
    if let Some(fm) = fm {
        for line in fm.lines() {
            let indented = line.starts_with(' ') || line.starts_with('\t') || line.starts_with("- ");
            if indented && skipping_list {
                continue;
            }
            skipping_list = false;
            let key = (!indented).then(|| line.split_once(':').map(|(k, _)| k.trim().to_string())).flatten();
            match key {
                Some(k) if remove.contains(&k) => skipping_list = true,
                Some(k) if set.contains_key(&k) => {
                    lines.push(format!("{k}: {}", yaml_value(&set[&k])).trim_end().to_string());
                    done.push(k);
                    skipping_list = true;
                }
                _ => lines.push(line.to_string()),
            }
        }
    }
    for (k, v) in set {
        if !done.contains(k) {
            lines.push(format!("{k}: {}", yaml_value(v)).trim_end().to_string());
        }
    }
    if lines.is_empty() {
        return body.to_string();
    }
    format!("---\n{}\n---\n{}", lines.join("\n"), body)
}

/// `#tags` in the text (outside code) and `tags:` in the properties, without `#`.
pub fn tags(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    match properties(text).get("tags") {
        Some(Value::Array(items)) => out.extend(items.iter().filter_map(Value::as_str).map(str::to_string)),
        Some(Value::String(s)) => out.extend(s.split([',', ' ']).filter(|t| !t.is_empty()).map(str::to_string)),
        _ => {}
    }
    let body = split_frontmatter(text).1;
    let mut in_code = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if in_code {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        let mut in_tick = false;
        while i < chars.len() {
            if chars[i] == '`' {
                in_tick = !in_tick;
            } else if !in_tick && chars[i] == '#' && (i == 0 || chars[i - 1].is_whitespace()) {
                let tag: String = chars[i + 1..]
                    .iter()
                    .take_while(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '/'))
                    .collect();
                let is_hex = tag.len() >= 3 && tag.chars().all(|c| c.is_ascii_hexdigit());
                if !tag.is_empty() && !tag.chars().all(|c| c.is_ascii_digit()) && !is_hex {
                    i += tag.chars().count();
                    out.push(tag);
                }
            }
            i += 1;
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.into_iter().map(|t| t.trim_start_matches('#').to_string()).filter(|t| seen.insert(t.to_lowercase())).collect()
}

/// The title: `title` property, the first `# heading`, or the file name.
pub fn title(rel: &str, text: &str) -> String {
    if let Some(Value::String(t)) = properties(text).get("title") {
        return t.clone();
    }
    for line in split_frontmatter(text).1.lines() {
        if let Some(h) = line.strip_prefix("# ") {
            return h.trim().to_string();
        }
    }
    Path::new(rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// Targets of `[[wiki links]]` and `[text](relative.md)` links, as written.
pub fn links(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find("[[") {
        let after = &rest[i + 2..];
        let Some(end) = after.find("]]") else { break };
        let target = after[..end].split(['|', '#']).next().unwrap_or("").trim();
        if !target.is_empty() {
            out.push(target.to_string());
        }
        rest = &after[end + 2..];
    }
    let mut rest = text;
    while let Some(i) = rest.find("](") {
        let after = &rest[i + 2..];
        let Some(end) = after.find(')') else { break };
        let target = after[..end].split(['#', ' ']).next().unwrap_or("").trim();
        if !target.contains("://") && !target.is_empty() && is_note_path(target) {
            out.push(target.to_string());
        }
        rest = &after[end + 1..];
    }
    out
}

/// Whether a link written in `from` points at `target` (both vault paths).
pub fn link_points_to(link: &str, from: &str, target: &str) -> bool {
    let decoded = link.replace("%20", " ");
    let target_stem = target.trim_end_matches(".md").trim_end_matches(".markdown");
    if !decoded.ends_with(".md") && !decoded.ends_with(".markdown") {
        // Wiki link: a name or a path without extension
        let name = decoded.trim_start_matches('/');
        return target_stem == name || target_stem.rsplit('/').next() == Some(name);
    }
    let base = Path::new(from).parent().unwrap_or(Path::new(""));
    let mut parts: Vec<String> = Vec::new();
    for comp in base.join(&decoded).components() {
        match comp {
            Component::ParentDir => {
                parts.pop();
            }
            Component::Normal(p) => parts.push(p.to_string_lossy().to_string()),
            _ => {}
        }
    }
    parts.join("/") == target
}

/// Rewrites links in `text` (a note at `from`) that point at `old` so they point at `new`.
pub fn rewrite_links(text: &str, from: &str, old: &str, new: &str) -> String {
    let mut out = text.to_string();
    for link in links(text) {
        if !link_points_to(&link, from, old) {
            continue;
        }
        let replacement = if link.ends_with(".md") || link.ends_with(".markdown") {
            relative_path(from, new)
        } else if link.contains('/') {
            new.trim_end_matches(".md").to_string()
        } else {
            Path::new(new).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
        };
        out = out.replace(&format!("[[{link}"), &format!("[[{replacement}"));
        out = out.replace(&format!("]({link}"), &format!("]({replacement}"));
    }
    out
}

/// `to` written relative to the folder of `from`.
pub fn relative_path(from: &str, to: &str) -> String {
    let from_dir: Vec<&str> = from.split('/').collect::<Vec<_>>()[..from.split('/').count().saturating_sub(1)].to_vec();
    let to_parts: Vec<&str> = to.split('/').collect();
    let common = from_dir.iter().zip(&to_parts).take_while(|(a, b)| a == b).count();
    let mut out: Vec<String> = vec!["..".to_string(); from_dir.len() - common];
    out.extend(to_parts[common..].iter().map(|s| s.replace(' ', "%20")));
    out.join("/")
}

/// Lines with their number (1-based) that contain `query`, ignoring case.
pub fn matching_lines(text: &str, query: &str, max: usize) -> Vec<(usize, String)> {
    let q = query.to_lowercase();
    text.lines()
        .enumerate()
        .filter(|(_, l)| l.to_lowercase().contains(&q))
        .take(max)
        .map(|(i, l)| (i + 1, l.trim().chars().take(200).collect()))
        .collect()
}

/// Inserts `content` after (or before) the section that starts with `heading`.
pub fn insert_at_heading(text: &str, heading: &str, content: &str, after: bool) -> Result<String, String> {
    let want = heading.trim().trim_start_matches('#').trim().to_lowercase();
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    let level_of = |l: &str| -> Option<usize> {
        let t = l.trim_end();
        let hashes = t.chars().take_while(|c| *c == '#').count();
        (hashes > 0 && hashes <= 6 && t[hashes..].starts_with(' ')).then_some(hashes)
    };
    let start = lines
        .iter()
        .position(|l| level_of(l).is_some() && l.trim().trim_start_matches('#').trim().to_lowercase() == want)
        .ok_or_else(|| format!("No heading “{heading}” in the note."))?;
    let level = level_of(lines[start]).unwrap_or(1);
    let insert_at = if after {
        let mut end = start + 1;
        while end < lines.len() && !level_of(lines[end]).is_some_and(|l| l <= level) {
            end += 1;
        }
        end
    } else {
        start
    };
    let mut block = content.to_string();
    if !block.ends_with('\n') {
        block.push('\n');
    }
    let mut out = String::new();
    for (i, l) in lines.iter().enumerate() {
        if i == insert_at {
            if after && !out.ends_with("\n\n") && !out.is_empty() {
                if !out.ends_with('\n') {
                    out.push('\n');
                }
            }
            out.push_str(&block);
        }
        out.push_str(l);
    }
    if insert_at >= lines.len() {
        if !out.ends_with('\n') && !out.is_empty() {
            out.push('\n');
        }
        out.push_str(&block);
    }
    Ok(out)
}

/// Compares two property values for queries.
pub fn compare_values(a: &Value, b: &Value) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64().partial_cmp(&y.as_f64()).unwrap_or(Ordering::Equal),
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Greater,
        (_, Value::Null) => Ordering::Less,
        _ => value_text(a).to_lowercase().cmp(&value_text(b).to_lowercase()),
    }
}

pub fn value_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// Folder → number of notes in it, for an overview.
pub fn folder_counts(entries: &[Entry]) -> BTreeMap<String, usize> {
    let mut map = BTreeMap::new();
    for e in entries.iter().filter(|e| is_note_path(&e.path)) {
        let folder = e.path.rsplit_once('/').map(|(f, _)| f.to_string()).unwrap_or_default();
        *map.entry(folder).or_insert(0) += 1;
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn properties_are_read_and_written_back() {
        let text = "---\ntitle: Plan\ntags:\n  - work\n  - q1\ndue: 2026-12-20\n---\n# Plan\nbody\n";
        let props = properties(text);
        assert_eq!(props["title"], Value::String("Plan".into()));
        assert_eq!(props["tags"], serde_json::json!(["work", "q1"]));
        let mut set = Map::new();
        set.insert("status".into(), Value::String("done".into()));
        set.insert("title".into(), Value::String("Plan: v2".into()));
        let out = set_properties(text, &set, &["tags".to_string()]);
        assert_eq!(out, "---\ntitle: \"Plan: v2\"\ndue: 2026-12-20\nstatus: done\n---\n# Plan\nbody\n");
        assert_eq!(properties(&out)["title"], Value::String("Plan: v2".into()));
    }

    #[test]
    fn tags_come_from_text_and_properties_but_not_code() {
        let text = "---\ntags: [a, b]\n---\nsee #idea and #b, not `#code` or #fff or #123\n```\n#nope\n```\n";
        assert_eq!(tags(text), vec!["a", "b", "idea"]);
    }

    #[test]
    fn moving_a_note_rewrites_links_to_it() {
        let from = "daily/today.md";
        let text = "[plan](../projects/plan.md) and [[plan]] and [[projects/plan|the plan]]";
        let out = rewrite_links(text, from, "projects/plan.md", "archive/plan-2026.md");
        assert_eq!(out, "[plan](../archive/plan-2026.md) and [[plan-2026]] and [[archive/plan-2026|the plan]]");
    }

    #[test]
    fn text_goes_under_a_heading() {
        let text = "# A\none\n## B\ntwo\n# C\nthree\n";
        assert_eq!(insert_at_heading(text, "A", "new", true).unwrap(), "# A\none\n## B\ntwo\nnew\n# C\nthree\n");
        assert_eq!(insert_at_heading(text, "## B", "new", true).unwrap(), "# A\none\n## B\ntwo\nnew\n# C\nthree\n");
        assert_eq!(insert_at_heading(text, "C", "new", false).unwrap(), "# A\none\n## B\ntwo\nnew\n# C\nthree\n");
        assert!(insert_at_heading(text, "Z", "x", true).is_err());
    }

    #[test]
    fn paths_stay_inside_the_vault() {
        assert!(clean_rel("../etc/passwd").is_err());
        assert_eq!(note_rel("/inbox/idea").unwrap(), "inbox/idea.md");
    }
}
