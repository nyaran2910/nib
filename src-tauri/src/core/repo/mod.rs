//! What the Git container shows: changes, history and branches of the vault's repository.
//!
//! Desktops ask the real Git repository (`local`). Phones have none, only notes and what the last
//! sync agreed on, so they ask GitHub (`github`). Both give the same answers.

#[cfg_attr(desktop, allow(dead_code))]
pub mod github;
#[cfg(desktop)]
pub mod local;

use serde::{Deserialize, Serialize};

pub const HISTORY_PAGE: usize = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Modified,
    Deleted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileChange {
    pub path: String,
    pub kind: ChangeKind,
}

#[derive(Debug, Clone, Serialize)]
pub struct RepoStatus {
    pub branch: String,
    /// Edits since the last commit
    pub changes: Vec<FileChange>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Commit {
    pub id: String,
    pub parent: Option<String>,
    pub message: String,
    pub author: String,
    /// Seconds since 1970
    pub time: i64,
    pub pushed: bool,
}

/// The two states a comparison is between; `from` is `None` for the first commit.
#[derive(Debug, Clone, Deserialize)]
pub struct CommitRange {
    pub from: Option<String>,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileVersion {
    /// `None` when it is not text
    pub text: Option<String>,
}

impl FileVersion {
    fn new(bytes: Vec<u8>) -> Self {
        let text = if bytes.contains(&0) { None } else { String::from_utf8(bytes).ok() };
        Self { text }
    }
}

/// A file before and after a change; `None` where it does not exist.
#[derive(Debug, Clone, Serialize)]
pub struct FileVersions {
    pub before: Option<FileVersion>,
    pub after: Option<FileVersion>,
}

fn read_version(path: &std::path::Path) -> Result<Option<FileVersion>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(FileVersion::new(bytes))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read {}: {e}", path.display())),
    }
}

fn check_path(path: &str) -> Result<(), String> {
    let fine = !path.is_empty() && path.split('/').all(|part| !matches!(part, "" | "." | ".." | ".git"));
    if fine { Ok(()) } else { Err(format!("Not a path in the vault: {path}")) }
}

fn check_commit(id: &str) -> Result<(), String> {
    let fine = id.len() >= 7 && id.bytes().all(|b| b.is_ascii_hexdigit());
    if fine { Ok(()) } else { Err(format!("Not a commit: {id}")) }
}

/// The part of Git's rules that people run into, and nothing that could be read as an option.
pub fn check_branch_name(name: &str) -> Result<(), String> {
    let fine = !name.is_empty()
        && !name.starts_with(['-', '/', '.'])
        && !name.ends_with(['/', '.'])
        && !name.ends_with(".lock")
        && !["..", "//", "/.", "@{"].iter().any(|s| name.contains(s))
        && !name.chars().any(|c| c.is_whitespace() || c.is_control() || "~^:?*[\\".contains(c));
    if fine { Ok(()) } else { Err(format!("\"{name}\" cannot be a branch name")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_that_git_would_misread_are_refused() {
        for name in ["main", "draft/2026", "下書き", "a-b_c.d"] {
            assert!(check_branch_name(name).is_ok(), "{name}");
        }
        for name in ["", "-D", "a b", "a..b", "x.lock", "a:b", "/a", "a/"] {
            assert!(check_branch_name(name).is_err(), "{name}");
        }
        for path in ["", "/etc/hosts", "../x", "a/../b", ".git/config"] {
            assert!(check_path(path).is_err(), "{path}");
        }
        assert!(check_commit("--output=x").is_err());
    }
}
