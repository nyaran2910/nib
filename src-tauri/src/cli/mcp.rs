//! `nib mcp`: a Model Context Protocol server (JSON-RPC over stdio) for one vault.
//!
//! An R2 vault is read and written straight in R2, so an assistant needs no app and no copy of
//! the folder; apps pull its changes within seconds through the change marker. Other vaults (and
//! `--local`) use the folder.

use crate::core::config::VaultSyncState;
use crate::core::git_sync::{gh_client, parse_github_repo};
use crate::core::notes::{
    clean_rel, compare_values, folder_counts, insert_at_heading, is_note_path, link_points_to,
    links, matching_lines, note_rel, properties, rewrite_links, set_properties, tags, title,
    value_text, NoteStore,
};
use crate::core::vault_ops;
use serde_json::{json, Map, Value};
use std::io::{BufRead, Write};

const PROTOCOL: &str = "2025-06-18";

fn tool(name: &str, title: &str, description: &str, schema: Value, read_only: bool, destructive: bool) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": schema,
        "annotations": { "readOnlyHint": read_only, "destructiveHint": destructive, "openWorldHint": false }
    })
}

fn tools() -> Vec<Value> {
    vec![
        tool("vault_info", "Vault overview",
            "Name, sync mode and storage of the vault, how many notes it has, its folders and its most used tags. Call first to learn the vault.",
            json!({"type":"object","properties":{}}), true, false),
        tool("search", "Search notes",
            "Finds notes by title, text and tags (all words must match). Returns paths, titles and matching lines with line numbers.",
            json!({"type":"object","properties":{
                "query":{"type":"string","description":"Words to find. Prefix with # to find a tag."},
                "mode":{"type":"string","enum":["all","title","content","tag"],"default":"all"},
                "folder":{"type":"string","description":"Only notes in this folder"},
                "limit":{"type":"integer","default":20}
            },"required":["query"]}), true, false),
        tool("fetch", "Read a note",
            "Returns a note's text (optionally some lines), properties, tags, outgoing links, backlinks and ETag. Pass the ETag as if_match when writing to avoid overwriting someone else's edit.",
            json!({"type":"object","properties":{
                "path":{"type":"string","description":"Path in the vault, e.g. inbox/idea.md (.md may be left out)"},
                "start_line":{"type":"integer"},"end_line":{"type":"integer"},
                "backlinks":{"type":"boolean","default":true}
            },"required":["path"]}), true, false),
        tool("list_notes", "List notes",
            "Lists notes (and with include_files other files) under a folder, with title, size and modification time.",
            json!({"type":"object","properties":{
                "folder":{"type":"string","description":"Folder to list; empty for the whole vault"},
                "recursive":{"type":"boolean","default":true},
                "include_files":{"type":"boolean","default":false},
                "limit":{"type":"integer","default":500}
            }}), true, false),
        tool("create_note", "Create a note",
            "Creates a new note. Give a path, or a title (and folder) to name it. Properties become YAML frontmatter. Refuses to replace an existing note unless overwrite is true.",
            json!({"type":"object","properties":{
                "path":{"type":"string"},"title":{"type":"string"},"folder":{"type":"string"},
                "content":{"type":"string","default":""},
                "properties":{"type":"object"},
                "overwrite":{"type":"boolean","default":false}
            }}), false, false),
        tool("update_note", "Edit a note",
            "Changes a note's text. mode: replace (whole text), append, prepend (after the properties), replace_text (old_text must appear exactly once unless replace_all), insert_after_heading / insert_before_heading (heading names a section).",
            json!({"type":"object","properties":{
                "path":{"type":"string"},
                "mode":{"type":"string","enum":["replace","append","prepend","replace_text","insert_after_heading","insert_before_heading"]},
                "content":{"type":"string"},
                "old_text":{"type":"string"},"replace_all":{"type":"boolean","default":false},
                "heading":{"type":"string"},
                "if_match":{"type":"string","description":"ETag from fetch; the edit is refused if the note changed since"}
            },"required":["path","mode","content"]}), false, false),
        tool("update_properties", "Set properties",
            "Sets or removes frontmatter properties of a note (like database fields), keeping the text.",
            json!({"type":"object","properties":{
                "path":{"type":"string"},
                "set":{"type":"object","description":"Property name → value (string, number, boolean or list)"},
                "remove":{"type":"array","items":{"type":"string"}},
                "if_match":{"type":"string"}
            },"required":["path"]}), false, false),
        tool("query_notes", "Query notes like a database",
            "Filters notes by folder, tag and property conditions, sorts them and returns a table of chosen properties.",
            json!({"type":"object","properties":{
                "folder":{"type":"string"},"tag":{"type":"string"},
                "where":{"type":"array","items":{"type":"object","properties":{
                    "property":{"type":"string"},
                    "op":{"type":"string","enum":["eq","ne","contains","exists","not_exists","gt","gte","lt","lte"]},
                    "value":{}
                },"required":["property","op"]}},
                "sort":{"type":"object","properties":{"by":{"type":"string","description":"A property, or title / path / modified"},"direction":{"type":"string","enum":["asc","desc"]}}},
                "properties":{"type":"array","items":{"type":"string"},"description":"Columns to return; all when left out"},
                "limit":{"type":"integer","default":100}
            }}), true, false),
        tool("move_note", "Move or rename a note",
            "Moves or renames a note and (by default) rewrites links to it in other notes.",
            json!({"type":"object","properties":{
                "from":{"type":"string"},"to":{"type":"string"},
                "update_links":{"type":"boolean","default":true}
            },"required":["from","to"]}), false, false),
        tool("duplicate_note", "Duplicate a note",
            "Copies a note to a new path (default: the same name with “ copy”).",
            json!({"type":"object","properties":{"path":{"type":"string"},"to":{"type":"string"}},"required":["path"]}), false, false),
        tool("delete_note", "Delete a note",
            "Moves a note to the vault's .trash folder (it can be moved back with move_note).",
            json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}), false, true),
        tool("list_tags", "List tags",
            "Every tag in the vault with the number of notes that have it.",
            json!({"type":"object","properties":{"query":{"type":"string"}}}), true, false),
        tool("get_backlinks", "Backlinks",
            "Notes that link to a note, with the lines that link.",
            json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}), true, false),
        tool("recent_changes", "Recently changed notes",
            "Notes changed most recently, newest first.",
            json!({"type":"object","properties":{"limit":{"type":"integer","default":20},"since":{"type":"string","description":"RFC 3339 time"}}}), true, false),
        tool("note_history", "History of a note",
            "Commits that changed a note in the vault's GitHub history (R2 vaults with history, or GitHub vaults).",
            json!({"type":"object","properties":{"path":{"type":"string"},"limit":{"type":"integer","default":20}},"required":["path"]}), true, false),
        tool("read_version", "Read an old version",
            "A note's text as of a commit from note_history.",
            json!({"type":"object","properties":{"path":{"type":"string"},"commit":{"type":"string"}},"required":["path","commit"]}), true, false),
    ]
}

pub struct Server {
    store: NoteStore,
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn arg_bool(args: &Value, key: &str, default: bool) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(default)
}

fn arg_usize(args: &Value, key: &str, default: usize) -> usize {
    args.get(key).and_then(Value::as_u64).map(|n| n as usize).unwrap_or(default)
}

fn in_folder(path: &str, folder: Option<&str>) -> bool {
    match folder.map(|f| f.trim_matches('/')).filter(|f| !f.is_empty()) {
        Some(f) => path.starts_with(&format!("{f}/")),
        None => true,
    }
}

impl Server {
    pub fn new(store: NoteStore) -> Self {
        Self { store }
    }

    fn vault(&self) -> Option<&VaultSyncState> {
        self.store.vault.as_ref()
    }

    pub async fn call(&self, name: &str, args: &Value) -> Result<Value, String> {
        match name {
            "vault_info" => self.vault_info().await,
            "search" => self.search(args).await,
            "fetch" => self.fetch(args).await,
            "list_notes" => self.list_notes(args).await,
            "create_note" => self.create_note(args).await,
            "update_note" => self.update_note(args).await,
            "update_properties" => self.update_properties(args).await,
            "query_notes" => self.query_notes(args).await,
            "move_note" => self.move_note(args).await,
            "duplicate_note" => self.duplicate_note(args).await,
            "delete_note" => {
                let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
                let to = self.store.trash(&rel).await?;
                Ok(json!({ "deleted": rel, "moved_to": to }))
            }
            "list_tags" => self.list_tags(args).await,
            "get_backlinks" => {
                let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
                Ok(json!({ "path": rel, "backlinks": self.backlinks(&rel).await? }))
            }
            "recent_changes" => self.recent(args).await,
            "note_history" => self.history(args).await,
            "read_version" => self.read_version(args).await,
            other => Err(format!("Unknown tool: {other}")),
        }
    }

    async fn vault_info(&self) -> Result<Value, String> {
        let entries = self.store.list().await?;
        let notes = self.store.read_notes().await?;
        let mut tag_counts: std::collections::BTreeMap<String, usize> = Default::default();
        for (_, text) in &notes {
            for t in tags(text) {
                *tag_counts.entry(t).or_insert(0) += 1;
            }
        }
        let mut top: Vec<(String, usize)> = tag_counts.into_iter().collect();
        top.sort_by(|a, b| b.1.cmp(&a.1));
        top.truncate(30);
        let v = self.vault();
        Ok(json!({
            "name": v.map(|v| v.name.clone()),
            "mode": v.map(|v| v.mode.clone()),
            "storage": self.store.describe(),
            "reads_r2_directly": self.store.is_remote(),
            "history": v.filter(|v| v.history_mode != "off").and_then(|v| v.r2_github_repo.clone()),
            "notes": notes.len(),
            "files": entries.len(),
            "folders": folder_counts(&entries),
            "top_tags": top.into_iter().map(|(t, n)| json!({"tag": t, "notes": n})).collect::<Vec<_>>(),
        }))
    }

    async fn search(&self, args: &Value) -> Result<Value, String> {
        let query = arg_str(args, "query").ok_or("query is required")?.trim().to_string();
        let mode = arg_str(args, "mode").unwrap_or("all");
        let folder = arg_str(args, "folder");
        let limit = arg_usize(args, "limit", 20);
        let words: Vec<String> = query.split_whitespace().map(|w| w.to_lowercase()).collect();
        let mut hits: Vec<(i64, Value)> = Vec::new();
        for (entry, text) in self.store.read_notes().await? {
            if !in_folder(&entry.path, folder) {
                continue;
            }
            let t = title(&entry.path, text.as_str());
            let note_tags: Vec<String> = tags(&text).into_iter().map(|t| t.to_lowercase()).collect();
            let (title_l, path_l, text_l) = (t.to_lowercase(), entry.path.to_lowercase(), text.to_lowercase());
            let mut score = 0i64;
            let mut all = true;
            for w in &words {
                let tag_word = w.strip_prefix('#');
                let found = match (mode, tag_word) {
                    (_, Some(tag)) => note_tags.iter().any(|x| x == tag || x.starts_with(&format!("{tag}/"))),
                    ("tag", None) => note_tags.iter().any(|x| x.contains(w.as_str())),
                    ("title", _) => title_l.contains(w.as_str()) || path_l.contains(w.as_str()),
                    ("content", _) => text_l.contains(w.as_str()),
                    _ => title_l.contains(w.as_str()) || path_l.contains(w.as_str()) || text_l.contains(w.as_str()) || note_tags.iter().any(|x| x == w),
                };
                if !found {
                    all = false;
                    break;
                }
                if title_l.contains(w.as_str()) {
                    score += 10;
                }
                if path_l.contains(w.as_str()) {
                    score += 3;
                }
                score += text_l.matches(w.as_str()).count().min(20) as i64;
            }
            if !all {
                continue;
            }
            let first_word = words.iter().find(|w| !w.starts_with('#')).cloned().unwrap_or_default();
            let lines = if first_word.is_empty() { Vec::new() } else { matching_lines(&text, &first_word, 3) };
            hits.push((score, json!({
                "path": entry.path,
                "title": t,
                "modified": entry.modified,
                "matches": lines.into_iter().map(|(n, l)| json!({"line": n, "text": l})).collect::<Vec<_>>(),
            })));
        }
        hits.sort_by(|a, b| b.0.cmp(&a.0));
        let total = hits.len();
        Ok(json!({ "total": total, "results": hits.into_iter().take(limit).map(|(_, v)| v).collect::<Vec<_>>() }))
    }

    async fn backlinks(&self, rel: &str) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        for (entry, text) in self.store.read_notes().await? {
            if entry.path == rel {
                continue;
            }
            if links(&text).iter().any(|l| link_points_to(l, &entry.path, rel)) {
                let stem = std::path::Path::new(rel).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                let lines: Vec<Value> = text
                    .lines()
                    .enumerate()
                    .filter(|(_, l)| links(l).iter().any(|x| link_points_to(x, &entry.path, rel)) || l.contains(&stem))
                    .take(3)
                    .map(|(i, l)| json!({"line": i + 1, "text": l.trim()}))
                    .collect();
                out.push(json!({ "path": entry.path, "title": title(&entry.path, &text), "lines": lines }));
            }
        }
        Ok(out)
    }

    async fn fetch(&self, args: &Value) -> Result<Value, String> {
        let raw = arg_str(args, "path").ok_or("path is required")?;
        let rel = if self.store.read(&clean_rel(raw)?).await?.is_some() { clean_rel(raw)? } else { note_rel(raw)? };
        let (text, etag) = self.store.read(&rel).await?.ok_or_else(|| format!("{rel} was not found."))?;
        let total = text.lines().count();
        let body = match (args.get("start_line").and_then(Value::as_u64), args.get("end_line").and_then(Value::as_u64)) {
            (None, None) => text.clone(),
            (s, e) => {
                let s = s.unwrap_or(1).max(1) as usize;
                let e = e.map(|e| e as usize).unwrap_or(total).min(total);
                text.lines().skip(s - 1).take(e.saturating_sub(s - 1)).collect::<Vec<_>>().join("\n")
            }
        };
        let backlinks = if arg_bool(args, "backlinks", true) { self.backlinks(&rel).await? } else { Vec::new() };
        Ok(json!({
            "path": rel,
            "title": title(&rel, &text),
            "etag": etag,
            "lines": total,
            "properties": properties(&text),
            "tags": tags(&text),
            "links": links(&text),
            "backlinks": backlinks,
            "content": body,
        }))
    }

    async fn list_notes(&self, args: &Value) -> Result<Value, String> {
        let folder = arg_str(args, "folder").map(|f| f.trim_matches('/').to_string());
        let recursive = arg_bool(args, "recursive", true);
        let files = arg_bool(args, "include_files", false);
        let limit = arg_usize(args, "limit", 500);
        let entries = self.store.list().await?;
        let mut out = Vec::new();
        for e in entries {
            if !files && !is_note_path(&e.path) {
                continue;
            }
            let parent = e.path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
            let ok = match folder.as_deref().filter(|f| !f.is_empty()) {
                Some(f) => if recursive { e.path.starts_with(&format!("{f}/")) } else { parent == f },
                None => recursive || parent.is_empty(),
            };
            if ok {
                out.push(json!({ "path": e.path, "size": e.size, "modified": e.modified }));
            }
        }
        let total = out.len();
        out.truncate(limit);
        Ok(json!({ "total": total, "notes": out }))
    }

    async fn create_note(&self, args: &Value) -> Result<Value, String> {
        let rel = match arg_str(args, "path") {
            Some(p) => note_rel(p)?,
            None => {
                let t = arg_str(args, "title").ok_or("path or title is required")?;
                let safe: String = t.chars().map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '-' } else { c }).collect();
                let folder = arg_str(args, "folder").map(|f| f.trim_matches('/').to_string()).filter(|f| !f.is_empty());
                note_rel(&match folder { Some(f) => format!("{f}/{safe}"), None => safe })?
            }
        };
        let mut content = arg_str(args, "content").unwrap_or("").to_string();
        if let Some(Value::Object(props)) = args.get("properties") {
            content = set_properties(&content, props, &[]);
        }
        if arg_str(args, "path").is_none() && !content.trim_start().starts_with("# ") && split_has_no_title(&content) {
            if let Some(t) = arg_str(args, "title") {
                content = insert_title(&content, t);
            }
        }
        let if_match = if arg_bool(args, "overwrite", false) { None } else { Some("") };
        let etag = self.store.write(&rel, &content, if_match).await.map_err(|e| {
            if e.contains("changed since") { format!("{rel} already exists. Use update_note, or overwrite: true.") } else { e }
        })?;
        Ok(json!({ "created": rel, "etag": etag }))
    }

    async fn update_note(&self, args: &Value) -> Result<Value, String> {
        let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
        let mode = arg_str(args, "mode").ok_or("mode is required")?;
        let content = args.get("content").and_then(Value::as_str).unwrap_or("");
        let (text, etag) = self.store.read(&rel).await?.ok_or_else(|| format!("{rel} was not found. Use create_note."))?;
        if let Some(expected) = arg_str(args, "if_match") {
            if expected.trim_matches('"') != etag {
                return Err(format!("{rel} changed since it was read. Fetch it again."));
            }
        }
        let next = match mode {
            "replace" => content.to_string(),
            "append" => {
                let mut t = text.clone();
                if !t.is_empty() && !t.ends_with('\n') {
                    t.push('\n');
                }
                t.push_str(content);
                if !t.ends_with('\n') {
                    t.push('\n');
                }
                t
            }
            "prepend" => {
                let (fm, body) = crate::core::notes::split_frontmatter(&text);
                let mut block = content.to_string();
                if !block.ends_with('\n') {
                    block.push('\n');
                }
                match fm {
                    Some(fm) => format!("---\n{fm}---\n{block}{body}"),
                    None => format!("{block}{text}"),
                }
            }
            "replace_text" => {
                let old = arg_str(args, "old_text").ok_or("old_text is required for replace_text")?;
                let count = text.matches(old).count();
                if count == 0 {
                    return Err("old_text was not found in the note.".to_string());
                }
                if count > 1 && !arg_bool(args, "replace_all", false) {
                    return Err(format!("old_text appears {count} times; add more context or set replace_all."));
                }
                text.replace(old, content)
            }
            "insert_after_heading" | "insert_before_heading" => {
                let heading = arg_str(args, "heading").ok_or("heading is required")?;
                insert_at_heading(&text, heading, content, mode == "insert_after_heading")?
            }
            other => return Err(format!("Unknown mode: {other}")),
        };
        let new_etag = self.store.write(&rel, &next, Some(&etag)).await?;
        Ok(json!({ "updated": rel, "etag": new_etag, "lines": next.lines().count() }))
    }

    async fn update_properties(&self, args: &Value) -> Result<Value, String> {
        let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
        let (text, etag) = self.store.read(&rel).await?.ok_or_else(|| format!("{rel} was not found."))?;
        if let Some(expected) = arg_str(args, "if_match") {
            if expected.trim_matches('"') != etag {
                return Err(format!("{rel} changed since it was read. Fetch it again."));
            }
        }
        let set = args.get("set").and_then(Value::as_object).cloned().unwrap_or_default();
        let remove: Vec<String> = args
            .get("remove")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        let next = set_properties(&text, &set, &remove);
        let new_etag = self.store.write(&rel, &next, Some(&etag)).await?;
        Ok(json!({ "updated": rel, "etag": new_etag, "properties": properties(&next) }))
    }

    async fn query_notes(&self, args: &Value) -> Result<Value, String> {
        let folder = arg_str(args, "folder");
        let tag = arg_str(args, "tag").map(|t| t.trim_start_matches('#').to_lowercase());
        let conditions = args.get("where").and_then(Value::as_array).cloned().unwrap_or_default();
        let columns: Option<Vec<String>> = args
            .get("properties")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect());
        let limit = arg_usize(args, "limit", 100);
        let mut rows: Vec<(Map<String, Value>, Value)> = Vec::new();
        for (entry, text) in self.store.read_notes().await? {
            if !in_folder(&entry.path, folder) {
                continue;
            }
            let note_tags: Vec<String> = tags(&text).into_iter().map(|t| t.to_lowercase()).collect();
            if let Some(t) = &tag {
                if !note_tags.iter().any(|x| x == t || x.starts_with(&format!("{t}/"))) {
                    continue;
                }
            }
            let props = properties(&text);
            let ok = conditions.iter().all(|c| {
                let key = c.get("property").and_then(Value::as_str).unwrap_or("");
                let op = c.get("op").and_then(Value::as_str).unwrap_or("eq");
                let want = c.get("value").cloned().unwrap_or(Value::Null);
                let have = props.get(key).cloned().unwrap_or(Value::Null);
                match op {
                    "exists" => !have.is_null(),
                    "not_exists" => have.is_null(),
                    "contains" => match &have {
                        Value::Array(items) => items.iter().any(|i| value_text(i).eq_ignore_ascii_case(&value_text(&want))),
                        other => value_text(other).to_lowercase().contains(&value_text(&want).to_lowercase()),
                    },
                    "ne" => compare_values(&have, &want) != std::cmp::Ordering::Equal,
                    "gt" => !have.is_null() && compare_values(&have, &want) == std::cmp::Ordering::Greater,
                    "gte" => !have.is_null() && compare_values(&have, &want) != std::cmp::Ordering::Less,
                    "lt" => !have.is_null() && compare_values(&have, &want) == std::cmp::Ordering::Less,
                    "lte" => !have.is_null() && compare_values(&have, &want) != std::cmp::Ordering::Greater,
                    _ => compare_values(&have, &want) == std::cmp::Ordering::Equal,
                }
            });
            if !ok {
                continue;
            }
            let mut row = Map::new();
            row.insert("path".into(), Value::String(entry.path.clone()));
            row.insert("title".into(), Value::String(title(&entry.path, &text)));
            row.insert("modified".into(), Value::String(entry.modified.clone()));
            row.insert("tags".into(), json!(tags(&text)));
            let mut shown = Map::new();
            for (k, v) in &props {
                if columns.as_ref().is_none_or(|c| c.contains(k)) {
                    shown.insert(k.clone(), v.clone());
                }
            }
            row.insert("properties".into(), Value::Object(shown));
            let sort_key = match args.get("sort").and_then(|s| s.get("by")).and_then(Value::as_str) {
                Some("title") => Value::String(title(&entry.path, &text)),
                Some("path") => Value::String(entry.path.clone()),
                Some("modified") | None => Value::String(entry.modified.clone()),
                Some(p) => props.get(p).cloned().unwrap_or(Value::Null),
            };
            rows.push((row, sort_key));
        }
        let desc = args.get("sort").and_then(|s| s.get("direction")).and_then(Value::as_str) == Some("desc")
            || (args.get("sort").is_none());
        rows.sort_by(|a, b| {
            let o = compare_values(&a.1, &b.1);
            if desc { o.reverse() } else { o }
        });
        let total = rows.len();
        Ok(json!({ "total": total, "rows": rows.into_iter().take(limit).map(|(r, _)| Value::Object(r)).collect::<Vec<_>>() }))
    }

    async fn move_note(&self, args: &Value) -> Result<Value, String> {
        let raw_from = arg_str(args, "from").ok_or("from is required")?;
        let from = if self.store.read(&clean_rel(raw_from)?).await?.is_some() { clean_rel(raw_from)? } else { note_rel(raw_from)? };
        let mut to = clean_rel(arg_str(args, "to").ok_or("to is required")?)?;
        if is_note_path(&from) && !is_note_path(&to) {
            to = note_rel(&to)?;
        }
        self.store.rename(&from, &to).await?;
        let mut updated = Vec::new();
        if arg_bool(args, "update_links", true) && is_note_path(&from) {
            for (entry, text) in self.store.read_notes().await? {
                if entry.path == to {
                    continue;
                }
                let next = rewrite_links(&text, &entry.path, &from, &to);
                if next != text {
                    self.store.write(&entry.path, &next, Some(&entry.etag)).await?;
                    updated.push(entry.path);
                }
            }
        }
        Ok(json!({ "moved": from, "to": to, "links_updated_in": updated }))
    }

    async fn duplicate_note(&self, args: &Value) -> Result<Value, String> {
        let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
        let (text, _) = self.store.read(&rel).await?.ok_or_else(|| format!("{rel} was not found."))?;
        let to = match arg_str(args, "to") {
            Some(t) => note_rel(t)?,
            None => {
                let stem = rel.trim_end_matches(".md");
                let mut n = 1;
                loop {
                    let candidate = if n == 1 { format!("{stem} copy.md") } else { format!("{stem} copy {n}.md") };
                    if self.store.read(&candidate).await?.is_none() {
                        break candidate;
                    }
                    n += 1;
                }
            }
        };
        let etag = self.store.write(&to, &text, Some("")).await?;
        Ok(json!({ "created": to, "etag": etag }))
    }

    async fn list_tags(&self, args: &Value) -> Result<Value, String> {
        let q = arg_str(args, "query").map(|q| q.trim_start_matches('#').to_lowercase());
        let mut counts: std::collections::BTreeMap<String, usize> = Default::default();
        for (_, text) in self.store.read_notes().await? {
            for t in tags(&text) {
                if q.as_ref().is_none_or(|q| t.to_lowercase().contains(q)) {
                    *counts.entry(t).or_insert(0) += 1;
                }
            }
        }
        let mut list: Vec<(String, usize)> = counts.into_iter().collect();
        list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        Ok(json!({ "tags": list.into_iter().map(|(t, n)| json!({"tag": t, "notes": n})).collect::<Vec<_>>() }))
    }

    async fn recent(&self, args: &Value) -> Result<Value, String> {
        let limit = arg_usize(args, "limit", 20);
        let since = arg_str(args, "since").unwrap_or("");
        let mut entries: Vec<_> = self.store.list().await?.into_iter().filter(|e| is_note_path(&e.path) && e.modified.as_str() >= since).collect();
        entries.sort_by(|a, b| b.modified.cmp(&a.modified));
        entries.truncate(limit);
        Ok(json!({ "notes": entries.into_iter().map(|e| json!({"path": e.path, "modified": e.modified, "size": e.size})).collect::<Vec<_>>() }))
    }

    /// The GitHub repository that keeps this vault's history, with its branch and token.
    fn history_repo(&self) -> Result<(String, String, Option<String>), String> {
        let v = self.vault().ok_or("This vault has no history.")?;
        let (repo, branch) = if v.mode == "r2" && v.history_mode != "off" {
            (v.r2_github_repo.clone(), v.r2_github_branch.clone())
        } else if v.mode == "github" {
            (v.github_repo.clone(), v.github_branch.clone())
        } else {
            (None, String::new())
        };
        let repo = repo.ok_or("This vault keeps no history in GitHub.")?;
        let (owner, name) = parse_github_repo(&repo)?;
        let token = vault_ops::vault_credentials(&v.id).github_token;
        Ok((format!("https://api.github.com/repos/{owner}/{name}"), if branch.is_empty() { "main".into() } else { branch }, token))
    }

    async fn history(&self, args: &Value) -> Result<Value, String> {
        let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
        let limit = arg_usize(args, "limit", 20).min(100);
        let (api, branch, token) = self.history_repo()?;
        let client = gh_client(token.as_deref())?;
        let mut url = reqwest::Url::parse(&format!("{api}/commits")).map_err(|e| e.to_string())?;
        url.query_pairs_mut().append_pair("path", &rel).append_pair("sha", &branch).append_pair("per_page", &limit.to_string());
        let resp = client.get(url).send().await.map_err(|e| format!("GitHub network error: {e}"))?;
        let status = resp.status();
        let raw = resp.bytes().await.map_err(|e| format!("GitHub answer: {e}"))?;
        let body: Value = serde_json::from_slice(&raw).map_err(|e| format!("GitHub answer: {e}"))?;
        if !status.is_success() {
            return Err(format!("GitHub ({status}): {}", body.get("message").and_then(Value::as_str).unwrap_or("")));
        }
        let commits: Vec<Value> = body
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|c| json!({
                        "commit": c["sha"],
                        "date": c["commit"]["author"]["date"],
                        "message": c["commit"]["message"],
                    }))
                    .collect()
            })
            .unwrap_or_default();
        Ok(json!({ "path": rel, "commits": commits }))
    }

    async fn read_version(&self, args: &Value) -> Result<Value, String> {
        let rel = note_rel(arg_str(args, "path").ok_or("path is required")?)?;
        let commit = arg_str(args, "commit").ok_or("commit is required")?;
        let (api, _, token) = self.history_repo()?;
        let client = gh_client(token.as_deref())?;
        let mut url = reqwest::Url::parse(&format!("{api}/contents")).map_err(|e| e.to_string())?;
        if let Ok(mut seg) = url.path_segments_mut() {
            seg.extend(rel.split('/'));
        }
        url.query_pairs_mut().append_pair("ref", commit);
        let resp = client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/vnd.github.raw+json")
            .send()
            .await
            .map_err(|e| format!("GitHub network error: {e}"))?;
        let status = resp.status();
        let text = resp.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("{rel} is not in commit {commit} ({status})."));
        }
        Ok(json!({ "path": rel, "commit": commit, "content": text }))
    }
}

fn split_has_no_title(content: &str) -> bool {
    !crate::core::notes::split_frontmatter(content).1.trim_start().starts_with("# ")
}

fn insert_title(content: &str, title: &str) -> String {
    let (fm, body) = crate::core::notes::split_frontmatter(content);
    let body = if body.trim().is_empty() { String::new() } else { format!("\n{body}") };
    match fm {
        Some(fm) => format!("---\n{fm}---\n# {title}\n{body}"),
        None => format!("# {title}\n{body}"),
    }
}

fn instructions(server: &Server) -> String {
    let name = server.vault().map(|v| v.name.clone()).unwrap_or_else(|| "this folder".into());
    format!(
        "Notes of the Nib vault “{name}” ({}). Paths are relative to the vault, e.g. inbox/idea.md. \
Start with vault_info or search, read with fetch, and pass fetch's etag as if_match when you edit. \
Properties are YAML frontmatter; query_notes filters notes on them like a database. Deleting moves \
notes to .trash. Links are [[wiki links]] or relative Markdown links; move_note keeps them working.",
        server.store.describe()
    )
}

/// Serves MCP on stdin/stdout until stdin closes.
pub fn serve(store: NoteStore) -> Result<(), String> {
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|e| e.to_string())?;
    let server = Server::new(store);
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":e.to_string()}});
                writeln!(stdout, "{err}").ok();
                stdout.flush().ok();
                continue;
            }
        };
        let id = req.get("id").cloned();
        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
        let params = req.get("params").cloned().unwrap_or(Value::Null);
        let result: Result<Value, (i64, String)> = match method {
            "initialize" => Ok(json!({
                "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
                "capabilities": { "tools": { "listChanged": false }, "resources": {} },
                "serverInfo": { "name": "nib", "title": "Nib notes", "version": env!("CARGO_PKG_VERSION") },
                "instructions": instructions(&server),
            })),
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": tools() })),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                Ok(match rt.block_on(server.call(name, &args)) {
                    Ok(v) => json!({
                        "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }],
                        "structuredContent": v,
                        "isError": false
                    }),
                    Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
                })
            }
            "resources/list" => match rt.block_on(server.store.list()) {
                Ok(entries) => Ok(json!({ "resources": entries.into_iter().filter(|e| is_note_path(&e.path)).take(1000).map(|e| json!({
                    "uri": format!("nib:///{}", e.path),
                    "name": e.path,
                    "mimeType": "text/markdown",
                })).collect::<Vec<_>>() })),
                Err(e) => Err((-32603, e)),
            },
            "resources/read" => {
                let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
                let rel = uri.trim_start_matches("nib:///").to_string();
                match rt.block_on(server.store.read(&rel)) {
                    Ok(Some((text, _))) => Ok(json!({ "contents": [{ "uri": uri, "mimeType": "text/markdown", "text": text }] })),
                    Ok(None) => Err((-32002, format!("{rel} was not found"))),
                    Err(e) => Err((-32603, e)),
                }
            }
            m if m.starts_with("notifications/") => continue,
            _ => Err((-32601, format!("Method not found: {method}"))),
        };
        let Some(id) = id else { continue };
        let reply = match result {
            Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
            Err((code, message)) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }),
        };
        writeln!(stdout, "{reply}").map_err(|e| e.to_string())?;
        stdout.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}
