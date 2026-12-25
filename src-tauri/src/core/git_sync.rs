use base64::Engine;
use chrono::{Local, Utc};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const GITHUB_HARD_FILE_LIMIT_BYTES: u64 = 50 * 1024 * 1024;
pub const GITHUB_WARN_FILE_LIMIT_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResult {
    pub pulled: usize,
    pub pushed: usize,
    pub deleted_local: usize,
    pub deleted_remote: usize,
    pub conflicts: Vec<String>,
    /// Notes changed on both sides whose edits were combined (R2)
    #[serde(default)]
    pub merged: Vec<String>,
    pub head_sha: Option<String>,
    pub synced_at: String,
    pub message: String,
    pub updated_blobs: Option<HashMap<String, String>>,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default)]
    pub ref_etag: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncPlan {
    pub pull_from_remote: Vec<String>,
    pub delete_local: Vec<String>,
    pub push_to_remote: Vec<String>,
    pub delete_remote: Vec<String>,
    pub conflicts: Vec<String>,
}

const IGNORED_SYNC_SEGMENTS: &[&str] = &[".git", ".DS_Store", "node_modules", "target"];

pub fn device_label() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        "iOS"
    }
    #[cfg(target_os = "macos")]
    {
        "macOS"
    }
    #[cfg(all(not(target_os = "ios"), not(target_os = "macos")))]
    {
        "Desktop"
    }
}

pub fn platform_kind() -> &'static str {
    #[cfg(mobile)]
    {
        "mobile"
    }
    #[cfg(not(mobile))]
    {
        "desktop"
    }
}

/// Parses a GitHub repository URL or shorthand (`owner/repo`, HTTPS, or SSH) into `(owner, repo)`.
pub fn parse_github_repo(input: &str) -> Result<(String, String), String> {
    let trimmed = input.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("GitHub repository URL is required.".to_string());
    }

    let path_part = if let Some(rest) = trimmed.strip_prefix("https://github.com/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("http://github.com/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("github.com/") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("git@github.com:") {
        rest
    } else if let Some(rest) = trimmed.strip_prefix("ssh://git@github.com/") {
        rest
    } else if !trimmed.contains("://") && !trimmed.contains(':') {
        trimmed
    } else {
        return Err(
            "Unsupported repository URL. Use a GitHub URL (e.g. https://github.com/owner/repo) or owner/repo."
                .to_string(),
        );
    };

    let mut parts = path_part.split('/').filter(|s| !s.is_empty());
    let owner = parts
        .next()
        .ok_or_else(|| "Missing repository owner in GitHub URL.".to_string())?;
    let raw_repo = parts
        .next()
        .ok_or_else(|| "Missing repository name in GitHub URL.".to_string())?;
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);

    if owner.is_empty()
        || repo.is_empty()
        || owner.contains("..")
        || repo.contains("..")
        || owner.chars().any(|c| c.is_whitespace())
        || repo.chars().any(|c| c.is_whitespace())
    {
        return Err("Invalid GitHub repository format. Expected owner/repo.".to_string());
    }

    Ok((owner.to_string(), repo.to_string()))
}

#[cfg(desktop)]
pub fn github_https_url(owner: &str, repo: &str) -> String {
    format!("https://github.com/{owner}/{repo}.git")
}

/// Expands `{{date}}` and `{{device}}` placeholders in user-configured commit message templates.
pub fn format_commit_message(template: &str, device: &str) -> String {
    let base = if template.trim().is_empty() {
        "sync: {{date}} ({{device}})"
    } else {
        template.trim()
    };
    let now = Local::now().format("%Y-%m-%d %H:%M").to_string();
    base.replace("{{date}}", &now)
        .replace("{{device}}", device)
}

/// Computes the exact Git blob SHA-1 hash: `sha1("blob <len>\0<bytes>")`.
pub fn git_blob_sha1(bytes: &[u8]) -> String {
    let mut hasher = Sha1::new();
    let header = format!("blob {}\0", bytes.len());
    hasher.update(header.as_bytes());
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Builds a non-destructive conflict copy filename next to the original relative path.
pub fn make_conflict_path(rel_path: &str, device: &str, stamp: &str) -> String {
    let path = Path::new(rel_path);
    let parent = path
        .parent()
        .and_then(|p| p.to_str())
        .filter(|s| !s.is_empty());
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("note");
    let ext = path.extension().and_then(|e| e.to_str());

    let file_name = match ext {
        Some(e) if !e.is_empty() => format!("{stem} (conflict-{device}-{stamp}).{e}"),
        _ => format!("{stem} (conflict-{device}-{stamp})"),
    };

    match parent {
        Some(dir) => format!("{dir}/{file_name}"),
        None => file_name,
    }
}

pub fn default_local_vault_dir() -> PathBuf {
    #[cfg(target_os = "ios")]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Documents")
            .join("Nib")
    }
    #[cfg(not(target_os = "ios"))]
    {
        dirs::document_dir()
            .or_else(|| dirs::home_dir().map(|h| h.join("Documents")))
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Nib")
    }
}

pub fn default_icloud_vault_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let cloud_docs = dirs::home_dir()?
            .join("Library")
            .join("Mobile Documents")
            .join("com~apple~CloudDocs");
        if cloud_docs.exists() {
            return Some(cloud_docs.join("Nib"));
        }
        None
    }
    #[cfg(target_os = "ios")]
    {
        // On iOS, iCloud Ubiquity Containers only exist when signed with an iCloud-capable team.
        let mobile_docs = dirs::home_dir()?.join("Library").join("Mobile Documents");
        if mobile_docs.exists() {
            let dedicated = mobile_docs.join("iCloud~dev~nib~notes").join("Documents");
            if dedicated.parent().map(|p| p.exists()).unwrap_or(false) {
                return Some(dedicated);
            }
        }
        None
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "ios")))]
    {
        None
    }
}

pub(crate) fn should_skip_rel_path(rel_path: &str) -> bool {
    if rel_path.is_empty() {
        return true;
    }
    if rel_path == ".nib/cache" || rel_path.starts_with(".nib/cache/") {
        return true;
    }
    for seg in rel_path.split('/') {
        if IGNORED_SYNC_SEGMENTS.contains(&seg) {
            return true;
        }
    }
    false
}

/// Scans a vault directory into a map of normalized relative path -> git blob SHA-1.
pub fn scan_local_blobs(root: &Path) -> Result<HashMap<String, String>, String> {
    let mut map = HashMap::new();
    if !root.exists() {
        return Ok(map);
    }
    fn walk(root: &Path, dir: &Path, out: &mut HashMap<String, String>) -> Result<(), String> {
        let entries = fs::read_dir(dir).map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
        for entry in entries {
            // An unreadable entry must not look like a deleted note
            let entry = entry.map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .map_err(|e| format!("Path prefix error: {e}"))?
                .to_string_lossy()
                .replace('\\', "/");
            if should_skip_rel_path(&rel) {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, out)?;
            } else if path.is_file() {
                let bytes = fs::read(&path)
                    .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
                out.insert(rel, git_blob_sha1(&bytes));
            }
        }
        Ok(())
    }
    walk(root, root, &mut map)?;
    Ok(map)
}

/// Pure 3-way diff planner comparing `base` (last synced blobs), `local`, and `remote`.
pub fn compute_sync_plan(
    base: &HashMap<String, String>,
    local: &HashMap<String, String>,
    remote: &HashMap<String, String>,
) -> SyncPlan {
    let mut all_paths: BTreeSet<&String> = BTreeSet::new();
    all_paths.extend(base.keys());
    all_paths.extend(local.keys());
    all_paths.extend(remote.keys());

    let mut pull_from_remote = Vec::new();
    let mut delete_local = Vec::new();
    let mut push_to_remote = Vec::new();
    let mut delete_remote = Vec::new();
    let mut conflicts = Vec::new();

    for path in all_paths {
        let b = base.get(path).map(String::as_str);
        let l = local.get(path).map(String::as_str);
        let r = remote.get(path).map(String::as_str);

        if l == r {
            continue;
        }

        match (b, l, r) {
            // Remote added a new file
            (None, None, Some(_)) => pull_from_remote.push(path.clone()),
            // Local added a new file
            (None, Some(_), None) => push_to_remote.push(path.clone()),
            // Both added the same path with different contents -> conflict
            (None, Some(_), Some(_)) => conflicts.push(path.clone()),
            // Remote deleted, local unchanged -> delete local
            (Some(base_sha), Some(local_sha), None) if local_sha == base_sha => {
                delete_local.push(path.clone())
            }
            // Remote deleted, local modified -> keep local & push back
            (Some(_), Some(_), None) => push_to_remote.push(path.clone()),
            // Local deleted, remote unchanged -> delete remote
            (Some(base_sha), None, Some(remote_sha)) if remote_sha == base_sha => {
                delete_remote.push(path.clone())
            }
            // Local deleted, remote modified -> restore remote version
            (Some(_), None, Some(_)) => pull_from_remote.push(path.clone()),
            // Both exist and differ: check which side changed relative to base
            (Some(base_sha), Some(local_sha), Some(remote_sha)) => {
                if local_sha == base_sha {
                    pull_from_remote.push(path.clone());
                } else if remote_sha == base_sha {
                    push_to_remote.push(path.clone());
                } else {
                    conflicts.push(path.clone());
                }
            }
            // Both deleted -> nothing to do
            (Some(_), None, None) | (None, None, None) => {}
        }
    }

    SyncPlan {
        pull_from_remote,
        delete_local,
        push_to_remote,
        delete_remote,
        conflicts,
    }
}

/// Checks file sizes before syncing to GitHub: blocks files over `hard_limit` and returns
/// warnings for files over `warn_limit` (recommending Cloudflare R2 / `.gitignore`).
pub fn check_files_size_limits(
    vault_dir: &Path,
    rel_paths: &[String],
    hard_limit: u64,
    warn_limit: u64,
) -> Result<Vec<String>, String> {
    let mut warnings = Vec::new();
    for rel in rel_paths {
        let full = vault_dir.join(rel);
        let Ok(meta) = fs::metadata(&full) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let bytes = meta.len();
        if bytes > hard_limit {
            return Err(format!(
                "File \"{rel}\" ({:.1} MB) exceeds the {} MB GitHub sync limit. Move images to Cloudflare R2 or add it to .gitignore.",
                bytes as f64 / (1024.0 * 1024.0),
                hard_limit / (1024 * 1024)
            ));
        }
        if bytes > warn_limit {
            warnings.push(format!(
                "Large file \"{rel}\" ({:.1} MB) synced to GitHub — consider Cloudflare R2 for images.",
                bytes as f64 / (1024.0 * 1024.0)
            ));
        }
    }
    Ok(warnings)
}

// ---------------------------------------------------------------------------
// Desktop real `.git` engine (`#[cfg(desktop)]`)
// ---------------------------------------------------------------------------

#[cfg(desktop)]
fn build_git_auth_header(token: Option<&str>) -> Option<String> {
    let tok = token?.trim();
    if tok.is_empty() {
        return None;
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(format!("x-access-token:{tok}"));
    Some(format!(
        "http.https://github.com/.extraHeader=Authorization: Basic {b64}"
    ))
}

#[cfg(desktop)]
pub(crate) fn run_git(
    cwd: Option<&Path>,
    args: &[&str],
    token: Option<&str>,
) -> Result<std::process::Output, String> {
    let mut cmd = std::process::Command::new("git");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Nib is a GUI process. Git is a noninteractive console helper whose
        // stdout/stderr are captured below. Do not let Windows open a terminal
        // window for each invocation (including startup sync and status polling).
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    if let Some(header_cfg) = build_git_auth_header(token) {
        // Clear inherited credential helpers (e.g. macOS osxkeychain) so they never conflict
        // or send duplicate/stale Authorization headers alongside the user-provided PAT.
        cmd.arg("-c").arg("credential.helper=");
        cmd.arg("-c").arg(header_cfg);
    }
    cmd.args(args);
    cmd.output()
        .map_err(|e| format!("Failed to invoke git CLI (is git installed?): {e}"))
}

#[cfg(desktop)]
fn format_git_auth_error(action: &str, stderr: &str, has_token: bool) -> String {
    let lower = stderr.to_lowercase();
    if lower.contains("403")
        || lower.contains("write access to repository not granted")
        || lower.contains("authentication failed")
        || lower.contains("401")
    {
        if has_token {
            return format!(
                "{action} failed: {stderr}\nHint: Verify your GitHub PAT has \"Contents: Read and write\" permission for this repository (or clear the PAT field to use your system git credentials)."
            );
        }
        return format!(
            "{action} failed: {stderr}\nHint: Enter a GitHub Personal Access Token with \"Contents: Read and write\" access to this repository."
        );
    }
    format!("{action} failed: {stderr}")
}

#[cfg(desktop)]
fn git_stdout(output: &std::process::Output) -> String {
    String::from_utf8_lossy(&output.stdout).trim().to_string()
}

#[cfg(desktop)]
pub(crate) fn git_stderr(output: &std::process::Output) -> String {
    let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if err.is_empty() {
        git_stdout(output)
    } else {
        err
    }
}

#[cfg(desktop)]
fn ensure_gitignore(vault_dir: &Path) {
    let gi_path = vault_dir.join(".gitignore");
    let existing = fs::read_to_string(&gi_path).unwrap_or_default();
    let mut additions = Vec::new();
    for entry in [".DS_Store", ".nib/cache/"] {
        if !existing.lines().any(|l| l.trim() == entry) {
            additions.push(entry);
        }
    }
    if !additions.is_empty() {
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        for entry in additions {
            next.push_str(entry);
            next.push('\n');
        }
        let _ = fs::write(gi_path, next);
    }
}

#[cfg(desktop)]
fn ensure_git_identity(vault_dir: &Path) {
    let name_ok = run_git(Some(vault_dir), &["config", "user.name"], None)
        .map(|o| o.status.success() && !git_stdout(&o).is_empty())
        .unwrap_or(false);
    if !name_ok {
        let _ = run_git(Some(vault_dir), &["config", "user.name", "Nib"], None);
    }
    let email_ok = run_git(Some(vault_dir), &["config", "user.email"], None)
        .map(|o| o.status.success() && !git_stdout(&o).is_empty())
        .unwrap_or(false);
    if !email_ok {
        let _ = run_git(
            Some(vault_dir),
            &["config", "user.email", "nib@local"],
            None,
        );
    }
}

#[cfg(desktop)]
pub fn setup_desktop_github_vault(
    owner: &str,
    repo: &str,
    vault_dir: &Path,
    branch: &str,
    token: Option<&str>,
    commit_msg: &str,
) -> Result<SyncResult, String> {
    let remote_url = github_https_url(owner, repo);
    let has_git = vault_dir.join(".git").exists();
    let is_empty_dir = !vault_dir.exists()
        || fs::read_dir(vault_dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);

    if !has_git && is_empty_dir {
        if let Some(parent) = vault_dir.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create parent folder: {e}"))?;
        }
        let target_str = vault_dir.to_string_lossy().to_string();
        // Fast shallow single-branch clone avoids downloading full git history during setup
        let mut clone_out = run_git(
            None,
            &[
                "clone",
                "--depth",
                "1",
                "--single-branch",
                "--branch",
                branch,
                &remote_url,
                &target_str,
            ],
            token,
        )?;
        if !clone_out.status.success() {
            let first_err = git_stderr(&clone_out).to_lowercase();
            let is_auth = first_err.contains("403")
                || first_err.contains("401")
                || first_err.contains("authentication failed")
                || first_err.contains("not granted")
                || first_err.contains("not found");
            if !is_auth {
                clone_out = run_git(None, &["clone", "--depth", "1", &remote_url, &target_str], token)?;
            }
        }
        if clone_out.status.success() {
            ensure_git_identity(vault_dir);
            ensure_gitignore(vault_dir);
            let head_sha = run_git(Some(vault_dir), &["rev-parse", "HEAD"], None)
                .ok()
                .filter(|o| o.status.success())
                .map(|o| git_stdout(&o));
            let dirty = run_git(Some(vault_dir), &["status", "--porcelain"], None)
                .ok()
                .map(|o| !git_stdout(&o).is_empty())
                .unwrap_or(false);
            if !dirty {
                return Ok(SyncResult {
                    pulled: 0,
                    pushed: 0,
                    deleted_local: 0,
                    deleted_remote: 0,
                    conflicts: Vec::new(),
                    merged: Vec::new(),
                    head_sha,
                    synced_at: Utc::now().to_rfc3339(),
                    message: "Connected".to_string(),
                    updated_blobs: None,
                    warnings: Vec::new(),
                    ref_etag: None,
                });
            }
        } else {
            let err_text = git_stderr(&clone_out);
            let lower = err_text.to_lowercase();
            // Do not mask auth / permission / not-found errors by running `git init`
            if lower.contains("403")
                || lower.contains("401")
                || lower.contains("authentication failed")
                || lower.contains("not granted")
                || lower.contains("not found")
            {
                return Err(format_git_auth_error(
                    "git clone",
                    &err_text,
                    token.map(|t| !t.trim().is_empty()).unwrap_or(false),
                ));
            }
            // Fallback for genuinely empty repositories or non-default branch setups
            fs::create_dir_all(vault_dir)
                .map_err(|e| format!("Failed to create vault folder: {e}"))?;
            let init_out = run_git(Some(vault_dir), &["init", "-b", branch], None)?;
            if !init_out.status.success() {
                return Err(format!("git clone failed: {err_text}"));
            }
            let _ = run_git(
                Some(vault_dir),
                &["remote", "add", "origin", &remote_url],
                None,
            );
            ensure_git_identity(vault_dir);
            ensure_gitignore(vault_dir);
        }
    } else if !has_git {
        fs::create_dir_all(vault_dir)
            .map_err(|e| format!("Failed to create vault folder: {e}"))?;
        let init_out = run_git(Some(vault_dir), &["init", "-b", branch], None)?;
        if !init_out.status.success() {
            return Err(format!("git init failed: {}", git_stderr(&init_out)));
        }
        ensure_git_identity(vault_dir);
        ensure_gitignore(vault_dir);
        let _ = run_git(
            Some(vault_dir),
            &["remote", "add", "origin", &remote_url],
            None,
        );
    } else {
        ensure_git_identity(vault_dir);
        let set_url = run_git(
            Some(vault_dir),
            &["remote", "set-url", "origin", &remote_url],
            None,
        )?;
        if !set_url.status.success() {
            let _ = run_git(
                Some(vault_dir),
                &["remote", "add", "origin", &remote_url],
                None,
            );
        }
    }

    sync_desktop_git_vault(vault_dir, branch, token, commit_msg)
}

#[cfg(desktop)]
fn pending_git_paths(vault_dir: &Path) -> Vec<String> {
    let Ok(out) = run_git(Some(vault_dir), &["status", "--porcelain", "-uall", "-z"], None)
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let mut paths = Vec::new();
    let mut entries = out.stdout.split(|&b| b == 0);
    while let Some(raw) = entries.next() {
        if raw.len() < 4 {
            continue;
        }
        let x = raw[0] as char;
        let y = raw[1] as char;
        let path = String::from_utf8_lossy(&raw[3..]).to_string();
        if x == 'R' || x == 'C' || y == 'R' || y == 'C' {
            let _ = entries.next();
        }
        if x != 'D' && y != 'D' && !path.is_empty() {
            paths.push(path);
        }
    }
    paths
}

/// Commits everything that changed and returns how many files that were.
#[cfg(desktop)]
pub(crate) fn commit_all(vault_dir: &Path, message: &str) -> Result<usize, String> {
    let status_out = run_git(Some(vault_dir), &["status", "--porcelain"], None)?;
    let changed = git_stdout(&status_out).lines().filter(|l| !l.trim().is_empty()).count();
    if changed == 0 {
        return Ok(0);
    }
    let add_out = run_git(Some(vault_dir), &["add", "-A"], None)?;
    if !add_out.status.success() {
        return Err(format!("git add failed: {}", git_stderr(&add_out)));
    }
    let commit_out = run_git(Some(vault_dir), &["commit", "-m", message], None)?;
    if commit_out.status.success() {
        return Ok(changed);
    }
    // What `git status` lists is not always something to commit, such as a changed submodule
    let staged = run_git(Some(vault_dir), &["diff", "--cached", "--quiet"], None)?;
    if staged.status.success() {
        return Ok(0);
    }
    Err(format!("git commit failed: {}", git_stderr(&commit_out)))
}

#[cfg(desktop)]
pub fn sync_desktop_git_vault(
    vault_dir: &Path,
    branch: &str,
    token: Option<&str>,
    commit_msg: &str,
) -> Result<SyncResult, String> {
    if !vault_dir.join(".git").exists() {
        return Err(format!(
            "Not a Git repository: {}",
            vault_dir.display()
        ));
    }

    ensure_git_identity(vault_dir);

    let mut pushed = 0usize;
    let mut pulled = 0usize;
    let mut conflicts = Vec::new();

    // 1. Check current branch name (fallback to configured branch)
    let cur_branch = run_git(Some(vault_dir), &["rev-parse", "--abbrev-ref", "HEAD"], None)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| git_stdout(&o))
        .filter(|b| !b.is_empty() && b != "HEAD")
        .unwrap_or_else(|| branch.to_string());

    // 2. Guard against large binaries before staging/committing, then commit local changes
    let pending_paths = pending_git_paths(vault_dir);
    let warnings = check_files_size_limits(
        vault_dir,
        &pending_paths,
        GITHUB_HARD_FILE_LIMIT_BYTES,
        GITHUB_WARN_FILE_LIMIT_BYTES,
    )?;
    pushed += commit_all(vault_dir, commit_msg)?;

    let has_local_head = run_git(Some(vault_dir), &["rev-parse", "--verify", "HEAD"], None)
        .map(|o| o.status.success())
        .unwrap_or(false);

    // 3. Fetch remote branch
    let fetch_out = run_git(Some(vault_dir), &["fetch", "origin", &cur_branch], token)?;
    let remote_ref = format!("origin/{cur_branch}");
    let has_remote_ref = fetch_out.status.success()
        && run_git(Some(vault_dir), &["rev-parse", "--verify", &remote_ref], None)
            .map(|o| o.status.success())
            .unwrap_or(false);

    if !fetch_out.status.success() {
        let stderr = git_stderr(&fetch_out);
        // Ignore "couldn't find remote ref" for brand-new empty repositories
        if !stderr.contains("couldn't find remote ref") && !stderr.contains("Couldn't find remote ref") {
            return Err(format_git_auth_error(
                "git fetch",
                &stderr,
                token.map(|t| !t.trim().is_empty()).unwrap_or(false),
            ));
        }
    }

    // 4. Integrate remote changes if remote branch exists
    if has_remote_ref {
        if !has_local_head {
            let checkout = run_git(
                Some(vault_dir),
                &["checkout", "-B", &cur_branch, &remote_ref],
                None,
            )?;
            if !checkout.status.success() {
                return Err(format!("git checkout failed: {}", git_stderr(&checkout)));
            }
            pulled += 1;
        } else {
            let local_sha = git_stdout(&run_git(Some(vault_dir), &["rev-parse", "HEAD"], None)?);
            let remote_sha =
                git_stdout(&run_git(Some(vault_dir), &["rev-parse", &remote_ref], None)?);

            if local_sha != remote_sha {
                let remote_is_ancestor = run_git(
                    Some(vault_dir),
                    &["merge-base", "--is-ancestor", &remote_ref, "HEAD"],
                    None,
                )
                .map(|o| o.status.success())
                .unwrap_or(false);

                if !remote_is_ancestor {
                    let count_out = run_git(
                        Some(vault_dir),
                        &["diff", "--name-only", "HEAD", &remote_ref],
                        None,
                    );
                    let remote_changed_count = count_out
                        .ok()
                        .map(|o| git_stdout(&o).lines().filter(|l| !l.trim().is_empty()).count())
                        .unwrap_or(1);

                    let merge_out = run_git(
                        Some(vault_dir),
                        &[
                            "merge",
                            "--no-edit",
                            "--allow-unrelated-histories",
                            &remote_ref,
                        ],
                        None,
                    )?;

                    if merge_out.status.success() {
                        pulled += remote_changed_count.max(1);
                    } else {
                        // Resolve conflicts non-destructively: preserve local copy alongside remote
                        let unmerged_out = run_git(
                            Some(vault_dir),
                            &["diff", "--name-only", "--diff-filter=U"],
                            None,
                        )?;
                        let unmerged_files: Vec<String> = git_stdout(&unmerged_out)
                            .lines()
                            .map(|l| l.trim().to_string())
                            .filter(|l| !l.is_empty())
                            .collect();

                        if unmerged_files.is_empty() {
                            let _ = run_git(Some(vault_dir), &["merge", "--abort"], None);
                            return Err(format!("git merge failed: {}", git_stderr(&merge_out)));
                        }

                        let stamp = Local::now().format("%Y%m%d-%H%M").to_string();
                        for rel in &unmerged_files {
                            let spec = format!("HEAD:{rel}");
                            if let Ok(ours) = run_git(Some(vault_dir), &["show", &spec], None) {
                                if ours.status.success() {
                                    let conflict_rel =
                                        make_conflict_path(rel, device_label(), &stamp);
                                    let conflict_full = vault_dir.join(&conflict_rel);
                                    if let Some(parent) = conflict_full.parent() {
                                        let _ = fs::create_dir_all(parent);
                                    }
                                    let _ = fs::write(&conflict_full, &ours.stdout);
                                    let _ = run_git(
                                        Some(vault_dir),
                                        &["add", "--", &conflict_rel],
                                        None,
                                    );
                                    conflicts.push(conflict_rel);
                                }
                            }
                            let _ = run_git(
                                Some(vault_dir),
                                &["checkout", "--theirs", "--", rel],
                                None,
                            );
                            let _ = run_git(Some(vault_dir), &["add", "--", rel], None);
                        }

                        let resolve_msg = format!("{commit_msg} (conflict copies saved)");
                        let commit_merge =
                            run_git(Some(vault_dir), &["commit", "-m", &resolve_msg], None)?;
                        if !commit_merge.status.success() {
                            let _ = run_git(Some(vault_dir), &["merge", "--abort"], None);
                            return Err(format!(
                                "Failed to finalize conflict merge: {}",
                                git_stderr(&commit_merge)
                            ));
                        }
                        pulled += unmerged_files.len();
                        pushed += conflicts.len();
                    }
                }
            }
        }
    }

    // 5. Push if local HEAD exists and differs from remote
    let head_sha = run_git(Some(vault_dir), &["rev-parse", "HEAD"], None)
        .ok()
        .filter(|o| o.status.success())
        .map(|o| git_stdout(&o));

    if let Some(ref local_sha) = head_sha {
        let remote_sha = run_git(Some(vault_dir), &["rev-parse", &remote_ref], None)
            .ok()
            .filter(|o| o.status.success())
            .map(|o| git_stdout(&o));
        if remote_sha.as_deref() != Some(local_sha.as_str()) {
            let push_out = run_git(
                Some(vault_dir),
                &["push", "-u", "origin", &cur_branch],
                token,
            )?;
            if !push_out.status.success() {
                return Err(format_git_auth_error(
                    "git push",
                    &git_stderr(&push_out),
                    token.map(|t| !t.trim().is_empty()).unwrap_or(false),
                ));
            }
            if pushed == 0 {
                pushed = 1;
            }
        }
    }

    let message = if !conflicts.is_empty() {
        format!(
            "Synced ({} conflict copy saved)",
            conflicts.len()
        )
    } else if pulled > 0 && pushed > 0 {
        format!("Synced (↓{pulled} ↑{pushed})")
    } else if pulled > 0 {
        format!("Pulled {pulled} changes")
    } else if pushed > 0 {
        format!("Pushed {pushed} changes")
    } else {
        "Up to date".to_string()
    };

    Ok(SyncResult {
        pulled,
        pushed,
        deleted_local: 0,
        deleted_remote: 0,
        conflicts,
        merged: Vec::new(),
        head_sha,
        synced_at: Utc::now().to_rfc3339(),
        message,
        updated_blobs: None,
        warnings,
        ref_etag: None,
    })
}

// ---------------------------------------------------------------------------
// Pure-Rust GitHub Git Data API Delta Sync Engine (used on iOS / mobile)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct GhRefResponse {
    pub(crate) object: GhRefObject,
}

#[derive(Deserialize)]
pub(crate) struct GhRefObject {
    pub(crate) sha: String,
}

#[derive(Deserialize)]
pub(crate) struct GhCommitResponse {
    pub(crate) tree: GhShaObj,
}

#[derive(Deserialize)]
pub(crate) struct GhShaObj {
    pub(crate) sha: String,
}

#[derive(Deserialize)]
pub(crate) struct GhTreeResponse {
    pub(crate) tree: Vec<GhTreeEntry>,
    #[serde(default)]
    pub(crate) truncated: bool,
}

#[derive(Deserialize)]
struct GhRepoResponse {
    default_branch: String,
}

#[derive(Deserialize)]
pub(crate) struct GhTreeEntry {
    pub(crate) path: String,
    #[serde(rename = "type")]
    pub(crate) entry_type: String,
    pub(crate) sha: String,
}

#[derive(Serialize)]
struct GhCreateBlobReq {
    content: String,
    encoding: &'static str,
}

#[derive(Serialize)]
struct GhCreateTreeEntry {
    path: String,
    mode: &'static str,
    #[serde(rename = "type")]
    entry_type: &'static str,
    sha: Option<String>,
}

#[derive(Serialize)]
struct GhCreateTreeReq {
    base_tree: String,
    tree: Vec<GhCreateTreeEntry>,
}

#[derive(Serialize)]
struct GhCreateCommitReq {
    message: String,
    tree: String,
    parents: Vec<String>,
}

#[derive(Serialize)]
struct GhUpdateRefReq {
    sha: String,
    force: bool,
}

#[derive(Serialize)]
struct GhPutContentsReq {
    message: String,
    content: String,
    branch: String,
}

pub(crate) fn gh_client(token: Option<&str>) -> Result<reqwest::Client, String> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::USER_AGENT,
        reqwest::header::HeaderValue::from_static("Nib-Notes/0.1"),
    );
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("application/vnd.github+json"),
    );
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        let val = reqwest::header::HeaderValue::from_str(&format!("Bearer {tok}"))
            .map_err(|e| format!("Invalid GitHub token format: {e}"))?;
        headers.insert(reqwest::header::AUTHORIZATION, val);
    }
    reqwest::Client::builder()
        .default_headers(headers)
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

pub(crate) async fn gh_get_json<T: for<'de> Deserialize<'de>>(
    client: &reqwest::Client,
    url: &str,
) -> Result<(u16, Option<T>, String), String> {
    let (status, parsed, _, body) = gh_get_json_conditional(client, url, None).await?;
    Ok((status, parsed, body))
}

pub(crate) async fn gh_get_json_conditional<T: for<'de> Deserialize<'de>>(
    client: &reqwest::Client,
    url: &str,
    if_none_match: Option<&str>,
) -> Result<(u16, Option<T>, Option<String>, String), String> {
    let mut req = client.get(url);
    if let Some(etag) = if_none_match.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("GitHub network error: {e}"))?;
    let status = resp.status().as_u16();
    let etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read GitHub response: {e}"))?;
    if status == 304 {
        return Ok((status, None, etag, String::new()));
    }
    if (200..300).contains(&status) {
        let parsed = serde_json::from_slice::<T>(&bytes)
            .map_err(|e| format!("Failed to parse GitHub JSON: {e}"))?;
        Ok((status, Some(parsed), etag, String::new()))
    } else {
        Ok((status, None, etag, String::from_utf8_lossy(&bytes).to_string()))
    }
}

pub(crate) async fn gh_post_json<B: Serialize, T: for<'de> Deserialize<'de>>(
    client: &reqwest::Client,
    url: &str,
    body: &B,
) -> Result<T, String> {
    let payload = serde_json::to_vec(body).map_err(|e| format!("JSON encode error: {e}"))?;
    let resp = client
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|e| format!("GitHub network error: {e}"))?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read GitHub response: {e}"))?;
    if !status.is_success() {
        return Err(format!(
            "GitHub API error ({status}): {}",
            String::from_utf8_lossy(&bytes)
        ));
    }
    serde_json::from_slice::<T>(&bytes)
        .map_err(|e| format!("Failed to parse GitHub JSON: {e}"))
}

pub(crate) async fn download_gh_blob(
    client: &reqwest::Client,
    repo_api: &str,
    sha: &str,
) -> Result<Vec<u8>, String> {
    let url = format!("{repo_api}/git/blobs/{sha}");
    let resp = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/vnd.github.raw+json")
        .send()
        .await
        .map_err(|e| format!("GitHub network error: {e}"))?;
    let status = resp.status();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed to read GitHub blob: {e}"))?;
    if !status.is_success() {
        return Err(format!(
            "Failed to download blob ({status}): {}",
            String::from_utf8_lossy(&bytes)
        ));
    }
    Ok(bytes.to_vec())
}

/// Whether a note is still what the sync was planned with (`None`: not there). It is not when the
/// user typed in it meanwhile; leaving it alone lets the next sync see the edit.
fn unchanged_since_scan(path: &Path, scanned: Option<&String>) -> bool {
    match (fs::read(path), scanned) {
        (Ok(bytes), Some(sha)) => git_blob_sha1(&bytes) == *sha,
        (Err(_), None) => true,
        _ => false,
    }
}

/// Downloads notes over their scanned version and returns the ones that were written.
async fn download_blobs_concurrent(
    client: &reqwest::Client,
    repo_api: &str,
    items: Vec<(String, String)>,
    vault_dir: &Path,
    scanned: &HashMap<String, String>,
) -> Result<Vec<(String, String)>, String> {
    use std::sync::Arc;
    use tokio::sync::Semaphore;
    use tokio::task::JoinSet;

    if items.is_empty() {
        return Ok(Vec::new());
    }

    let sem = Arc::new(Semaphore::new(16));
    let mut set = JoinSet::new();

    for (rel, sha) in items {
        let client = client.clone();
        let repo_api = repo_api.to_string();
        let full = vault_dir.join(&rel);
        let before = scanned.get(&rel).cloned();
        let sem = Arc::clone(&sem);
        set.spawn(async move {
            let _permit = sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Download semaphore error: {e}"))?;
            let data = download_gh_blob(&client, &repo_api, &sha).await?;
            if !unchanged_since_scan(&full, before.as_ref()) {
                return Ok(None);
            }
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create folder for {rel}: {e}"))?;
            }
            fs::write(&full, data).map_err(|e| format!("Failed to write {rel}: {e}"))?;
            Ok::<_, String>(Some((rel, sha)))
        });
    }

    let mut written = Vec::new();
    while let Some(res) = set.join_next().await {
        written.extend(res.map_err(|e| format!("Download task failed: {e}"))??);
    }
    Ok(written)
}

/// GitHub answers 404 both for a missing branch and for a repository it will not show. `Ok` means
/// the repository is there and only lacks its first commit.
pub(crate) async fn check_missing_ref(
    client: &reqwest::Client,
    repo_api: &str,
    branch: &str,
) -> Result<(), String> {
    let mut parts = repo_api.rsplit('/');
    let (repo, owner) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
    let name = format!("{owner}/{repo}");
    match gh_get_json::<GhRepoResponse>(client, repo_api).await? {
        (_, Some(found), _) if found.default_branch == branch => Ok(()),
        (_, Some(found), _) => Err(format!(
            "{name} has no branch \"{branch}\". Its default branch is \"{}\".",
            found.default_branch
        )),
        (404, _, _) => Err(format!("{name} was not found, or the token has no access to it.")),
        (status, _, err) => Err(format!("Failed to access {name} ({status}): {err}")),
    }
}

/// `repo_api` is the repository's address, such as `https://api.github.com/repos/me/notes`.
#[cfg_attr(desktop, allow(dead_code))]
pub async fn sync_with_api(
    repo_api: &str,
    vault_dir: &Path,
    branch: &str,
    token: Option<&str>,
    commit_msg: &str,
    base_blobs: &HashMap<String, String>,
    last_sync_sha: Option<&str>,
    last_ref_etag: Option<&str>,
) -> Result<SyncResult, String> {
    fs::create_dir_all(vault_dir)
        .map_err(|e| format!("Failed to create vault directory: {e}"))?;

    let client = gh_client(token)?;
    let ref_url = format!("{repo_api}/git/ref/heads/{branch}");
    let (mut ref_status, mut ref_opt, mut current_etag, mut ref_err) =
        gh_get_json_conditional::<GhRefResponse>(&client, &ref_url, last_ref_etag).await?;
    if ref_status == 404 {
        check_missing_ref(&client, repo_api, branch).await?;
    }

    let local_blobs = scan_local_blobs(vault_dir)?;
    // An emptied or vanished vault folder is not "the user deleted every note": forget the last
    // sync and download everything again instead of pushing the deletions.
    let no_base = HashMap::new();
    let base_blobs = if local_blobs.is_empty() { &no_base } else { base_blobs };

    if ref_status == 304 {
        let preserved_etag = current_etag
            .clone()
            .or_else(|| last_ref_etag.map(str::to_string));
        if let Some(sha) = last_sync_sha {
            if !local_blobs.is_empty() && local_blobs == *base_blobs {
                return Ok(SyncResult {
                    pulled: 0,
                    pushed: 0,
                    deleted_local: 0,
                    deleted_remote: 0,
                    conflicts: Vec::new(),
                    merged: Vec::new(),
                    head_sha: Some(sha.to_string()),
                    synced_at: Utc::now().to_rfc3339(),
                    message: "Up to date".to_string(),
                    updated_blobs: Some(local_blobs),
                    warnings: Vec::new(),
                    ref_etag: preserved_etag,
                });
            }
            ref_opt = Some(GhRefResponse {
                object: GhRefObject {
                    sha: sha.to_string(),
                },
            });
            current_etag = preserved_etag;
        } else {
            // No stored head SHA alongside cached ETag: re-fetch ref unconditionally
            let (s, o, e, err) =
                gh_get_json_conditional::<GhRefResponse>(&client, &ref_url, None).await?;
            ref_status = s;
            ref_opt = o;
            current_etag = e;
            ref_err = err;
            if ref_status == 404 {
                check_missing_ref(&client, repo_api, branch).await?;
            }
        }
    }

    // Brand-new repository without any commit
    if ref_status == 404 || ref_status == 409 {
        if local_blobs.is_empty() {
            return Ok(SyncResult {
                pulled: 0,
                pushed: 0,
                deleted_local: 0,
                deleted_remote: 0,
                conflicts: Vec::new(),
                merged: Vec::new(),
                head_sha: None,
                synced_at: Utc::now().to_rfc3339(),
                message: "Connected (empty repository)".to_string(),
                updated_blobs: Some(HashMap::new()),
                warnings: Vec::new(),
                ref_etag: None,
            });
        }
        if token.map(str::trim).unwrap_or("").is_empty() {
            return Err("GitHub Personal Access Token is required to push to this repository.".to_string());
        }
        // Seed first file via Contents API so branch ref is created
        let mut paths: Vec<String> = local_blobs.keys().cloned().collect();
        paths.sort();
        check_files_size_limits(
            vault_dir,
            &paths,
            GITHUB_HARD_FILE_LIMIT_BYTES,
            GITHUB_WARN_FILE_LIMIT_BYTES,
        )?;
        let first = &paths[0];
        let bytes = fs::read(vault_dir.join(first))
            .map_err(|e| format!("Failed to read {first}: {e}"))?;
        let mut put_url = reqwest::Url::parse(&format!("{repo_api}/contents"))
            .map_err(|e| format!("Invalid repository address: {e}"))?;
        if let Ok(mut segments) = put_url.path_segments_mut() {
            segments.extend(first.split('/'));
        }
        let req = GhPutContentsReq {
            message: commit_msg.to_string(),
            content: base64::engine::general_purpose::STANDARD.encode(&bytes),
            branch: branch.to_string(),
        };
        let payload = serde_json::to_vec(&req).map_err(|e| e.to_string())?;
        let resp = client
            .put(put_url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| format!("GitHub network error: {e}"))?;
        if !resp.status().is_success() {
            let txt = resp.text().await.unwrap_or_default();
            return Err(format!("Failed to initialize repository branch: {txt}"));
        }
        // Re-fetch ref and continue for remaining files
        let (_, seeded_ref, err) = gh_get_json::<GhRefResponse>(&client, &ref_url).await?;
        if seeded_ref.is_none() {
            return Err(format!("Repository initialized, but ref fetch failed: {err}"));
        }
        let mut seeded_base = HashMap::new();
        seeded_base.insert(first.clone(), local_blobs[first].clone());
        return Box::pin(sync_with_api(
            repo_api,
            vault_dir,
            branch,
            token,
            commit_msg,
            &seeded_base,
            None,
            None,
        ))
        .await;
    }

    let remote_commit_sha = ref_opt
        .ok_or_else(|| format!("Failed to access the repository ({ref_status}): {ref_err}"))?
        .object
        .sha;

    if Some(remote_commit_sha.as_str()) == last_sync_sha
        && !local_blobs.is_empty()
        && local_blobs == *base_blobs
    {
        return Ok(SyncResult {
            pulled: 0,
            pushed: 0,
            deleted_local: 0,
            deleted_remote: 0,
            conflicts: Vec::new(),
            merged: Vec::new(),
            head_sha: Some(remote_commit_sha),
            synced_at: Utc::now().to_rfc3339(),
            message: "Up to date".to_string(),
            updated_blobs: Some(local_blobs),
            warnings: Vec::new(),
            ref_etag: current_etag,
        });
    }

    let commit_url =
        format!("{repo_api}/git/commits/{remote_commit_sha}");
    let (c_status, commit_opt, c_err) = gh_get_json::<GhCommitResponse>(&client, &commit_url).await?;
    let base_tree_sha = commit_opt
        .ok_or_else(|| format!("Failed to read commit ({c_status}): {c_err}"))?
        .tree
        .sha;

    let tree_url =
        format!("{repo_api}/git/trees/{base_tree_sha}?recursive=1");
    let (t_status, tree_opt, t_err) = gh_get_json::<GhTreeResponse>(&client, &tree_url).await?;
    let tree_resp = tree_opt.ok_or_else(|| format!("Failed to read tree ({t_status}): {t_err}"))?;

    if tree_resp.truncated {
        // Whatever GitHub left out would otherwise look deleted
        return Err("The repository has too many files to sync on this device.".to_string());
    }

    let mut remote_blobs = HashMap::new();
    for entry in tree_resp.tree {
        if entry.entry_type == "blob" && !should_skip_rel_path(&entry.path) {
            remote_blobs.insert(entry.path, entry.sha);
        }
    }

    let plan = compute_sync_plan(base_blobs, &local_blobs, &remote_blobs);

    // What both sides agree on after this sync. A note changed meanwhile keeps its old entry, so
    // the next sync still knows which side moved.
    let mut next_blobs = local_blobs.clone();
    let keep_old_entry = |next: &mut HashMap<String, String>, rel: &str| match base_blobs.get(rel) {
        Some(sha) => next.insert(rel.to_string(), sha.clone()),
        None => next.remove(rel),
    };
    let mut pulled = 0usize;
    let mut deleted_local = 0usize;
    let mut conflicts = Vec::new();
    let mut upload_paths = plan.push_to_remote.clone();

    // 1. Pull non-conflicting remote files concurrently (16 in flight over HTTP/2)
    let pull_items: Vec<(String, String)> = plan
        .pull_from_remote
        .iter()
        .filter_map(|rel| remote_blobs.get(rel).map(|sha| (rel.clone(), sha.clone())))
        .collect();
    for (rel, _) in &pull_items {
        keep_old_entry(&mut next_blobs, rel);
    }
    let written =
        download_blobs_concurrent(&client, repo_api, pull_items, vault_dir, &local_blobs).await?;
    pulled += written.len();
    next_blobs.extend(written);

    // 2. Delete files removed remotely (only unmodified local files reach here)
    for rel in &plan.delete_local {
        let full = vault_dir.join(rel);
        if !unchanged_since_scan(&full, local_blobs.get(rel)) {
            keep_old_entry(&mut next_blobs, rel);
            continue;
        }
        fs::remove_file(&full).map_err(|e| format!("Failed to delete {rel}: {e}"))?;
        deleted_local += 1;
        next_blobs.remove(rel);
    }

    // 3. Handle conflicts non-destructively: preserve local copy + pull remote
    let stamp = Local::now().format("%Y%m%d-%H%M").to_string();
    let mut conflict_pull_items = Vec::new();
    for rel in &plan.conflicts {
        let orig_full = vault_dir.join(rel);
        if orig_full.exists() {
            let conflict_rel = make_conflict_path(rel, device_label(), &stamp);
            let conflict_full = vault_dir.join(&conflict_rel);
            if let Some(parent) = conflict_full.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(&orig_full, &conflict_full)
                .map_err(|e| format!("Failed to write conflict copy {conflict_rel}: {e}"))?;
            if let Some(local_sha) = next_blobs.get(rel).cloned() {
                next_blobs.insert(conflict_rel.clone(), local_sha);
            }
            conflicts.push(conflict_rel.clone());
            upload_paths.push(conflict_rel);
        }
        if let Some(sha) = remote_blobs.get(rel) {
            conflict_pull_items.push((rel.clone(), sha.clone()));
        }
    }
    for (rel, _) in &conflict_pull_items {
        keep_old_entry(&mut next_blobs, rel);
    }
    let written =
        download_blobs_concurrent(&client, repo_api, conflict_pull_items, vault_dir, &local_blobs)
            .await?;
    pulled += written.len();
    next_blobs.extend(written);

    // 4. Push local additions / edits / conflict copies / deletions as one atomic commit
    let mut final_sha = remote_commit_sha.clone();
    let mut pushed = 0usize;
    let mut deleted_remote = 0usize;
    let mut warnings = Vec::new();
    let mut final_etag = current_etag;

    if !upload_paths.is_empty() || !plan.delete_remote.is_empty() {
        if token.map(str::trim).unwrap_or("").is_empty() {
            return Err("GitHub Personal Access Token is required to push local changes.".to_string());
        }
        warnings = check_files_size_limits(
            vault_dir,
            &upload_paths,
            GITHUB_HARD_FILE_LIMIT_BYTES,
            GITHUB_WARN_FILE_LIMIT_BYTES,
        )?;

        use std::sync::Arc;
        use tokio::sync::Semaphore;
        use tokio::task::JoinSet;

        let sem = Arc::new(Semaphore::new(12));
        let mut upload_set = JoinSet::new();
        let blob_url = format!("{repo_api}/git/blobs");

        for rel in &upload_paths {
            let client = client.clone();
            let blob_url = blob_url.clone();
            let rel = rel.clone();
            let full = vault_dir.join(&rel);
            let sem = Arc::clone(&sem);
            upload_set.spawn(async move {
                let _permit = sem
                    .acquire_owned()
                    .await
                    .map_err(|e| format!("Upload semaphore error: {e}"))?;
                let bytes =
                    fs::read(&full).map_err(|e| format!("Failed to read {rel} for upload: {e}"))?;
                let created: GhShaObj = gh_post_json(
                    &client,
                    &blob_url,
                    &GhCreateBlobReq {
                        content: base64::engine::general_purpose::STANDARD.encode(&bytes),
                        encoding: "base64",
                    },
                )
                .await?;
                Ok::<(String, String), String>((rel, created.sha))
            });
        }

        let mut tree_entries = Vec::with_capacity(upload_paths.len() + plan.delete_remote.len());
        while let Some(res) = upload_set.join_next().await {
            let (rel, sha) = res.map_err(|e| format!("Upload task failed: {e}"))??;
            next_blobs.insert(rel.clone(), sha.clone());
            tree_entries.push(GhCreateTreeEntry {
                path: rel,
                mode: "100644",
                entry_type: "blob",
                sha: Some(sha),
            });
            pushed += 1;
        }

        for rel in &plan.delete_remote {
            next_blobs.remove(rel);
            tree_entries.push(GhCreateTreeEntry {
                path: rel.clone(),
                mode: "100644",
                entry_type: "blob",
                sha: None,
            });
            deleted_remote += 1;
        }

        let create_tree_url = format!("{repo_api}/git/trees");
        let new_tree: GhShaObj = gh_post_json(
            &client,
            &create_tree_url,
            &GhCreateTreeReq {
                base_tree: base_tree_sha,
                tree: tree_entries,
            },
        )
        .await?;

        let create_commit_url = format!("{repo_api}/git/commits");
        let new_commit: GhShaObj = gh_post_json(
            &client,
            &create_commit_url,
            &GhCreateCommitReq {
                message: commit_msg.to_string(),
                tree: new_tree.sha,
                parents: vec![remote_commit_sha],
            },
        )
        .await?;

        let update_ref_url =
            format!("{repo_api}/git/refs/heads/{branch}");
        let payload = serde_json::to_vec(&GhUpdateRefReq {
            sha: new_commit.sha.clone(),
            force: false,
        })
        .map_err(|e| e.to_string())?;
        let patch_resp = client
            .patch(&update_ref_url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| format!("GitHub ref update failed: {e}"))?;
        if !patch_resp.status().is_success() {
            let txt = patch_resp.text().await.unwrap_or_default();
            return Err(format!("Failed to update remote branch ref: {txt}"));
        }
        final_sha = new_commit.sha;
        final_etag = None;
    }

    let updated_blobs = next_blobs;
    let message = if !conflicts.is_empty() {
        format!("Synced ({} conflict copy saved)", conflicts.len())
    } else if pulled > 0 && pushed > 0 {
        format!("Synced (↓{pulled} ↑{pushed})")
    } else if pulled > 0 || deleted_local > 0 {
        format!("Pulled {} changes", pulled + deleted_local)
    } else if pushed > 0 || deleted_remote > 0 {
        format!("Pushed {} changes", pushed + deleted_remote)
    } else {
        "Up to date".to_string()
    };

    Ok(SyncResult {
        pulled,
        pushed,
        deleted_local,
        deleted_remote,
        conflicts,
        merged: Vec::new(),
        head_sha: Some(final_sha),
        synced_at: Utc::now().to_rfc3339(),
        message,
        updated_blobs: Some(updated_blobs),
        warnings,
        ref_etag: final_etag,
    })
}

/// What a history commit did.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryResult {
    /// The branch head afterwards (`None` for an empty repository and vault)
    pub sha: Option<String>,
    pub added_or_changed: usize,
    pub deleted: usize,
    pub warnings: Vec<String>,
}

/// Commits the vault folder as it is to `branch`, one way: the repository keeps the history, the
/// folder is not changed. Files under `.github/` in the repository are left alone. Nothing is
/// committed when nothing changed.
pub async fn push_history_snapshot(
    repo_api: &str,
    vault_dir: &Path,
    branch: &str,
    token: &str,
    message: &str,
) -> Result<HistoryResult, String> {
    use std::sync::Arc;
    use tokio::sync::Semaphore;
    use tokio::task::JoinSet;

    if token.trim().is_empty() {
        return Err("GitHub Personal Access Token is required to save history.".to_string());
    }
    let client = gh_client(Some(token))?;
    let ref_url = format!("{repo_api}/git/ref/heads/{branch}");
    let local = scan_local_blobs(vault_dir)?;
    let mut warnings = Vec::new();
    let too_big: Vec<String> = local
        .keys()
        .filter(|rel| {
            fs::metadata(vault_dir.join(rel)).map(|m| m.len() > GITHUB_HARD_FILE_LIMIT_BYTES).unwrap_or(false)
        })
        .cloned()
        .collect();
    for rel in &too_big {
        warnings.push(format!("{rel} is larger than 50 MB and is not kept in the history"));
    }

    let (mut status, mut head, mut err) = gh_get_json::<GhRefResponse>(&client, &ref_url).await?;
    if status == 404 || status == 409 {
        if status == 404 {
            check_missing_ref(&client, repo_api, branch).await?;
        }
        let mut paths: Vec<&String> = local.keys().filter(|p| !too_big.contains(p)).collect();
        paths.sort();
        let Some(first) = paths.first() else {
            return Ok(HistoryResult { sha: None, added_or_changed: 0, deleted: 0, warnings });
        };
        // The Git Data API needs one commit first; the Contents API makes it
        let bytes = fs::read(vault_dir.join(first)).map_err(|e| format!("Failed to read {first}: {e}"))?;
        let mut put_url = reqwest::Url::parse(&format!("{repo_api}/contents"))
            .map_err(|e| format!("Invalid repository address: {e}"))?;
        if let Ok(mut segments) = put_url.path_segments_mut() {
            segments.extend(first.split('/'));
        }
        let payload = serde_json::to_vec(&GhPutContentsReq {
            message: message.to_string(),
            content: base64::engine::general_purpose::STANDARD.encode(&bytes),
            branch: branch.to_string(),
        })
        .map_err(|e| e.to_string())?;
        let resp = client
            .put(put_url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| format!("GitHub network error: {e}"))?;
        if !resp.status().is_success() {
            let txt = resp.text().await.unwrap_or_default();
            return Err(format!("Failed to start the history repository: {txt}"));
        }
        (status, head, err) = gh_get_json::<GhRefResponse>(&client, &ref_url).await?;
    }
    let head_sha = head
        .ok_or_else(|| format!("Failed to read branch \"{branch}\" ({status}): {err}"))?
        .object
        .sha;

    let commit_url = format!("{repo_api}/git/commits/{head_sha}");
    let (c_status, commit, c_err) = gh_get_json::<GhCommitResponse>(&client, &commit_url).await?;
    let base_tree = commit
        .ok_or_else(|| format!("Failed to read commit ({c_status}): {c_err}"))?
        .tree
        .sha;
    let tree_url = format!("{repo_api}/git/trees/{base_tree}?recursive=1");
    let (t_status, tree, t_err) = gh_get_json::<GhTreeResponse>(&client, &tree_url).await?;
    let tree = tree.ok_or_else(|| format!("Failed to read tree ({t_status}): {t_err}"))?;
    if tree.truncated {
        return Err("The history repository has too many files to compare.".to_string());
    }
    let remote: HashMap<String, String> = tree
        .tree
        .into_iter()
        .filter(|e| e.entry_type == "blob" && !should_skip_rel_path(&e.path) && !e.path.starts_with(".github/"))
        .map(|e| (e.path, e.sha))
        .collect();

    let mut uploads: Vec<String> = local
        .iter()
        .filter(|(rel, sha)| !too_big.contains(rel) && remote.get(*rel) != Some(*sha))
        .map(|(rel, _)| rel.clone())
        .collect();
    uploads.sort();
    let mut deletions: Vec<String> = remote.keys().filter(|rel| !local.contains_key(*rel)).cloned().collect();
    deletions.sort();
    if uploads.is_empty() && deletions.is_empty() {
        return Ok(HistoryResult { sha: Some(head_sha), added_or_changed: 0, deleted: 0, warnings });
    }

    let sem = Arc::new(Semaphore::new(12));
    let mut set = JoinSet::new();
    let blob_url = format!("{repo_api}/git/blobs");
    for rel in &uploads {
        let (client, blob_url, rel, sem) = (client.clone(), blob_url.clone(), rel.clone(), Arc::clone(&sem));
        let full = vault_dir.join(&rel);
        set.spawn(async move {
            let _permit = sem.acquire_owned().await.map_err(|e| format!("Upload semaphore error: {e}"))?;
            let bytes = fs::read(&full).map_err(|e| format!("Failed to read {rel}: {e}"))?;
            let created: GhShaObj = gh_post_json(
                &client,
                &blob_url,
                &GhCreateBlobReq {
                    content: base64::engine::general_purpose::STANDARD.encode(&bytes),
                    encoding: "base64",
                },
            )
            .await?;
            Ok::<(String, String), String>((rel, created.sha))
        });
    }
    let mut entries = Vec::with_capacity(uploads.len() + deletions.len());
    while let Some(res) = set.join_next().await {
        let (rel, sha) = res.map_err(|e| format!("Upload task failed: {e}"))??;
        entries.push(GhCreateTreeEntry { path: rel, mode: "100644", entry_type: "blob", sha: Some(sha) });
    }
    for rel in &deletions {
        entries.push(GhCreateTreeEntry { path: rel.clone(), mode: "100644", entry_type: "blob", sha: None });
    }
    let new_tree: GhShaObj = gh_post_json(
        &client,
        &format!("{repo_api}/git/trees"),
        &GhCreateTreeReq { base_tree, tree: entries },
    )
    .await?;
    let new_commit: GhShaObj = gh_post_json(
        &client,
        &format!("{repo_api}/git/commits"),
        &GhCreateCommitReq { message: message.to_string(), tree: new_tree.sha, parents: vec![head_sha] },
    )
    .await?;
    let payload = serde_json::to_vec(&GhUpdateRefReq { sha: new_commit.sha.clone(), force: false })
        .map_err(|e| e.to_string())?;
    let resp = client
        .patch(format!("{repo_api}/git/refs/heads/{branch}"))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|e| format!("GitHub ref update failed: {e}"))?;
    if !resp.status().is_success() {
        let txt = resp.text().await.unwrap_or_default();
        return Err(format!("Failed to update the history branch: {txt}"));
    }
    Ok(HistoryResult {
        sha: Some(new_commit.sha),
        added_or_changed: uploads.len(),
        deleted: deletions.len(),
        warnings,
    })
}

/// Desktop: a vault folder that is also a clone of the history repository follows the commit, so
/// `git log` there shows it. Only the branch and index move; the notes are not touched.
#[cfg(desktop)]
pub fn follow_history_in_local_clone(vault_dir: &Path, branch: &str, token: Option<&str>) {
    if !vault_dir.join(".git").exists() {
        return;
    }
    let fetched = run_git(Some(vault_dir), &["fetch", "--quiet", "origin", branch], token);
    if fetched.map(|o| o.status.success()).unwrap_or(false) {
        let target = format!("origin/{branch}");
        let _ = run_git(Some(vault_dir), &["reset", "--quiet", "--mixed", &target], None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "windows")]
    #[test]
    fn git_cli_captures_success_and_error_output() {
        let output = run_git(None, &["--version"], None).unwrap();
        assert!(output.status.success());
        assert!(git_stdout(&output).starts_with("git version "));
        let invalid = run_git(None, &["--nib-test-invalid-option"], None).unwrap();
        assert!(!invalid.status.success());
        assert!(!git_stderr(&invalid).is_empty());
    }

    #[test]
    fn history_commits_the_folder_as_it_is_and_leaves_github_folder_alone() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        let dir = std::env::temp_dir().join(format!("nib-history-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.md"), "new text\n").unwrap();
        fs::write(dir.join("b.md"), "added\n").unwrap();
        let unchanged_sha = git_blob_sha1(b"added\n");

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let api = format!("http://{}/repos/me/notes", listener.local_addr().unwrap());
        let seen: Arc<Mutex<Vec<(String, String, String)>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_bg = Arc::clone(&seen);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 {
                    continue;
                }
                let mut len = 0usize;
                loop {
                    let mut h = String::new();
                    reader.read_line(&mut h).unwrap();
                    if h.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = h.to_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0u8; len];
                let _ = reader.read_exact(&mut body);
                let mut parts = line.split_whitespace();
                let (method, target) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
                seen_bg.lock().unwrap().push((method.clone(), target.clone(), String::from_utf8_lossy(&body).to_string()));
                let reply = if target.ends_with("/git/ref/heads/main") {
                    r#"{"object":{"sha":"c1"}}"#.to_string()
                } else if target.ends_with("/git/commits/c1") {
                    r#"{"tree":{"sha":"t1"}}"#.to_string()
                } else if target.contains("/git/trees/t1") {
                    format!(
                        r#"{{"tree":[{{"path":"a.md","type":"blob","sha":"old"}},{{"path":"b.md","type":"blob","sha":"{unchanged_sha}"}},{{"path":"gone.md","type":"blob","sha":"g"}},{{"path":".github/workflows/x.yml","type":"blob","sha":"w"}}],"truncated":false}}"#
                    )
                } else if target.ends_with("/git/blobs") {
                    r#"{"sha":"newblob"}"#.to_string()
                } else if target.ends_with("/git/trees") {
                    r#"{"sha":"t2"}"#.to_string()
                } else if target.ends_with("/git/commits") {
                    r#"{"sha":"c2"}"#.to_string()
                } else if method == "PATCH" {
                    r#"{"object":{"sha":"c2"}}"#.to_string()
                } else {
                    "{}".to_string()
                };
                let _ = write!(&stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
            }
        });

        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt.block_on(push_history_snapshot(&api, &dir, "main", "tok", "history: test")).unwrap();
        assert_eq!(res.sha.as_deref(), Some("c2"));
        assert_eq!(res.added_or_changed, 1);
        assert_eq!(res.deleted, 1);
        let seen = seen.lock().unwrap();
        let tree = seen.iter().find(|(m, t, _)| m == "POST" && t.ends_with("/git/trees")).unwrap();
        assert!(tree.2.contains("\"a.md\"") && tree.2.contains("\"gone.md\""));
        assert!(!tree.2.contains("b.md") && !tree.2.contains(".github"));
        assert!(seen.iter().any(|(m, t, b)| m == "PATCH" && t.ends_with("/git/refs/heads/main") && b.contains("c2")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_github_url_formats() {
        assert_eq!(
            parse_github_repo("https://github.com/nyaran2910/notes").unwrap(),
            ("nyaran2910".into(), "notes".into())
        );
        assert_eq!(
            parse_github_repo("https://github.com/nyaran2910/notes.git/").unwrap(),
            ("nyaran2910".into(), "notes".into())
        );
        assert_eq!(
            parse_github_repo("git@github.com:nyaran2910/notes.git").unwrap(),
            ("nyaran2910".into(), "notes".into())
        );
        assert_eq!(
            parse_github_repo("nyaran2910/notes").unwrap(),
            ("nyaran2910".into(), "notes".into())
        );
        assert!(parse_github_repo("").is_err());
        assert!(parse_github_repo("https://gitlab.com/a/b").is_err());
    }

    #[test]
    fn computes_exact_git_blob_sha1() {
        // Known git hash-object vector: printf "hello\n" | git hash-object --stdin
        assert_eq!(
            git_blob_sha1(b"hello\n"),
            "ce013625030ba8dba906f756967f9e9ca394464a"
        );
    }

    #[test]
    fn expands_commit_message_placeholders() {
        let msg = format_commit_message("backup ({{device}}) @ {{date}}", "iOS");
        assert!(msg.starts_with("backup (iOS) @ 20"));
    }

    #[test]
    fn formats_conflict_paths_cleanly() {
        assert_eq!(
            make_conflict_path("daily/note.md", "iOS", "20261122-1645"),
            "daily/note (conflict-iOS-20261122-1645).md"
        );
        assert_eq!(
            make_conflict_path("README", "macOS", "20261122-1645"),
            "README (conflict-macOS-20261122-1645)"
        );
    }

    #[test]
    fn three_way_sync_plan_handles_pull_push_delete_and_conflict() {
        let mut base = HashMap::new();
        base.insert("unchanged.md".into(), "aaa".into());
        base.insert("remote_edit.md".into(), "bbb".into());
        base.insert("local_edit.md".into(), "ccc".into());
        base.insert("conflict.md".into(), "ddd".into());
        base.insert("remote_del.md".into(), "eee".into());
        base.insert("local_del.md".into(), "fff".into());

        let mut local = HashMap::new();
        local.insert("unchanged.md".into(), "aaa".into());
        local.insert("remote_edit.md".into(), "bbb".into());
        local.insert("local_edit.md".into(), "ccc_new".into());
        local.insert("conflict.md".into(), "ddd_local".into());
        local.insert("remote_del.md".into(), "eee".into());
        local.insert("local_new.md".into(), "111".into());

        let mut remote = HashMap::new();
        remote.insert("unchanged.md".into(), "aaa".into());
        remote.insert("remote_edit.md".into(), "bbb_new".into());
        remote.insert("local_edit.md".into(), "ccc".into());
        remote.insert("conflict.md".into(), "ddd_remote".into());
        remote.insert("local_del.md".into(), "fff".into());
        remote.insert("remote_new.md".into(), "222".into());

        let plan = compute_sync_plan(&base, &local, &remote);
        assert_eq!(plan.pull_from_remote, vec!["remote_edit.md", "remote_new.md"]);
        assert_eq!(plan.push_to_remote, vec!["local_edit.md", "local_new.md"]);
        assert_eq!(plan.delete_local, vec!["remote_del.md"]);
        assert_eq!(plan.delete_remote, vec!["local_del.md"]);
        assert_eq!(plan.conflicts, vec!["conflict.md"]);
    }
}

#[cfg(test)]
#[path = "git_sync_api_tests.rs"]
mod api_tests;
