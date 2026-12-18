use crate::core::archive;
use crate::core::config::expand_tilde;
use crate::core::search::{SearchHit, SearchIndex, SearchMode, TagCount};
use crate::state::AppState;
use regex::Regex;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};

#[derive(Debug, Clone, Serialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_hidden: bool,
    pub is_ignored: bool,
    /// Last modification in Unix milliseconds
    pub modified: u64,
    /// A note with the archive tag, or a folder marked archived in its `.nib/config.toml`
    pub is_archived: bool,
    pub children: Vec<FileNode>,
}

const ALWAYS_NO_RECURSE_DIRS: &[&str] = &[".git"];
const MAX_ENTRIES_IN_IGNORED_DIR: usize = 120;

#[derive(Debug, Clone)]
struct GitIgnoreRule {
    regex: Regex,
    negated: bool,
    dir_only: bool,
    match_basename: bool,
    base_rel: String,
}

fn glob_to_regex(pattern: &str, anchored: bool) -> Option<Regex> {
    let mut rx = String::new();
    if anchored {
        rx.push('^');
    } else {
        rx.push_str("(^|/)");
    }
    let chars: Vec<char> = pattern.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    if i + 2 < chars.len() && chars[i + 2] == '/' {
                        rx.push_str("(.*/)?");
                        i += 3;
                    } else {
                        rx.push_str(".*");
                        i += 2;
                    }
                } else {
                    rx.push_str("[^/]*");
                    i += 1;
                }
            }
            '?' => {
                rx.push_str("[^/]");
                i += 1;
            }
            '.' | '+' | '(' | ')' | '|' | '^' | '$' | '{' | '}' | '[' | ']' | '\\' => {
                rx.push('\\');
                rx.push(chars[i]);
                i += 1;
            }
            c => {
                rx.push(c);
                i += 1;
            }
        }
    }
    rx.push('$');
    Regex::new(&rx).ok()
}

fn load_gitignore_rules(dir: &Path, base_rel: &str) -> Vec<GitIgnoreRule> {
    let gitignore_path = dir.join(".gitignore");
    let Ok(raw) = fs::read_to_string(&gitignore_path) else {
        return Vec::new();
    };
    let mut rules = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let (negated, mut pat) = if let Some(rest) = trimmed.strip_prefix('!') {
            (true, rest)
        } else {
            (false, trimmed)
        };
        let dir_only = pat.ends_with('/');
        if dir_only {
            pat = pat.trim_end_matches('/');
        }
        let anchored = pat.starts_with('/');
        if anchored {
            pat = pat.trim_start_matches('/');
        }
        if pat.is_empty() {
            continue;
        }
        let has_slash = pat.contains('/');
        let match_basename = !anchored && !has_slash;
        if let Some(regex) = glob_to_regex(pat, anchored || has_slash) {
            rules.push(GitIgnoreRule {
                regex,
                negated,
                dir_only,
                match_basename,
                base_rel: base_rel.to_string(),
            });
        }
    }
    rules
}

fn is_gitignored(rules: &[GitIgnoreRule], rel_path: &str, name: &str, is_dir: bool) -> bool {
    let mut ignored = false;
    for rule in rules {
        if rule.dir_only && !is_dir {
            continue;
        }
        let sub_rel = if rule.base_rel.is_empty() {
            rel_path
        } else if let Some(rest) = rel_path.strip_prefix(&format!("{}/", rule.base_rel)) {
            rest
        } else {
            continue;
        };
        let candidate = if rule.match_basename { name } else { sub_rel };
        if rule.regex.is_match(candidate) {
            ignored = !rule.negated;
        }
    }
    ignored
}

fn build_tree(
    dir: &Path,
    rel_prefix: &str,
    depth: usize,
    parent_ignored: bool,
    inherited_rules: &[GitIgnoreRule],
) -> Result<Vec<FileNode>, String> {
    if depth > 12 || (parent_ignored && depth > 4) {
        return Ok(Vec::new());
    }

    let mut rules = inherited_rules.to_vec();
    let local_rules = load_gitignore_rules(dir, rel_prefix);
    if !local_rules.is_empty() {
        rules.extend(local_rules);
    }

    let mut dirs = Vec::new();
    let mut files = Vec::new();

    let entries = fs::read_dir(dir).map_err(|e| format!("Failed to read directory: {e}"))?;
    let mut count = 0usize;
    for entry in entries.flatten() {
        if parent_ignored && count >= MAX_ENTRIES_IN_IGNORED_DIR {
            break;
        }
        count += 1;

        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = path.is_dir();
        let rel_path = if rel_prefix.is_empty() {
            name.clone()
        } else {
            format!("{rel_prefix}/{name}")
        };

        let modified = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let is_hidden = name.starts_with('.');
        let is_ignored = parent_ignored
            || name == ".git"
            || is_gitignored(&rules, &rel_path, &name, is_dir);

        if is_dir {
            let children = if ALWAYS_NO_RECURSE_DIRS.contains(&name.as_str()) {
                Vec::new()
            } else {
                build_tree(&path, &rel_path, depth + 1, is_ignored, &rules).unwrap_or_default()
            };
            dirs.push(FileNode {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: true,
                is_hidden,
                is_ignored,
                modified,
                is_archived: !is_hidden && archive::is_folder_archived(&path),
                children,
            });
        } else {
            files.push(FileNode {
                name,
                path: path.to_string_lossy().to_string(),
                is_dir: false,
                is_hidden,
                is_ignored,
                modified,
                is_archived: false,
                children: Vec::new(),
            });
        }
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    dirs.extend(files);
    Ok(dirs)
}

fn mark_archived(nodes: &mut [FileNode], index: &SearchIndex) {
    for node in nodes {
        if node.is_dir {
            mark_archived(&mut node.children, index);
        } else {
            node.is_archived = index.is_archived(Path::new(&node.path));
        }
    }
}

#[tauri::command]
pub async fn read_directory_tree(
    app: AppHandle,
    state: State<'_, AppState>,
    root_path: String,
) -> Result<Vec<FileNode>, String> {
    let root = expand_tilde(&root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("Directory does not exist: {}", root.display()));
    }

    // Register with centralized ref-counted watcher (called once when opening a folder)
    if let Ok(mut watchers) = state.watchers.lock() {
        let _ = watchers.watch(&app, &root);
    }

    let root_for_tree = root.clone();
    let root_for_index = root.clone();
    let search_index = std::sync::Arc::clone(&state.search_index);
    let tree = tokio::task::spawn_blocking(move || -> Result<Vec<FileNode>, String> {
        let mut tree = build_tree(&root_for_tree, "", 0, false, &[])?;
        if let Ok(mut index) = search_index.write() {
            index.index_directory(&root_for_index);
            mark_archived(&mut tree, &index);
        }
        Ok(tree)
    })
    .await
    .map_err(|e| format!("Failed to scan directory: {e}"))??;

    Ok(tree)
}

/// Rebuilds the directory tree and catches the search index up, without another watcher.
#[tauri::command]
pub async fn refresh_directory_tree(
    state: State<'_, AppState>,
    root_path: String,
) -> Result<Vec<FileNode>, String> {
    let root = expand_tilde(&root_path);
    if !root.exists() || !root.is_dir() {
        return Err(format!("Directory does not exist: {}", root.display()));
    }
    let search_index = std::sync::Arc::clone(&state.search_index);
    tokio::task::spawn_blocking(move || {
        let mut tree = build_tree(&root, "", 0, false, &[])?;
        if let Ok(mut index) = search_index.write() {
            index.refresh(&root);
            mark_archived(&mut tree, &index);
        }
        Ok(tree)
    })
        .await
        .map_err(|e| format!("Failed to refresh directory: {e}"))?
}

/// Suggests existing filesystem directories matching a user-typed prefix (supports `~/`).
#[tauri::command]
pub fn suggest_directories(prefix: String) -> Vec<String> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let home_str = home.to_string_lossy().to_string();
    let trimmed = prefix.trim();
    let use_tilde = trimmed.is_empty() || trimmed.starts_with('~');

    let mut raw_expanded = if trimmed.is_empty() {
        home.clone()
    } else {
        expand_tilde(trimmed)
    };
    // Normalize `..` / `.` components lexically so Tab completion works cleanly after `../`
    if trimmed.contains("..") {
        let mut normalized = PathBuf::new();
        for comp in raw_expanded.components() {
            match comp {
                std::path::Component::ParentDir => {
                    normalized.pop();
                }
                std::path::Component::CurDir => {}
                other => normalized.push(other.as_os_str()),
            }
        }
        raw_expanded = normalized;
    }
    let expanded = raw_expanded;

    let (scan_dir, filter) = if expanded.is_dir() && (trimmed.is_empty() || trimmed.ends_with('/')) {
        (expanded, String::new())
    } else {
        let parent = expanded
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| home.clone());
        let name = expanded
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        (parent, name)
    };

    let Ok(entries) = fs::read_dir(&scan_dir) else {
        return Vec::new();
    };

    let mut matches: Vec<(bool, String)> = entries
        .flatten()
        .filter_map(|entry| {
            let p = entry.path();
            if !p.is_dir() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') && !filter.starts_with('.') {
                return None;
            }
            let lower = name.to_lowercase();
            if !filter.is_empty() && !lower.contains(&filter) {
                return None;
            }
            let is_prefix = !filter.is_empty() && lower.starts_with(&filter);
            let full = p.to_string_lossy().to_string();
            let display = if use_tilde && full.starts_with(&home_str) {
                format!("~{}/", &full[home_str.len()..])
            } else {
                format!("{full}/")
            };
            Some((is_prefix, display))
        })
        .collect();

    matches.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });
    matches.truncate(50);
    matches.into_iter().map(|(_, path)| path).collect()
}

#[derive(Debug, Clone, Serialize)]
pub struct PathSuggestion {
    /// As the prompt shows it (`~/…` when typed that way), folders end with `/`
    pub path: String,
    /// The absolute path
    pub full: String,
    pub is_dir: bool,
}

/// Folders (and with `kind` "file" also Markdown notes) matching what was typed in the Open
/// prompt. An empty prompt starts at the home folder, or at `/` when `base` is "root".
#[tauri::command]
pub fn suggest_paths(prefix: String, kind: String, base: String) -> Vec<PathSuggestion> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let home_str = home.to_string_lossy().to_string();
    let typed = if prefix.trim().is_empty() {
        if base == "root" { "/".to_string() } else { "~/".to_string() }
    } else {
        prefix.trim().to_string()
    };
    let use_tilde = typed.starts_with('~');
    let mut expanded = expand_tilde(&typed);
    if typed.contains("..") {
        let mut normalized = PathBuf::new();
        for comp in expanded.components() {
            match comp {
                std::path::Component::ParentDir => {
                    normalized.pop();
                }
                std::path::Component::CurDir => {}
                other => normalized.push(other.as_os_str()),
            }
        }
        expanded = normalized;
    }
    let (scan_dir, filter) = if typed.ends_with('/') && expanded.is_dir() {
        (expanded, String::new())
    } else {
        let parent = expanded.parent().map(Path::to_path_buf).unwrap_or_else(|| home.clone());
        let name = expanded.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        (parent, name)
    };
    let Ok(entries) = fs::read_dir(&scan_dir) else { return Vec::new() };
    let want_files = kind == "file";
    let mut out: Vec<(bool, PathSuggestion)> = entries
        .flatten()
        .filter_map(|entry| {
            let p = entry.path();
            let is_dir = p.is_dir();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') && !filter.starts_with('.') {
                return None;
            }
            if !is_dir {
                let lower = name.to_lowercase();
                if !want_files || !(lower.ends_with(".md") || lower.ends_with(".markdown")) {
                    return None;
                }
            }
            let lower = name.to_lowercase();
            if !filter.is_empty() && !lower.contains(&filter) {
                return None;
            }
            let full = p.to_string_lossy().to_string();
            let shown = if use_tilde && full.starts_with(&home_str) { format!("~{}", &full[home_str.len()..]) } else { full.clone() };
            let path = if is_dir { format!("{shown}/") } else { shown };
            Some((!filter.is_empty() && lower.starts_with(&filter), PathSuggestion { path, full, is_dir }))
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.path.to_lowercase().cmp(&b.1.path.to_lowercase())));
    out.truncate(200);
    out.into_iter().map(|(_, s)| s).collect()
}

#[tauri::command]
pub fn unwatch_directory(state: State<'_, AppState>, root_path: String) {
    if let Ok(mut watchers) = state.watchers.lock() {
        watchers.unwatch(Path::new(&root_path));
    }
}

#[tauri::command]
pub fn read_note(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    let content = fs::read_to_string(&p).map_err(|e| format!("Failed to read file: {e}"))?;

    if let Ok(mut index) = state.search_index.write() {
        index.upsert(&p, &content);
    }
    if let Ok(mut refs) = state.image_refs.lock() {
        let retention = state
            .config
            .read()
            .map(|c| c.storage.trash_retention_days)
            .unwrap_or(30);
        refs.update_document(&p, &content, retention);
    }

    Ok(content)
}

/// Replaces the content of an existing file and returns whether it was still there to replace.
fn write_existing(path: &Path, content: &str) -> std::io::Result<bool> {
    let mut file = match fs::OpenOptions::new().write(true).truncate(true).open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e),
    };
    file.write_all(content.as_bytes())?;
    Ok(true)
}

/// Saves a note. Without `create`, a note that was deleted elsewhere (another device, Finder) stays
/// deleted and `false` is returned, so an open tab never brings it back by accident.
#[tauri::command]
pub fn write_note(
    state: State<'_, AppState>,
    path: String,
    content: String,
    create: bool,
) -> Result<bool, String> {
    let p = PathBuf::from(&path);
    if create {
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create parent dir: {e}"))?;
        }
        fs::write(&p, &content).map_err(|e| format!("Failed to write file: {e}"))?;
    } else if !write_existing(&p, &content).map_err(|e| format!("Failed to write file: {e}"))? {
        return Ok(false);
    }

    if let Ok(mut index) = state.search_index.write() {
        index.upsert(&p, &content);
    }
    if let Ok(mut refs) = state.image_refs.lock() {
        let retention = state
            .config
            .read()
            .map(|c| c.storage.trash_retention_days)
            .unwrap_or(30);
        let _trashed = refs.update_document(&p, &content, retention);
    }

    Ok(true)
}

/// Reads an open note again, or `None` when the file no longer exists.
#[tauri::command]
pub fn reread_note(path: String) -> Result<Option<String>, String> {
    match fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read file: {e}")),
    }
}

#[tauri::command]
pub fn create_note(
    state: State<'_, AppState>,
    dir_path: String,
    file_name: String,
) -> Result<String, String> {
    let clean_name = if file_name.ends_with(".md") || file_name.ends_with(".markdown") {
        file_name
    } else {
        format!("{file_name}.md")
    };
    let target = PathBuf::from(&dir_path).join(&clean_name);
    if target.exists() {
        return Err(format!("\"{clean_name}\" already exists"));
    }
    fs::write(&target, "").map_err(|e| format!("Failed to create note: {e}"))?;
    if let Ok(mut index) = state.search_index.write() {
        index.upsert(&target, "");
    }
    Ok(target.to_string_lossy().to_string())
}

/// Archives or brings back folders; notes are archived with a tag instead.
#[tauri::command]
pub fn set_folders_archived(paths: Vec<String>, archived: bool) -> Result<(), String> {
    for path in paths {
        archive::set_folder_archived(&expand_tilde(&path), archived)?;
    }
    Ok(())
}

#[tauri::command]
pub fn create_folder(parent_dir: String, folder_name: String) -> Result<String, String> {
    let clean = folder_name.trim().trim_matches('/');
    if clean.is_empty() {
        return Err("Folder name cannot be empty".into());
    }
    let target = PathBuf::from(&parent_dir).join(clean);
    fs::create_dir_all(&target).map_err(|e| format!("Failed to create folder: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn rename_path(
    state: State<'_, AppState>,
    old_path: String,
    new_name: String,
) -> Result<String, String> {
    let old = PathBuf::from(&old_path);
    let clean = new_name.trim().trim_matches('/');
    if clean.is_empty() {
        return Err("New name cannot be empty".into());
    }
    let parent = old
        .parent()
        .ok_or_else(|| "Cannot determine parent directory".to_string())?;
    let mut final_name = clean.to_string();
    let old_is_md = matches!(
        old.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase())
            .as_deref(),
        Some("md" | "markdown")
    );
    if old.is_file() && old_is_md && !final_name.contains('.') {
        final_name.push_str(".md");
    }
    let new_path = parent.join(&final_name);
    if new_path.exists() {
        return Err(format!("\"{final_name}\" already exists"));
    }
    fs::rename(&old, &new_path).map_err(|e| format!("Failed to rename: {e}"))?;

    if let Ok(mut index) = state.search_index.write() {
        index.remove(&old);
        if new_path.is_file() {
            if let Ok(content) = fs::read_to_string(&new_path) {
                index.upsert(&new_path, &content);
            }
        }
    }

    Ok(new_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn delete_note(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if p.is_dir() {
        fs::remove_dir_all(&p).map_err(|e| format!("Failed to delete folder: {e}"))?;
    } else if p.exists() {
        fs::remove_file(&p).map_err(|e| format!("Failed to delete note: {e}"))?;
    }
    if let Ok(mut index) = state.search_index.write() {
        index.remove(&p);
    }
    Ok(())
}

#[tauri::command]
pub async fn search_notes(
    state: State<'_, AppState>,
    query: String,
    mode: Option<SearchMode>,
    tag_filter: Option<String>,
    root_dir: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    let search_index = std::sync::Arc::clone(&state.search_index);
    let m = mode.unwrap_or(SearchMode::Omni);
    let lim = limit.unwrap_or(30);
    let root_path = root_dir.map(|r| expand_tilde(&r));
    tokio::task::spawn_blocking(move || {
        search_index
            .read()
            .map(|idx| idx.search(&query, m, tag_filter.as_deref(), root_path.as_deref(), lim))
            .unwrap_or_default()
    })
    .await
    .map_err(|e| format!("Search task failed: {e}"))
}

#[tauri::command]
pub async fn list_tags(
    state: State<'_, AppState>,
    query: Option<String>,
    root_dir: Option<String>,
) -> Result<Vec<TagCount>, String> {
    let search_index = std::sync::Arc::clone(&state.search_index);
    let root_path = root_dir.map(|r| expand_tilde(&r));
    tokio::task::spawn_blocking(move || {
        search_index
            .read()
            .map(|idx| idx.list_tags(query.as_deref(), root_path.as_deref()))
            .unwrap_or_default()
    })
    .await
    .map_err(|e| format!("Tag list task failed: {e}"))
}

/// Opens a file or folder with the OS default application (macOS `open`).
#[tauri::command]
pub fn open_in_default_app(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("Failed to open with default app: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| format!("Failed to open with default app: {e}"))?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = path;
        Ok(())
    }
}

/// Reveals a file or folder in the OS file manager (Finder on macOS, Explorer on Windows).
#[tauri::command]
pub fn reveal_in_file_manager(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", &path])
            .spawn()
            .map_err(|e| format!("Failed to reveal in Finder: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .args(["/select,", &path])
            .spawn()
            .map_err(|e| format!("Failed to reveal in Explorer: {e}"))?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = path;
        Ok(())
    }
}

/// Moves one or more files/folders into `target_dir` (Snacks.nvim Explorer `m` with selection).
#[tauri::command]
pub fn move_paths(
    state: State<'_, AppState>,
    sources: Vec<String>,
    target_dir: String,
) -> Result<Vec<String>, String> {
    let dest_dir = PathBuf::from(&target_dir);
    if !dest_dir.is_dir() {
        return Err(format!("Target is not a directory: {target_dir}"));
    }
    let mut moved = Vec::new();
    for src_str in sources {
        let src = PathBuf::from(&src_str);
        let Some(name) = src.file_name() else {
            continue;
        };
        let dest = dest_dir.join(name);
        if src == dest || dest.exists() {
            continue;
        }
        fs::rename(&src, &dest).map_err(|e| format!("Failed to move {}: {e}", src.display()))?;
        if let Ok(mut idx) = state.search_index.write() {
            idx.remove(&src);
            if dest.is_file() {
                if let Ok(content) = fs::read_to_string(&dest) {
                    idx.upsert(&dest, &content);
                }
            }
        }
        moved.push(dest.to_string_lossy().to_string());
    }
    Ok(moved)
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        } else {
            fs::copy(entry.path(), dst.join(entry.file_name()))?;
        }
    }
    Ok(())
}

/// Copies one or more files/folders into `target_dir` (Snacks.nvim Explorer `c`).
/// Runs off the UI thread and prevents infinite self-recursion when copying a directory into itself.
#[tauri::command]
pub async fn copy_paths(
    state: State<'_, AppState>,
    sources: Vec<String>,
    target_dir: String,
) -> Result<Vec<String>, String> {
    let search_index = std::sync::Arc::clone(&state.search_index);
    tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        let dest_dir = PathBuf::from(&target_dir);
        if !dest_dir.is_dir() {
            return Err(format!("Target is not a directory: {target_dir}"));
        }
        let canon_dest_dir = dest_dir.canonicalize().unwrap_or_else(|_| dest_dir.clone());
        let mut copied = Vec::new();
        for src_str in sources {
            let src = PathBuf::from(&src_str);
            let canon_src = src.canonicalize().unwrap_or_else(|_| src.clone());
            if src.is_dir() && (canon_dest_dir == canon_src || canon_dest_dir.starts_with(&canon_src)) {
                return Err(format!(
                    "Cannot copy folder \"{}\" into itself",
                    src.file_name().and_then(|s| s.to_str()).unwrap_or(&src_str)
                ));
            }
            let Some(stem) = src.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let ext = src.extension().and_then(|s| s.to_str());
            let mut dest = dest_dir.join(src.file_name().unwrap_or_default());
            let mut counter = 1;
            while dest.exists() {
                let candidate = match ext {
                    Some(e) => format!("{stem}-copy-{counter}.{e}"),
                    None => format!("{stem}-copy-{counter}"),
                };
                dest = dest_dir.join(candidate);
                counter += 1;
            }
            if src.is_dir() {
                copy_dir_recursive(&src, &dest)
                    .map_err(|e| format!("Failed to copy dir {}: {e}", src.display()))?;
            } else {
                fs::copy(&src, &dest)
                    .map_err(|e| format!("Failed to copy {}: {e}", src.display()))?;
                if let Ok(mut idx) = search_index.write() {
                    if let Ok(content) = fs::read_to_string(&dest) {
                        idx.upsert(&dest, &content);
                    }
                }
            }
            copied.push(dest.to_string_lossy().to_string());
        }
        Ok(copied)
    })
    .await
    .map_err(|e| format!("Copy task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitignore_rules_match_globs_dirs_and_negations() {
        let dir = std::env::temp_dir().join(format!("nib-gi-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join(".gitignore"),
            "# comment\nnode_modules/\n*.log\n!important.log\n/dist\n",
        )
        .unwrap();
        let rules = load_gitignore_rules(&dir, "");
        assert!(is_gitignored(&rules, "node_modules", "node_modules", true));
        assert!(!is_gitignored(&rules, "node_modules", "node_modules", false));
        assert!(is_gitignored(&rules, "debug.log", "debug.log", false));
        assert!(is_gitignored(&rules, "sub/error.log", "error.log", false));
        assert!(!is_gitignored(&rules, "important.log", "important.log", false));
        assert!(is_gitignored(&rules, "dist", "dist", true));
        assert!(!is_gitignored(&rules, "src/dist", "dist", true));
        let _ = fs::remove_dir_all(&dir);
    }
}
