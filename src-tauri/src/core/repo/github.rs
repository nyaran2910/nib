use super::{
    check_branch_name, check_commit, check_path, read_version, ChangeKind, Commit, CommitRange,
    FileChange, FileVersion, FileVersions, RepoStatus, HISTORY_PAGE,
};
use crate::core::git_sync::{
    download_gh_blob, gh_client, gh_get_json, gh_post_json, scan_local_blobs, GhRefResponse,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::PathBuf;

/// A vault without a repository of its own. What the last sync agreed on is its last commit.
pub struct GithubRepo {
    client: reqwest::Client,
    api: String,
    branch: String,
    dir: PathBuf,
    synced: HashMap<String, String>,
}

#[derive(Deserialize)]
struct ListedCommit {
    sha: String,
    commit: CommitText,
    parents: Vec<Parent>,
}

#[derive(Deserialize)]
struct CommitText {
    message: String,
    author: Option<Author>,
}

#[derive(Deserialize)]
struct Author {
    name: String,
    date: String,
}

#[derive(Deserialize)]
struct Parent {
    sha: String,
}

#[derive(Deserialize)]
struct CommitDetails {
    #[serde(default)]
    files: Vec<CommitFile>,
}

#[derive(Deserialize)]
struct CommitFile {
    filename: String,
    status: String,
    previous_filename: Option<String>,
}

#[derive(Deserialize)]
struct BranchName {
    name: String,
}

#[derive(Serialize)]
struct NewRef {
    #[serde(rename = "ref")]
    name: String,
    sha: String,
}

fn error(status: u16, body: &str) -> String {
    let message = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["message"].as_str().map(str::to_string))
        .unwrap_or_else(|| body.to_string());
    format!("GitHub ({status}): {message}")
}

impl GithubRepo {
    pub fn new(
        api: String,
        token: Option<&str>,
        branch: String,
        dir: PathBuf,
        synced: HashMap<String, String>,
    ) -> Result<Self, String> {
        Ok(Self { client: gh_client(token)?, api, branch, dir, synced })
    }

    fn url(&self, path: &[&str], query: &[(&str, &str)]) -> Result<String, String> {
        let mut url = reqwest::Url::parse(&self.api).map_err(|e| format!("Invalid address: {e}"))?;
        if let Ok(mut segments) = url.path_segments_mut() {
            segments.extend(path.iter().flat_map(|part| part.split('/')));
        }
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        Ok(url.into())
    }

    async fn get<T: for<'de> Deserialize<'de>>(&self, url: &str) -> Result<T, String> {
        let (status, found, body) = gh_get_json::<T>(&self.client, url).await?;
        found.ok_or_else(|| error(status, &body))
    }

    pub fn status(&self) -> Result<RepoStatus, String> {
        let local = scan_local_blobs(&self.dir)?;
        let paths: BTreeSet<&String> = local.keys().chain(self.synced.keys()).collect();
        let changes = paths
            .into_iter()
            .filter_map(|path| {
                let kind = match (self.synced.get(path), local.get(path)) {
                    (None, Some(_)) => ChangeKind::Added,
                    (Some(_), None) => ChangeKind::Deleted,
                    (Some(before), Some(now)) if before != now => ChangeKind::Modified,
                    _ => return None,
                };
                Some(FileChange { path: path.clone(), kind })
            })
            .collect();
        Ok(RepoStatus { branch: self.branch.clone(), changes })
    }

    pub async fn history(&self, path: Option<&str>, skip: usize) -> Result<Vec<Commit>, String> {
        let (size, page) = (HISTORY_PAGE.to_string(), (skip / HISTORY_PAGE + 1).to_string());
        let mut query = vec![("sha", self.branch.as_str()), ("per_page", &size), ("page", &page)];
        if let Some(path) = path {
            check_path(path)?;
            query.push(("path", path));
        }
        let url = self.url(&["commits"], &query)?;
        let (status, found, body) = gh_get_json::<Vec<ListedCommit>>(&self.client, &url).await?;
        // 409: no commit yet
        if status == 409 {
            return Ok(Vec::new());
        }
        Ok(found
            .ok_or_else(|| error(status, &body))?
            .into_iter()
            .map(|listed| {
                let (author, date) =
                    listed.commit.author.map(|a| (a.name, a.date)).unwrap_or_default();
                Commit {
                    id: listed.sha,
                    parent: listed.parents.into_iter().next().map(|p| p.sha),
                    message: listed.commit.message.trim().to_string(),
                    author,
                    time: chrono::DateTime::parse_from_rfc3339(&date).map_or(0, |d| d.timestamp()),
                    pushed: true,
                }
            })
            .collect())
    }

    pub async fn commit_files(&self, range: &CommitRange) -> Result<Vec<FileChange>, String> {
        check_commit(&range.to)?;
        let details: CommitDetails = self.get(&self.url(&["commits", &range.to], &[])?).await?;
        let mut files = Vec::new();
        for file in details.files {
            let kind = match file.status.as_str() {
                "added" | "copied" | "renamed" => ChangeKind::Added,
                "removed" => ChangeKind::Deleted,
                _ => ChangeKind::Modified,
            };
            if let (true, Some(path)) = (file.status == "renamed", file.previous_filename) {
                files.push(FileChange { path, kind: ChangeKind::Deleted });
            }
            files.push(FileChange { path: file.filename, kind });
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(files)
    }

    async fn last_synced(&self, path: &str) -> Result<Option<Vec<u8>>, String> {
        match self.synced.get(path) {
            Some(sha) => download_gh_blob(&self.client, &self.api, sha).await.map(Some),
            None => Ok(None),
        }
    }

    async fn version_at(&self, commit: &str, path: &str) -> Result<Option<FileVersion>, String> {
        check_commit(commit)?;
        let response = self
            .client
            .get(self.url(&["contents", path], &[("ref", commit)])?)
            .header(reqwest::header::ACCEPT, "application/vnd.github.raw+json")
            .send()
            .await
            .map_err(|e| format!("GitHub network error: {e}"))?;
        let status = response.status();
        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("Failed to read GitHub response: {e}"))?;
        match status.as_u16() {
            404 => Ok(None),
            200 => Ok(Some(FileVersion::new(bytes.to_vec()))),
            other => Err(error(other, &String::from_utf8_lossy(&bytes))),
        }
    }

    pub async fn compare(
        &self,
        path: &str,
        range: Option<&CommitRange>,
    ) -> Result<FileVersions, String> {
        check_path(path)?;
        let Some(range) = range else {
            return Ok(FileVersions {
                before: self.last_synced(path).await?.map(FileVersion::new),
                after: read_version(&self.dir.join(path))?,
            });
        };
        let before = match &range.from {
            Some(from) => self.version_at(from, path).await?,
            None => None,
        };
        Ok(FileVersions { before, after: self.version_at(&range.to, path).await? })
    }

    pub async fn discard(&self, path: &str) -> Result<(), String> {
        check_path(path)?;
        let full = self.dir.join(path);
        let Some(bytes) = self.last_synced(path).await? else {
            return match fs::remove_file(&full) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    Err(format!("Failed to delete {path}: {e}"))
                }
                _ => Ok(()),
            };
        };
        if let Some(parent) = full.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create a folder: {e}"))?;
        }
        fs::write(&full, bytes).map_err(|e| format!("Failed to write {path}: {e}"))
    }

    pub async fn branches(&self) -> Result<Vec<String>, String> {
        let mut names = BTreeSet::new();
        for page in 1..=5 {
            let url = self.url(&["branches"], &[("per_page", "100"), ("page", &page.to_string())])?;
            let found: Vec<BranchName> = self.get(&url).await?;
            let last = found.len() < 100;
            names.extend(found.into_iter().map(|b| b.name));
            if last {
                break;
            }
        }
        Ok(names.into_iter().collect())
    }

    /// The newest commit of a branch; fails when there is no such branch.
    pub async fn head_of(&self, branch: &str) -> Result<String, String> {
        let url = self.url(&["git", "ref", "heads", branch], &[])?;
        Ok(self.get::<GhRefResponse>(&url).await?.object.sha)
    }

    /// Starts a branch at what the current one has on GitHub.
    pub async fn create_branch(&self, name: &str) -> Result<(), String> {
        check_branch_name(name)?;
        let sha = self.head_of(&self.branch).await?;
        let new = NewRef { name: format!("refs/heads/{name}"), sha };
        gh_post_json::<_, Value>(&self.client, &self.url(&["git", "refs"], &[])?, &new).await.map(drop)
    }
}
