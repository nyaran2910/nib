use super::{
    check_branch_name, check_commit, check_path, read_version, ChangeKind, Commit, CommitRange,
    FileChange, FileVersion, FileVersions, RepoStatus, HISTORY_PAGE,
};
use crate::core::git_sync::{commit_all, git_stderr, run_git};
use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::Path;

/// What everything in the first commit is compared with
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/// Only looking must not touch the index: the vault is watched, so that would never end.
const READ_ONLY: [&str; 2] = ["--no-optional-locks", "--literal-pathspecs"];

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let all: Vec<&str> = READ_ONLY.iter().chain(args).copied().collect();
    let output = run_git(Some(dir), &all, None)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(git_stderr(&output))
    }
}

fn text(bytes: Vec<u8>) -> String {
    String::from_utf8_lossy(&bytes).trim().to_string()
}

fn exists(dir: &Path, object: &str) -> bool {
    git(dir, &["cat-file", "-e", object]).is_ok()
}

fn branch(dir: &Path) -> Result<String, String> {
    git(dir, &["symbolic-ref", "--short", "HEAD"])
        .or_else(|_| git(dir, &["rev-parse", "--short", "HEAD"]))
        .map(text)
}

pub fn status(dir: &Path) -> Result<RepoStatus, String> {
    let raw = git(dir, &["status", "--porcelain=v1", "-z", "-uall", "--no-renames"])?;
    let raw = String::from_utf8_lossy(&raw);
    let mut changes: Vec<FileChange> = raw
        .split('\0')
        .filter_map(|entry| Some((entry.get(..2)?, entry.get(3..)?)))
        .map(|(state, path)| FileChange {
            path: path.to_string(),
            kind: match state {
                "??" | "A " | "AM" => ChangeKind::Added,
                _ if state.contains('D') => ChangeKind::Deleted,
                _ => ChangeKind::Modified,
            },
        })
        .collect();
    changes.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(RepoStatus { branch: branch(dir)?, changes })
}

pub fn history(dir: &Path, path: Option<&str>, skip: usize) -> Result<Vec<Commit>, String> {
    if !exists(dir, "HEAD") {
        return Ok(Vec::new());
    }
    let unpushed: HashSet<String> = match branch(dir) {
        Ok(name) if exists(dir, &format!("refs/remotes/origin/{name}")) => {
            let range = format!("refs/remotes/origin/{name}..HEAD");
            text(git(dir, &["rev-list", "--max-count=1000", &range])?)
                .lines()
                .map(str::to_string)
                .collect()
        }
        _ => text(git(dir, &["rev-list", "--max-count=1000", "HEAD", "--not", "--remotes"])?)
            .lines()
            .map(str::to_string)
            .collect(),
    };
    let (count, skip) = (format!("--max-count={HISTORY_PAGE}"), format!("--skip={skip}"));
    let mut args = vec!["log", "-z", "--format=%H%x1f%P%x1f%an%x1f%at%x1f%B", &count, &skip];
    if let Some(path) = path {
        check_path(path)?;
        args.extend(["--", path]);
    }
    let raw = git(dir, &args)?;
    Ok(String::from_utf8_lossy(&raw)
        .split('\0')
        .filter_map(|entry| {
            let mut fields = entry.splitn(5, '\x1f');
            let id = fields.next().filter(|id| !id.is_empty())?.to_string();
            let parent = fields.next()?.split(' ').next().filter(|p| !p.is_empty());
            Some(Commit {
                parent: parent.map(str::to_string),
                author: fields.next()?.to_string(),
                time: fields.next()?.parse().unwrap_or(0),
                message: fields.next()?.trim().to_string(),
                pushed: !unpushed.contains(&id),
                id,
            })
        })
        .collect())
}

pub fn commit_files(dir: &Path, range: &CommitRange) -> Result<Vec<FileChange>, String> {
    check_commit(&range.to)?;
    let from = range.from.as_deref().unwrap_or(EMPTY_TREE);
    check_commit(from)?;
    let raw = git(dir, &["diff", "--name-status", "-z", "--no-renames", from, &range.to])?;
    let raw = String::from_utf8_lossy(&raw);
    let mut parts = raw.split('\0');
    let mut files = Vec::new();
    while let (Some(state), Some(path)) = (parts.next(), parts.next()) {
        files.push(FileChange {
            path: path.to_string(),
            kind: match state {
                "A" => ChangeKind::Added,
                "D" => ChangeKind::Deleted,
                _ => ChangeKind::Modified,
            },
        });
    }
    Ok(files)
}

fn version_at(dir: &Path, revision: &str, path: &str) -> Result<Option<FileVersion>, String> {
    let object = format!("{revision}:{path}");
    if !exists(dir, &object) {
        return Ok(None);
    }
    Ok(Some(FileVersion::new(git(dir, &["cat-file", "blob", &object])?)))
}

/// A file in a commit, or without one the edits since the last commit.
pub fn compare(dir: &Path, path: &str, range: Option<&CommitRange>) -> Result<FileVersions, String> {
    check_path(path)?;
    let Some(range) = range else {
        return Ok(FileVersions {
            before: version_at(dir, "HEAD", path)?,
            after: read_version(&dir.join(path))?,
        });
    };
    check_commit(&range.to)?;
    let before = match &range.from {
        Some(from) => {
            check_commit(from)?;
            version_at(dir, from, path)?
        }
        None => None,
    };
    Ok(FileVersions { before, after: version_at(dir, &range.to, path)? })
}

/// Puts a file back as it was in the last commit; a file that was not there is deleted.
pub fn discard(dir: &Path, path: &str) -> Result<(), String> {
    check_path(path)?;
    if exists(dir, &format!("HEAD:{path}")) {
        return git(dir, &["checkout", "HEAD", "--", path]).map(drop);
    }
    git(dir, &["rm", "--cached", "--quiet", "--ignore-unmatch", "--", path])?;
    match fs::remove_file(dir.join(path)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Failed to delete {path}: {e}")),
        _ => Ok(()),
    }
}

/// Branches here and on GitHub. Asking GitHub first may fail; what is known is listed anyway.
pub fn branches(dir: &Path, token: Option<&str>, refresh: bool) -> Result<Vec<String>, String> {
    if refresh {
        let _ = run_git(Some(dir), &["fetch", "--prune", "origin"], token);
    }
    let raw = git(dir, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])?;
    let names: BTreeSet<String> = text(raw)
        .lines()
        .filter_map(|name| {
            name.strip_prefix("refs/heads/").or_else(|| name.strip_prefix("refs/remotes/origin/"))
        })
        .filter(|name| *name != "HEAD")
        .map(str::to_string)
        .collect();
    Ok(names.into_iter().collect())
}

/// Commits what is there, so nothing is carried over or lost, and changes to the other branch.
pub fn switch_branch(dir: &Path, name: &str, create: bool, message: &str) -> Result<(), String> {
    check_branch_name(name)?;
    commit_all(dir, message)?;
    let args: &[&str] = if create { &["switch", "--create", name] } else { &["switch", name] };
    git(dir, args).map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Vault(PathBuf);

    impl Vault {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("nib-repo-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(dir.join("日記")).unwrap();
            for args in [
                &["init", "-b", "main"][..],
                &["config", "user.name", "T"],
                &["config", "user.email", "t@t"],
                &["config", "commit.gpgsign", "false"],
            ] {
                git(&dir, args).unwrap();
            }
            Self(dir)
        }
        fn write(&self, path: &str, text: &str) {
            fs::write(self.0.join(path), text).unwrap();
        }
        fn changes(&self) -> Vec<(String, ChangeKind)> {
            let status = status(&self.0).unwrap();
            status.changes.into_iter().map(|c| (c.path, c.kind)).collect()
        }
    }

    impl Drop for Vault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn body(version: &Option<FileVersion>) -> Option<&str> {
        version.as_ref().map(|v| v.text.as_deref().unwrap_or("(binary)"))
    }

    #[test]
    fn changes_history_and_old_versions() {
        let vault = Vault::new();
        let dir = &vault.0;
        assert!(history(dir, None, 0).unwrap().is_empty());
        vault.write("a.md", "one\n");
        vault.write("日記/今日 *.md", "x\n");
        assert_eq!(vault.changes()[1], ("日記/今日 *.md".into(), ChangeKind::Added));
        commit_all(dir, "first\n\nwith a body").unwrap();

        vault.write("a.md", "two\n");
        vault.write("pic.png", "\0\u{1}");
        fs::remove_file(dir.join("日記/今日 *.md")).unwrap();
        let expected = [
            ("a.md".to_string(), ChangeKind::Modified),
            ("pic.png".to_string(), ChangeKind::Added),
            ("日記/今日 *.md".to_string(), ChangeKind::Deleted),
        ];
        assert_eq!(vault.changes(), expected);
        let edit = compare(dir, "a.md", None).unwrap();
        assert_eq!((body(&edit.before), body(&edit.after)), (Some("one\n"), Some("two\n")));
        assert_eq!(body(&compare(dir, "pic.png", None).unwrap().after), Some("(binary)"));
        commit_all(dir, "second").unwrap();

        let log = history(dir, None, 0).unwrap();
        assert_eq!(log.len(), 2);
        assert_eq!((log[0].message.as_str(), log[1].message.as_str()), ("second", "first\n\nwith a body"));
        assert!(!log[0].pushed && log[1].parent.is_none());
        assert_eq!(history(dir, Some("pic.png"), 0).unwrap().len(), 1);
        assert_eq!(history(dir, None, 1).unwrap()[0].id, log[1].id);

        let second = CommitRange { from: log[0].parent.clone(), to: log[0].id.clone() };
        let files = commit_files(dir, &second).unwrap();
        assert_eq!(files.into_iter().map(|c| (c.path, c.kind)).collect::<Vec<_>>(), expected);
        let first = CommitRange { from: None, to: log[1].id.clone() };
        assert_eq!(commit_files(dir, &first).unwrap().len(), 2);
        let gone = compare(dir, "日記/今日 *.md", Some(&second)).unwrap();
        assert_eq!((body(&gone.before), body(&gone.after)), (Some("x\n"), None));
    }

    #[test]
    fn discarding_and_branches() {
        let vault = Vault::new();
        let dir = &vault.0;
        vault.write("a.md", "one\n");
        commit_all(dir, "first").unwrap();
        vault.write("a.md", "two\n");
        vault.write("new.md", "n\n");
        discard(dir, "a.md").unwrap();
        discard(dir, "new.md").unwrap();
        assert!(vault.changes().is_empty() && !dir.join("new.md").exists());

        vault.write("a.md", "draft\n");
        switch_branch(dir, "draft/x", true, "before switching").unwrap();
        assert_eq!(status(dir).unwrap().branch, "draft/x");
        vault.write("a.md", "more\n");
        switch_branch(dir, "main", false, "on draft").unwrap();
        assert_eq!(fs::read_to_string(dir.join("a.md")).unwrap(), "draft\n");
        assert_eq!(branches(dir, None, false).unwrap(), ["draft/x", "main"]);
        assert!(switch_branch(dir, "nowhere", false, "m").is_err());
    }
}
