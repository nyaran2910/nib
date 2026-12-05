//! What Shortcuts asks of Nib on iOS (`src-tauri/ios/NibIntents.swift`). Swift sends one JSON
//! request and gets one JSON reply. Reading and writing notes happens here, so it also works while
//! the app stays in the background; what needs the window (open a note, search) waits in a queue
//! that the window takes with `take_intents`.
//!
//! Notes are named by their path inside the vault ("Folder/Note.md"), which stays the same when
//! iOS moves the app's data to a new place.
#![cfg_attr(not(target_os = "ios"), allow(dead_code))]

use crate::core::config::{expand_tilde, load_local_state};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

const DEFAULT_LIMIT: usize = 50;
const MAX_DEPTH: usize = 12;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    /// Notes by their IDs, or the latest ones whose path matches `query`
    Notes {
        query: Option<String>,
        ids: Option<Vec<String>>,
        limit: Option<usize>,
    },
    /// Folders by their IDs, or all whose path matches `query`
    Folders {
        query: Option<String>,
        ids: Option<Vec<String>>,
    },
    /// Notes whose name or text contains `query`
    Find { query: String, limit: Option<usize> },
    Read { id: String },
    Create {
        name: Option<String>,
        folder: Option<String>,
        content: Option<String>,
        /// Name for a note without one, in the user's language
        untitled: Option<String>,
        open: Option<bool>,
    },
    Add {
        id: String,
        text: String,
        at_start: Option<bool>,
    },
    Open { id: String },
    Search { query: Option<String> },
    Memo,
}

/// What the window is asked to do; it takes these with `take_intents`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WindowRequest {
    Open { path: String, write: bool },
    Search { query: String },
    Memo,
    /// Notes changed on disk
    Changed,
}

static PENDING: Mutex<Vec<WindowRequest>> = Mutex::new(Vec::new());

fn queue(request: WindowRequest) {
    if let Ok(mut pending) = PENDING.lock() {
        if !pending.contains(&request) {
            pending.push(request);
        }
    }
}

pub fn take_pending() -> Vec<WindowRequest> {
    PENDING.lock().map(|mut p| std::mem::take(&mut *p)).unwrap_or_default()
}

#[derive(Debug, PartialEq)]
pub struct IntentError {
    /// "no_vault" | "not_found" | "bad_path" | "io" | "bad_request"
    pub code: &'static str,
    pub message: String,
}

impl IntentError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

fn io_error(e: std::io::Error) -> IntentError {
    IntentError::new("io", e.to_string())
}

/// Runs one request and returns the reply, and whether the window has something new to take.
pub fn handle(request: &str) -> (String, bool) {
    let before = PENDING.lock().map(|p| p.len()).unwrap_or(0);
    let reply = serde_json::from_str::<Request>(request)
        .map_err(|e| IntentError::new("bad_request", e.to_string()))
        .and_then(|req| handle_in(&vault_root()?, req));
    let after = PENDING.lock().map(|p| p.len()).unwrap_or(0);
    let body = match reply {
        Ok(value) => value,
        Err(e) => json!({ "error": e.message, "code": e.code }),
    };
    (body.to_string(), after != before)
}

/// The vault this device opens.
fn vault_root() -> Result<PathBuf, IntentError> {
    let vault = load_local_state().vault;
    let root = vault
        .vault_path
        .filter(|_| vault.initialized)
        .map(|p| expand_tilde(&p))
        .filter(|p| p.is_dir());
    root.ok_or_else(|| IntentError::new("no_vault", "Set up a vault in Nib first."))
}

pub fn handle_in(root: &Path, request: Request) -> Result<Value, IntentError> {
    match request {
        Request::Notes { query, ids, limit } => {
            let notes = match ids {
                Some(ids) => ids
                    .iter()
                    .filter_map(|id| resolve(root, id).ok().filter(|p| p.is_file()))
                    .filter_map(|p| note_ref(root, &p))
                    .collect(),
                None => {
                    let query = query.unwrap_or_default().to_lowercase();
                    let mut notes: Vec<NoteRef> = all_notes(root)
                        .into_iter()
                        .filter(|n| n.id.to_lowercase().contains(query.trim()))
                        .collect();
                    notes.sort_by(|a, b| b.modified.cmp(&a.modified));
                    notes.truncate(limit.unwrap_or(DEFAULT_LIMIT));
                    notes
                }
            };
            Ok(json!({ "notes": notes }))
        }
        Request::Folders { query, ids } => {
            let mut folders = Vec::new();
            collect_folders(root, root, 0, &mut folders);
            folders.sort();
            let folders: Vec<String> = match ids {
                Some(ids) => ids.into_iter().filter(|id| folders.contains(id)).collect(),
                None => {
                    let query = query.unwrap_or_default().to_lowercase();
                    folders
                        .into_iter()
                        .filter(|f| f.to_lowercase().contains(query.trim()))
                        .collect()
                }
            };
            Ok(json!({ "folders": folders }))
        }
        Request::Find { query, limit } => Ok(json!({ "notes": find(root, &query, limit) })),
        Request::Read { id } => {
            let path = existing_note(root, &id)?;
            Ok(json!({ "text": fs::read_to_string(path).map_err(io_error)? }))
        }
        Request::Create {
            name,
            folder,
            content,
            untitled,
            open,
        } => {
            let dir = match folder.as_deref().map(str::trim).filter(|f| !f.is_empty()) {
                Some(folder) => resolve(root, folder)?,
                None => root.to_path_buf(),
            };
            fs::create_dir_all(&dir).map_err(io_error)?;
            let untitled = untitled.unwrap_or_else(|| "Untitled".to_string());
            let path = free_note_path(&dir, &note_name(name.as_deref(), &untitled));
            fs::write(&path, content.unwrap_or_default()).map_err(io_error)?;
            queue(WindowRequest::Changed);
            if open.unwrap_or(false) {
                queue(WindowRequest::Open {
                    path: path.to_string_lossy().to_string(),
                    write: true,
                });
            }
            Ok(json!({ "note": note_ref(root, &path) }))
        }
        Request::Add { id, text, at_start } => {
            let path = existing_note(root, &id)?;
            let before = fs::read_to_string(&path).map_err(io_error)?;
            let after = if at_start.unwrap_or(false) {
                prepend(&before, &text)
            } else {
                append(&before, &text)
            };
            fs::write(&path, after).map_err(io_error)?;
            queue(WindowRequest::Changed);
            Ok(json!({ "note": note_ref(root, &path) }))
        }
        Request::Open { id } => {
            let path = existing_note(root, &id)?;
            queue(WindowRequest::Open {
                path: path.to_string_lossy().to_string(),
                write: false,
            });
            Ok(json!({}))
        }
        Request::Search { query } => {
            queue(WindowRequest::Search {
                query: query.unwrap_or_default(),
            });
            Ok(json!({}))
        }
        Request::Memo => {
            queue(WindowRequest::Memo);
            Ok(json!({}))
        }
    }
}

#[derive(Debug, Serialize)]
pub struct NoteRef {
    /// Path inside the vault, e.g. "Folder/Note.md"
    pub id: String,
    pub name: String,
    /// Folder inside the vault, "" for the top
    pub folder: String,
    #[serde(skip)]
    modified: u128,
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(rel.to_string_lossy().replace('\\', "/"))
}

fn note_ref(root: &Path, path: &Path) -> Option<NoteRef> {
    let id = relative(root, path)?;
    let folder = id.rsplit_once('/').map_or("", |(dir, _)| dir).to_string();
    let modified = fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis());
    Some(NoteRef {
        name: path.file_stem()?.to_string_lossy().to_string(),
        id,
        folder,
        modified,
    })
}

/// A path inside the vault; one that leads out of it is refused.
fn resolve(root: &Path, id: &str) -> Result<PathBuf, IntentError> {
    let rel = Path::new(id.trim().trim_start_matches('/'));
    let inside = rel.components().all(|c| matches!(c, Component::Normal(_)));
    if !inside || rel.as_os_str().is_empty() {
        return Err(IntentError::new("bad_path", format!("\"{id}\" is not in the vault.")));
    }
    Ok(root.join(rel))
}

fn existing_note(root: &Path, id: &str) -> Result<PathBuf, IntentError> {
    let path = resolve(root, id)?;
    if path.is_file() {
        Ok(path)
    } else {
        Err(IntentError::new("not_found", format!("\"{id}\" was not found.")))
    }
}

fn is_note(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(str::to_lowercase)
            .as_deref(),
        Some("md" | "markdown")
    )
}

fn skipped(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "node_modules" | "target")
}

fn walk(dir: &Path, depth: usize, visit: &mut dyn FnMut(&Path, bool)) {
    if depth > MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if skipped(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            visit(&path, true);
            walk(&path, depth + 1, visit);
        } else {
            visit(&path, false);
        }
    }
}

fn all_notes(root: &Path) -> Vec<NoteRef> {
    let mut notes = Vec::new();
    walk(root, 0, &mut |path, is_dir| {
        if !is_dir && is_note(path) {
            notes.extend(note_ref(root, path));
        }
    });
    notes
}

fn collect_folders(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    walk(dir, depth, &mut |path, is_dir| {
        if is_dir {
            out.extend(relative(root, path));
        }
    });
}

/// Notes whose name, then whose text, contains the words; the latest first within each.
fn find(root: &Path, query: &str, limit: Option<usize>) -> Vec<NoteRef> {
    let query = query.trim().to_lowercase();
    let mut named = Vec::new();
    let mut written = Vec::new();
    for note in all_notes(root) {
        if note.name.to_lowercase().contains(&query) {
            named.push(note);
        } else if fs::read_to_string(root.join(&note.id))
            .is_ok_and(|text| text.to_lowercase().contains(&query))
        {
            written.push(note);
        }
    }
    named.sort_by(|a, b| b.modified.cmp(&a.modified));
    written.sort_by(|a, b| b.modified.cmp(&a.modified));
    named.extend(written);
    named.truncate(limit.unwrap_or(DEFAULT_LIMIT));
    named
}

/// A file name from what the user typed: no folders, no ".md" twice.
fn note_name(typed: Option<&str>, untitled: &str) -> String {
    let typed = typed.unwrap_or("").trim();
    let typed = typed
        .strip_suffix(".md")
        .or_else(|| typed.strip_suffix(".markdown"))
        .unwrap_or(typed);
    let clean: String = typed
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':') || c.is_control() { '-' } else { c })
        .collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    if clean.is_empty() {
        untitled.to_string()
    } else {
        clean.to_string()
    }
}

/// "Name.md", or "Name 2.md" and on when that is taken.
fn free_note_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(format!("{name}.md"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| dir.join(format!("{name} {n}.md")))
        .find(|p| !p.exists())
        .unwrap_or(first)
}

fn with_newline(text: &str) -> String {
    if text.ends_with('\n') {
        text.to_string()
    } else {
        format!("{text}\n")
    }
}

/// The text on lines of its own at the end.
fn append(note: &str, text: &str) -> String {
    let gap = if note.is_empty() || note.ends_with('\n') { "" } else { "\n" };
    format!("{note}{gap}{}", with_newline(text))
}

/// The text on lines of its own at the start, after the properties.
fn prepend(note: &str, text: &str) -> String {
    let at = frontmatter_end(note).unwrap_or(0);
    format!("{}{}{}", &note[..at], with_newline(text), &note[at..])
}

/// Where the text after the frontmatter ("---" ... "---") starts.
fn frontmatter_end(note: &str) -> Option<usize> {
    let mut lines = note.split_inclusive('\n');
    if lines.next()?.trim_end() != "---" {
        return None;
    }
    let mut at = note.find('\n')? + 1;
    for line in lines {
        at += line.len();
        if line.trim_end() == "---" {
            return Some(at);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The queue is shared, so tests that fill it run one at a time
    static SERIAL: Mutex<()> = Mutex::new(());

    fn vault() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nib-intents-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("Work/Old")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join("Groceries.md"), "- milk\n").unwrap();
        fs::write(dir.join("Work/Plan.md"), "---\ntags: work\n---\n# Plan\n\nShip the app").unwrap();
        fs::write(dir.join(".git/HEAD.md"), "hidden").unwrap();
        dir
    }

    fn run(root: &Path, request: Value) -> Value {
        handle_in(root, serde_json::from_value(request).unwrap()).unwrap()
    }

    #[test]
    fn notes_are_named_by_their_path_in_the_vault() {
        let root = vault();
        let all = run(&root, json!({ "op": "notes" }));
        let mut ids: Vec<&str> = all["notes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        ids.sort();
        assert_eq!(ids, ["Groceries.md", "Work/Plan.md"]);

        let plan = run(&root, json!({ "op": "notes", "query": "plan" }));
        assert_eq!(plan["notes"][0], json!({ "id": "Work/Plan.md", "name": "Plan", "folder": "Work" }));
        let some = run(&root, json!({ "op": "notes", "ids": ["Work/Plan.md", "Gone.md", "../x.md"] }));
        assert_eq!(some["notes"].as_array().unwrap().len(), 1);
        assert_eq!(run(&root, json!({ "op": "folders" }))["folders"], json!(["Work", "Work/Old"]));
    }

    #[test]
    fn new_notes_never_replace_one() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let root = vault();
        let made = run(&root, json!({ "op": "create", "name": "Groceries", "content": "eggs" }));
        assert_eq!(made["note"]["id"], "Groceries 2.md");
        assert_eq!(fs::read_to_string(root.join("Groceries 2.md")).unwrap(), "eggs");

        let untitled = run(&root, json!({ "op": "create", "folder": "Inbox/Today", "untitled": "無題" }));
        assert_eq!(untitled["note"]["id"], "Inbox/Today/無題.md");
        let named = run(&root, json!({ "op": "create", "name": "a/b: c.md" }));
        assert_eq!(named["note"]["id"], "a-b- c.md");

        let outside = handle_in(&root, serde_json::from_value(json!({ "op": "create", "folder": "../out" })).unwrap());
        assert_eq!(outside.unwrap_err().code, "bad_path");
    }

    #[test]
    fn text_is_added_on_lines_of_its_own() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(append("", "a"), "a\n");
        assert_eq!(append("x", "a"), "x\na\n");
        assert_eq!(append("x\n", "a\n"), "x\na\n");
        assert_eq!(prepend("x\n", "a"), "a\nx\n");
        assert_eq!(prepend("---\nt: 1\n---\nbody\n", "a"), "---\nt: 1\n---\na\nbody\n");
        assert_eq!(prepend("---\nnot closed\n", "a"), "a\n---\nnot closed\n");

        let root = vault();
        run(&root, json!({ "op": "add", "id": "Work/Plan.md", "text": "- [ ] test", "at_start": true }));
        let text = run(&root, json!({ "op": "read", "id": "Work/Plan.md" }));
        assert_eq!(text["text"], "---\ntags: work\n---\n- [ ] test\n# Plan\n\nShip the app");
        let missing = handle_in(&root, serde_json::from_value(json!({ "op": "add", "id": "Nope.md", "text": "a" })).unwrap());
        assert_eq!(missing.unwrap_err().code, "not_found");
    }

    #[test]
    fn find_looks_at_names_then_text() {
        let root = vault();
        fs::write(root.join("Shipping.md"), "boxes").unwrap();
        let found = run(&root, json!({ "op": "find", "query": "SHIP" }));
        let ids: Vec<&str> = found["notes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["Shipping.md", "Work/Plan.md"]);
    }

    #[test]
    fn the_window_is_asked_once_for_each_thing() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let root = vault();
        take_pending();
        run(&root, json!({ "op": "add", "id": "Groceries.md", "text": "eggs" }));
        run(&root, json!({ "op": "add", "id": "Groceries.md", "text": "bread" }));
        run(&root, json!({ "op": "open", "id": "Groceries.md" }));
        run(&root, json!({ "op": "search", "query": "milk" }));
        let pending = take_pending();
        assert_eq!(pending.len(), 3);
        assert_eq!(pending[0], WindowRequest::Changed);
        assert_eq!(
            serde_json::to_value(&pending[1]).unwrap(),
            json!({ "op": "open", "path": root.join("Groceries.md").to_string_lossy(), "write": false })
        );
        assert!(take_pending().is_empty());
    }
}
