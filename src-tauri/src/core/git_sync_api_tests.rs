//! Runs the phone's sync against a small in-memory GitHub.

use super::*;
use crate::core::repo::{github::GithubRepo, ChangeKind, CommitRange, FileVersion};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};

type Files = HashMap<String, String>;
type Hook = Box<dyn FnMut() + Send>;

#[derive(Default)]
struct Remote {
    default_branch: String,
    blobs: HashMap<String, String>,
    trees: Vec<Files>,
    head: Option<usize>,
    /// Branches beside the default one
    branches: HashMap<String, usize>,
    truncated: bool,
    /// Runs once, right before the next note is downloaded
    on_download: Option<Hook>,
}

impl Remote {
    fn commit(&mut self, files: &[(&str, &str)]) {
        let mut tree = Files::new();
        for (path, text) in files {
            let sha = git_blob_sha1(text.as_bytes());
            self.blobs.insert(sha.clone(), text.to_string());
            tree.insert(path.to_string(), sha);
        }
        self.trees.push(tree);
        self.head = Some(self.trees.len() - 1);
    }

    fn files(&self) -> Vec<(String, String)> {
        let mut files: Vec<_> = self.head.map_or(Vec::new(), |head| {
            self.trees[head]
                .iter()
                .map(|(path, sha)| (path.clone(), self.blobs[sha].clone()))
                .collect()
        });
        files.sort();
        files
    }

    /// Commits, trees and branches all go by the number of the tree they stand for.
    fn answer(&mut self, method: &str, path: &str, body: &Value) -> (u16, Value) {
        let sha_of = |number: usize| format!("{number:07}");
        let id = |prefix: &str| path.strip_prefix(prefix).map(|rest| rest.split('?').next().unwrap());
        if method == "GET" {
            if path.is_empty() {
                return (200, json!({ "default_branch": self.default_branch }));
            }
            if path == format!("/git/ref/heads/{}", self.default_branch) {
                return match self.head {
                    Some(head) => (200, json!({ "object": { "sha": sha_of(head) } })),
                    None => (409, json!({ "message": "Git Repository is empty." })),
                };
            }
            if let Some(head) = id("/git/ref/heads/").and_then(|name| self.branches.get(name)) {
                return (200, json!({ "object": { "sha": sha_of(*head) } }));
            }
            if id("/branches").is_some() {
                let names = self.branches.keys().chain([&self.default_branch]);
                return (200, names.map(|name| json!({ "name": name })).collect());
            }
            if let Some(sha) = id("/commits/") {
                let number: usize = sha.parse().unwrap();
                let (old, new) = (&self.trees[number - 1], &self.trees[number]);
                let file = |name: &String, status: &str| json!({ "filename": name, "status": status });
                let files: Vec<_> = new
                    .iter()
                    .filter(|(path, sha)| old.get(*path) != Some(sha))
                    .map(|(path, _)| file(path, if old.contains_key(path) { "modified" } else { "added" }))
                    .chain(old.keys().filter(|p| !new.contains_key(*p)).map(|p| file(p, "removed")))
                    .collect();
                return (200, json!({ "files": files }));
            }
            if path.starts_with("/commits?") {
                let all = (0..self.trees.len()).rev().map(|number| {
                    let parents: Vec<_> = number.checked_sub(1).map(|p| json!({ "sha": sha_of(p) })).into_iter().collect();
                    let author = json!({ "name": "Me", "date": "2026-12-04T10:00:00Z" });
                    let text = json!({ "message": format!("commit {number}"), "author": author });
                    json!({ "sha": sha_of(number), "commit": text, "parents": parents })
                });
                return (200, all.collect());
            }
            if let Some(name) = id("/contents/") {
                let number: usize = path.split("ref=").nth(1).unwrap().parse().unwrap();
                return match self.trees[number].get(name) {
                    Some(sha) => (200, Value::String(self.blobs[sha].clone())),
                    None => (404, json!({ "message": "Not Found" })),
                };
            }
            if let Some(sha) = id("/git/commits/") {
                return (200, json!({ "tree": { "sha": sha } }));
            }
            if let Some(sha) = id("/git/trees/") {
                let entries: Vec<_> = self.trees[sha.parse::<usize>().unwrap()]
                    .iter()
                    .map(|(path, sha)| json!({ "path": path, "type": "blob", "sha": sha }))
                    .collect();
                return (200, json!({ "tree": entries, "truncated": self.truncated }));
            }
            if let Some(sha) = id("/git/blobs/") {
                if let Some(mut hook) = self.on_download.take() {
                    hook();
                }
                return (200, Value::String(self.blobs[sha].clone()));
            }
        }
        if method == "POST" && path == "/git/blobs" {
            let raw = base64::engine::general_purpose::STANDARD
                .decode(body["content"].as_str().unwrap())
                .unwrap();
            let sha = git_blob_sha1(&raw);
            self.blobs.insert(sha.clone(), String::from_utf8(raw).unwrap());
            return (201, json!({ "sha": sha }));
        }
        if method == "POST" && path == "/git/trees" {
            let base: usize = body["base_tree"].as_str().unwrap().parse().unwrap();
            let mut tree = self.trees[base].clone();
            for entry in body["tree"].as_array().unwrap() {
                let path = entry["path"].as_str().unwrap().to_string();
                match entry["sha"].as_str() {
                    Some(sha) => tree.insert(path, sha.to_string()),
                    None => tree.remove(&path),
                };
            }
            self.trees.push(tree);
            return (201, json!({ "sha": sha_of(self.trees.len() - 1) }));
        }
        if method == "POST" && path == "/git/commits" {
            return (201, json!({ "sha": body["tree"] }));
        }
        if method == "POST" && path == "/git/refs" {
            let name = body["ref"].as_str().unwrap().strip_prefix("refs/heads/").unwrap();
            self.branches.insert(name.to_string(), body["sha"].as_str().unwrap().parse().unwrap());
            return (201, json!({}));
        }
        if method == "PATCH" {
            let head = body["sha"].as_str().unwrap().parse().unwrap();
            match id("/git/refs/heads/").and_then(|name| self.branches.get_mut(name)) {
                Some(branch) => *branch = head,
                None => self.head = Some(head),
            }
            return (200, json!({}));
        }
        (404, json!({ "message": "Not Found" }))
    }
}

fn serve(stream: TcpStream, remote: &Mutex<Remote>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut request = String::new();
    reader.read_line(&mut request).unwrap();
    let mut length = 0;
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).unwrap();
        if header.trim().is_empty() {
            break;
        }
        if let Some(value) = header.to_lowercase().strip_prefix("content-length:") {
            length = value.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    let body = serde_json::from_slice(&body).unwrap_or(Value::Null);

    let mut words = request.split_whitespace();
    let (method, path) = (words.next().unwrap(), words.next().unwrap());
    let (status, answer) = match path.strip_prefix("/repos/me/notes") {
        Some(rest) => remote.lock().unwrap().answer(method, rest, &body),
        None => (404, json!({ "message": "Not Found" })),
    };
    // Notes come back raw, everything else as JSON
    let payload = match answer {
        Value::String(text) => text,
        other => other.to_string(),
    };
    let _ = write!(
        &stream,
        "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
}

struct Phone {
    api: String,
    remote: Arc<Mutex<Remote>>,
    vault: PathBuf,
    base: HashMap<String, String>,
    runtime: tokio::runtime::Runtime,
}

impl Phone {
    fn new(files: &[(&str, &str)]) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}/repos/me/notes", listener.local_addr().unwrap());
        let mut remote = Remote {
            default_branch: "main".into(),
            ..Default::default()
        };
        if !files.is_empty() {
            remote.commit(files);
        }
        let remote = Arc::new(Mutex::new(remote));
        let shared = Arc::clone(&remote);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let shared = Arc::clone(&shared);
                std::thread::spawn(move || serve(stream, &shared));
            }
        });
        Self {
            api,
            remote,
            vault: std::env::temp_dir().join(format!("nib-sync-{}", uuid::Uuid::new_v4())),
            base: HashMap::new(),
            runtime: tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap(),
        }
    }

    fn sync_branch(&mut self, branch: &str) -> Result<SyncResult, String> {
        let result = self.runtime.block_on(sync_with_api(
            &self.api,
            &self.vault,
            branch,
            Some("token"),
            "sync",
            &self.base,
        ))?;
        self.base = result.updated_blobs.clone().unwrap();
        Ok(result)
    }

    fn sync(&mut self) -> SyncResult {
        self.sync_branch("main").unwrap()
    }

    fn repo(&self, branch: &str) -> GithubRepo {
        let (vault, base) = (self.vault.clone(), self.base.clone());
        GithubRepo::new(self.api.clone(), Some("token"), branch.into(), vault, base).unwrap()
    }

    fn read(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.vault.join(path)).ok()
    }

    fn write(&self, path: &str, text: &str) {
        fs::write(self.vault.join(path), text).unwrap();
    }

    fn push_from_mac(&self, files: &[(&str, &str)]) {
        self.remote.lock().unwrap().commit(files);
    }

    fn remote_files(&self) -> Vec<(String, String)> {
        self.remote.lock().unwrap().files()
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.vault);
    }
}

fn owned(files: &[(&str, &str)]) -> Vec<(String, String)> {
    files.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

#[test]
fn both_sides_end_up_with_the_same_notes() {
    let mut phone = Phone::new(&[("a.md", "a"), ("日記/今日.md", "こんにちは")]);
    assert_eq!(phone.sync().pulled, 2);
    assert_eq!(phone.read("日記/今日.md").unwrap(), "こんにちは");

    phone.write("a.md", "a, edited");
    phone.write("new.md", "new");
    let result = phone.sync();
    assert_eq!((result.pushed, result.pulled), (2, 0));
    let expected = owned(&[("a.md", "a, edited"), ("new.md", "new"), ("日記/今日.md", "こんにちは")]);
    assert_eq!(phone.remote_files(), expected);
    assert_eq!(phone.sync().message, "Up to date");
}

#[test]
fn a_note_deleted_on_the_mac_goes_away_and_stays_away() {
    let mut phone = Phone::new(&[("keep.md", "k"), ("gone.md", "g")]);
    phone.sync();
    phone.push_from_mac(&[("keep.md", "k")]);
    let result = phone.sync();
    assert_eq!((result.deleted_local, result.pushed), (1, 0));
    assert_eq!(phone.read("gone.md"), None);
    phone.sync();
    assert_eq!(phone.remote_files(), owned(&[("keep.md", "k")]));
}

#[test]
fn an_edit_survives_a_deletion_on_the_mac() {
    let mut phone = Phone::new(&[("note.md", "old")]);
    phone.sync();
    phone.write("note.md", "still needed");
    phone.push_from_mac(&[("other.md", "o")]);
    phone.sync();
    let expected = owned(&[("note.md", "still needed"), ("other.md", "o")]);
    assert_eq!(phone.remote_files(), expected);
}

#[test]
fn text_typed_while_syncing_is_not_overwritten() {
    let mut phone = Phone::new(&[("note.md", "v1")]);
    phone.sync();
    phone.push_from_mac(&[("note.md", "v2 from the Mac")]);
    let note = phone.vault.join("note.md");
    phone.remote.lock().unwrap().on_download =
        Some(Box::new(move || fs::write(&note, "typed on the phone").unwrap()));
    phone.sync();
    assert_eq!(phone.read("note.md").unwrap(), "typed on the phone");

    // The next sync sees two different edits and keeps both
    let result = phone.sync();
    assert_eq!(result.conflicts.len(), 1);
    assert_eq!(phone.read("note.md").unwrap(), "v2 from the Mac");
    assert_eq!(phone.read(&result.conflicts[0]).unwrap(), "typed on the phone");
}

#[test]
fn an_empty_or_missing_vault_folder_is_filled_again() {
    let mut phone = Phone::new(&[("a.md", "a"), ("b.md", "b")]);
    phone.sync();
    fs::remove_dir_all(&phone.vault).unwrap();
    assert_eq!(phone.sync().pulled, 2);
    for name in ["a.md", "b.md"] {
        fs::remove_file(phone.vault.join(name)).unwrap();
    }
    assert_eq!(phone.sync().pulled, 2);
    assert_eq!(phone.remote_files().len(), 2);
}

#[test]
fn a_shortened_file_list_deletes_nothing() {
    let mut phone = Phone::new(&[("a.md", "a"), ("b.md", "b")]);
    phone.sync();
    phone.push_from_mac(&[("a.md", "a")]);
    phone.remote.lock().unwrap().truncated = true;
    assert!(phone.sync_branch("main").is_err());
    assert_eq!(phone.read("b.md").unwrap(), "b");
}

#[test]
fn a_wrong_branch_or_repository_is_named() {
    let mut phone = Phone::new(&[("a.md", "a")]);
    phone.remote.lock().unwrap().default_branch = "master".into();
    let error = phone.sync_branch("main").unwrap_err();
    assert!(error.contains("me/notes has no branch \"main\"") && error.contains("\"master\""));

    phone.api = phone.api.replace("me/notes", "me/typo");
    let error = phone.sync_branch("main").unwrap_err();
    assert!(error.contains("me/typo was not found"), "{error}");
}

#[test]
fn an_empty_repository_connects() {
    let mut phone = Phone::new(&[]);
    assert_eq!(phone.sync().message, "Connected (empty repository)");
}

#[test]
fn edits_and_history_can_be_looked_at_without_a_repository() {
    let text = |text: &str| Some(FileVersion { text: Some(text.into()) });
    let mut phone = Phone::new(&[("a.md", "one"), ("b.md", "b")]);
    phone.push_from_mac(&[("a.md", "two"), ("c.md", "c")]);
    phone.sync();
    phone.write("a.md", "three");
    phone.write("new.md", "n");
    fs::remove_file(phone.vault.join("c.md")).unwrap();

    let repo = phone.repo("main");
    let changes: Vec<_> = repo.status().unwrap().changes.into_iter().map(|c| (c.path, c.kind)).collect();
    let expected = [
        ("a.md".to_string(), ChangeKind::Modified),
        ("c.md".to_string(), ChangeKind::Deleted),
        ("new.md".to_string(), ChangeKind::Added),
    ];
    assert_eq!(changes, expected);
    phone.runtime.block_on(async {
        let edit = repo.compare("a.md", None).await.unwrap();
        assert_eq!((edit.before, edit.after), (text("two"), text("three")));
        let log = repo.history(None, 0).await.unwrap();
        assert_eq!((log.len(), log[0].message.as_str(), log[0].time), (2, "commit 1", 1796378400));
        let range = CommitRange { from: log[0].parent.clone(), to: log[0].id.clone() };
        assert_eq!(repo.commit_files(&range).await.unwrap().len(), 3);
        let old = repo.compare("b.md", Some(&range)).await.unwrap();
        assert_eq!((old.before, old.after), (text("b"), None));
        for path in ["a.md", "c.md", "new.md"] {
            repo.discard(path).await.unwrap();
        }
    });
    assert!(repo.status().unwrap().changes.is_empty());
    assert_eq!((phone.read("a.md").as_deref(), phone.read("c.md").as_deref()), (Some("two"), Some("c")));
}

#[test]
fn changing_the_branch_brings_its_notes_and_loses_none() {
    let mut phone = Phone::new(&[("a.md", "main"), ("only-main.md", "m")]);
    phone.sync();
    let repo = phone.repo("main");
    phone.runtime.block_on(repo.create_branch("draft")).unwrap();
    assert_eq!(phone.runtime.block_on(repo.branches()).unwrap(), ["draft", "main"]);

    assert_eq!(phone.sync_branch("draft").unwrap().message, "Up to date");
    phone.write("a.md", "draft");
    phone.write("only-draft.md", "d");
    fs::remove_file(phone.vault.join("only-main.md")).unwrap();
    phone.sync_branch("draft").unwrap();
    assert_eq!(phone.remote_files(), owned(&[("a.md", "main"), ("only-main.md", "m")]));

    let back = phone.sync();
    assert_eq!((back.pulled, back.deleted_local, back.pushed, back.conflicts.len()), (2, 1, 0, 0));
    assert_eq!(phone.read("a.md").unwrap(), "main");
    assert_eq!(phone.read("only-draft.md"), None);
    phone.sync_branch("draft").unwrap();
    assert_eq!(phone.read("only-draft.md").unwrap(), "d");
}
