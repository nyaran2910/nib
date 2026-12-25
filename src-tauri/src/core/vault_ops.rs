//! Everything done to vaults, shared by the app and the `nib` command line.
//!
//! A vault is a folder with sync settings. Sync, change checks and history run only for a vault
//! (a window opened on one of its subfolders is just a folder). State is read from disk before
//! each change, because the app and the command line may both write it.

use crate::core::config::{
    default_vault_name, expand_tilde, load_local_state, load_storage_credentials, new_vault_id,
    normalize_dir, save_local_state, save_storage_credentials, LocalState, StorageCredentials,
    VaultSyncState,
};
use crate::core::git_sync::{
    default_icloud_vault_dir, default_local_vault_dir, device_label, format_commit_message,
    parse_github_repo, push_history_snapshot, HistoryResult, SyncResult,
};
use crate::core::r2_sync::{
    clear_base_cache, github_repo_has_files, init_r2_from_github, normalize_r2_prefix,
    r2_vault_has_files, remote_changed, sync_r2_vault, R2SyncOptions,
};
use crate::providers::storage::R2StorageProvider;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Asked for when a history repository already has notes and the user has not agreed yet to make
/// them the vault's starting point.
pub const REPO_HAS_FILES: &str = "HISTORY_REPO_HAS_FILES";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/// The device state as it is on disk now.
pub fn load_state() -> LocalState {
    load_local_state()
}

/// Reads the state from disk, changes it and writes it back.
pub fn mutate_state<T>(change: impl FnOnce(&mut LocalState) -> T) -> Result<(T, LocalState), String> {
    let _guard = StateFileLock::acquire();
    let mut state = load_local_state();
    let out = change(&mut state);
    save_local_state(&state)?;
    Ok((out, state))
}

/// Finds a vault by ID, name (case-insensitive) or folder.
#[cfg_attr(mobile, allow(dead_code))]
pub fn find_vault(state: &LocalState, key: &str) -> Option<VaultSyncState> {
    let key = key.trim();
    if key.is_empty() {
        return None;
    }
    if let Some(v) = state.vault_by_id(key) {
        return Some(v.clone());
    }
    if let Some(v) = state.vaults.iter().find(|v| v.name.eq_ignore_ascii_case(key)) {
        return Some(v.clone());
    }
    state.vault_for_dir(&expand_tilde(key)).cloned()
}

/// The vault whose root is exactly `dir`.
#[cfg_attr(mobile, allow(dead_code))]
pub fn vault_for_root(dir: &str) -> Option<VaultSyncState> {
    if dir.trim().is_empty() {
        return None;
    }
    load_local_state().vault_for_dir(&expand_tilde(dir)).cloned()
}

fn update_vault(id: &str, change: impl FnOnce(&mut VaultSyncState)) -> Result<VaultSyncState, String> {
    let (found, _) = mutate_state(|s| {
        let v = s.vault_by_id_mut(id)?;
        change(v);
        Some(v.clone())
    })?;
    found.ok_or_else(|| "This vault no longer exists.".to_string())
}

/// Short-lived lock around read-modify-write of `state.json` between processes.
struct StateFileLock(Option<PathBuf>);

impl StateFileLock {
    fn acquire() -> Self {
        Self(acquire_lock_file("state", Duration::from_secs(5), Duration::from_secs(10)))
    }
}

impl Drop for StateFileLock {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

/// One sync of a vault at a time, across the app's windows and the command line.
pub struct VaultLock(Option<PathBuf>);

impl VaultLock {
    pub fn acquire(vault_id: &str) -> Self {
        Self(acquire_lock_file(&format!("vault-{vault_id}"), Duration::from_secs(90), Duration::from_secs(180)))
    }
}

impl Drop for VaultLock {
    fn drop(&mut self) {
        if let Some(p) = self.0.take() {
            let _ = fs::remove_file(p);
        }
    }
}

/// Creates `<state>/locks/<name>.lock`, waiting up to `wait` for another holder. A lock older
/// than `stale` was left by a process that died and is taken over.
fn acquire_lock_file(name: &str, wait: Duration, stale: Duration) -> Option<PathBuf> {
    let dir = crate::core::config::local_state_dir().join("locks");
    fs::create_dir_all(&dir).ok()?;
    let path = dir.join(format!("{name}.lock"));
    let started = std::time::Instant::now();
    loop {
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Some(path),
            Err(_) => {
                let old = fs::metadata(&path)
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age > stale);
                if old {
                    let _ = fs::remove_file(&path);
                    continue;
                }
                if started.elapsed() > wait {
                    return None;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

pub fn vault_credentials(vault_id: &str) -> StorageCredentials {
    load_storage_credentials().for_vault(vault_id)
}

/// Stores keys for one vault. R2 keys also become the shared ones when there are none yet, so
/// pictures can use them.
pub fn save_vault_credentials(
    vault_id: &str,
    r2_access_key_id: Option<&str>,
    r2_secret_access_key: Option<&str>,
    github_token: Option<&str>,
) -> Result<(), String> {
    let clean = |v: Option<&str>| v.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let (ak, sk, tok) = (clean(r2_access_key_id), clean(r2_secret_access_key), clean(github_token));
    if ak.is_none() && sk.is_none() && tok.is_none() {
        return Ok(());
    }
    let mut creds = load_storage_credentials();
    let entry = creds.vaults.entry(vault_id.to_string()).or_default();
    if ak.is_some() {
        entry.r2_access_key_id = ak.clone();
    }
    if sk.is_some() {
        entry.r2_secret_access_key = sk.clone();
    }
    if tok.is_some() {
        entry.github_token = tok.clone();
    }
    let blank = |v: &Option<String>| v.as_deref().map(str::trim).unwrap_or("").is_empty();
    if blank(&creds.r2_access_key_id) && blank(&creds.r2_secret_access_key) && ak.is_some() && sk.is_some() {
        creds.r2_access_key_id = ak;
        creds.r2_secret_access_key = sk;
    }
    if blank(&creds.github_token) && tok.is_some() {
        creds.github_token = tok;
    }
    save_storage_credentials(&creds)
}

pub fn clear_vault_github_token(vault_id: &str) -> Result<(), String> {
    let mut creds = load_storage_credentials();
    if let Some(entry) = creds.vaults.get_mut(vault_id) {
        entry.github_token = None;
    }
    creds.github_token = None;
    save_storage_credentials(&creds)
}

pub fn r2_provider(vault: &VaultSyncState) -> Result<R2StorageProvider, String> {
    R2StorageProvider::from_vault_params(
        vault.r2_account_id.as_deref(),
        vault.r2_endpoint.as_deref(),
        vault.r2_bucket.as_deref(),
        None,
        &vault_credentials(&vault.id),
    )
    .map_err(|e| e.to_string())
}

fn history_repo_api(vault: &VaultSyncState) -> Result<(String, String), String> {
    let raw = vault
        .r2_github_repo
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "No history repository is set for this vault.".to_string())?;
    let (owner, repo) = parse_github_repo(raw)?;
    let branch = if vault.r2_github_branch.trim().is_empty() { "main".to_string() } else { vault.r2_github_branch.clone() };
    Ok((format!("https://api.github.com/repos/{owner}/{repo}"), branch))
}

fn github_token_for(vault: &VaultSyncState) -> Option<String> {
    vault_credentials(&vault.id).github_token
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/// Syncs a vault with its remote and records the result. Local and iCloud vaults have nothing to
/// sync.
pub async fn sync_vault(vault_id: &str, message: Option<&str>) -> Result<SyncResult, String> {
    let _lock = VaultLock::acquire(vault_id);
    let vault = load_state()
        .vault_by_id(vault_id)
        .cloned()
        .ok_or_else(|| "This vault no longer exists.".to_string())?;
    let dir = vault.dir().ok_or_else(|| "Vault folder is not configured.".to_string())?;
    match vault.mode.as_str() {
        "r2" => {
            let r2 = r2_provider(&vault)?;
            let opts = R2SyncOptions {
                vault_id: vault.id.clone(),
                merge: vault.conflict_mode != "copy",
                head_etag: vault.r2_head_etag.clone(),
            };
            let res = sync_r2_vault(&r2, &vault.r2_prefix, &dir, &vault.synced_blobs, &opts).await?;
            update_vault(&vault.id, |v| {
                if let Some(blobs) = res.updated_blobs.clone() {
                    v.synced_blobs = blobs;
                }
                v.r2_head_etag = res.ref_etag.clone();
                v.last_synced_at = Some(res.synced_at.clone());
            })?;
            Ok(res)
        }
        "github" => {
            let token = github_token_for(&vault);
            let msg = message
                .map(str::to_string)
                .filter(|m| !m.trim().is_empty())
                .unwrap_or_else(|| format_commit_message(&vault.commit_message_template, device_label()));
            let branch = if vault.github_branch.trim().is_empty() { "main".to_string() } else { vault.github_branch.clone() };

            #[cfg(desktop)]
            let res = {
                let d = dir.clone();
                tokio::task::spawn_blocking(move || {
                    crate::core::git_sync::sync_desktop_git_vault(&d, &branch, token.as_deref(), &msg)
                })
                .await
                .map_err(|e| format!("Git sync task failed: {e}"))??
            };

            #[cfg(mobile)]
            let res = {
                let raw = vault.github_repo.as_deref().ok_or_else(|| "GitHub repository URL is not configured.".to_string())?;
                let (owner, repo) = parse_github_repo(raw)?;
                crate::core::git_sync::sync_with_api(
                    &format!("https://api.github.com/repos/{owner}/{repo}"),
                    &dir,
                    &branch,
                    token.as_deref(),
                    &msg,
                    &vault.synced_blobs,
                    vault.last_sync_sha.as_deref(),
                    vault.last_ref_etag.as_deref(),
                )
                .await?
            };

            update_vault(&vault.id, |v| {
                if let Some(blobs) = res.updated_blobs.clone() {
                    v.synced_blobs = blobs;
                }
                v.last_sync_sha = res.head_sha.clone();
                v.last_ref_etag = res.ref_etag.clone();
                v.last_synced_at = Some(res.synced_at.clone());
            })?;
            Ok(res)
        }
        other => Err(format!("A {other} vault has nothing to sync.")),
    }
}

/// Whether another device changed an R2 vault since the last sync. One conditional request.
pub async fn remote_has_changes(vault_id: &str) -> Result<bool, String> {
    let vault = load_state()
        .vault_by_id(vault_id)
        .cloned()
        .ok_or_else(|| "This vault no longer exists.".to_string())?;
    if vault.mode != "r2" {
        return Ok(false);
    }
    let r2 = r2_provider(&vault)?;
    Ok(remote_changed(&r2, &vault.r2_prefix, vault.r2_head_etag.as_deref()).await?.is_some())
}

// ---------------------------------------------------------------------------
// History (R2 vaults kept in GitHub)
// ---------------------------------------------------------------------------

/// Whether the periodic history is due now.
pub fn history_due(vault: &VaultSyncState, now: DateTime<Utc>) -> bool {
    if vault.mode != "r2" || vault.history_mode != "periodic" || vault.r2_github_repo.is_none() {
        return false;
    }
    let every = chrono::Duration::hours(i64::from(vault.history_every_hours.max(1)));
    match vault.history_last_at.as_deref().and_then(|t| DateTime::parse_from_rfc3339(t).ok()) {
        Some(last) => now.signed_duration_since(last.with_timezone(&Utc)) >= every,
        None => true,
    }
}

/// Saves the vault's current state as a commit in its history repository. With `only_if_due`,
/// nothing happens unless the periodic history is due. The vault is synced first, so the commit
/// is what R2 has.
pub async fn save_history(vault_id: &str, only_if_due: bool, message: Option<&str>) -> Result<Option<HistoryResult>, String> {
    let vault = load_state()
        .vault_by_id(vault_id)
        .cloned()
        .ok_or_else(|| "This vault no longer exists.".to_string())?;
    if vault.mode != "r2" {
        return Err("History in GitHub is for Cloudflare R2 vaults.".to_string());
    }
    if only_if_due && !history_due(&vault, Utc::now()) {
        return Ok(None);
    }
    let (api, branch) = history_repo_api(&vault)?;
    let token = github_token_for(&vault).ok_or_else(|| "A GitHub token is needed to save history.".to_string())?;
    sync_vault(vault_id, None).await?;
    let _lock = VaultLock::acquire(vault_id);
    let dir = vault.dir().ok_or_else(|| "Vault folder is not configured.".to_string())?;
    let msg = message
        .map(str::to_string)
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| format_commit_message(&vault.history_commit_template, device_label()));
    let res = push_history_snapshot(&api, &dir, &branch, &token, &msg).await?;
    #[cfg(desktop)]
    if res.added_or_changed + res.deleted > 0 {
        let (d, b, t) = (dir.clone(), branch.clone(), token.clone());
        let _ = tokio::task::spawn_blocking(move || {
            crate::core::git_sync::follow_history_in_local_clone(&d, &b, Some(&t))
        })
        .await;
    }
    update_vault(vault_id, |v| {
        v.history_last_at = Some(Utc::now().to_rfc3339());
        if res.sha.is_some() {
            v.history_last_sha = res.sha.clone();
        }
    })?;
    Ok(Some(res))
}

// ---------------------------------------------------------------------------
// Adding, changing and removing vaults
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SetupParams {
    /// Set to change an existing vault, empty to add one
    pub vault_id: Option<String>,
    pub name: Option<String>,
    pub mode: String,
    pub vault_path: Option<String>,
    pub github_repo: Option<String>,
    pub github_branch: Option<String>,
    pub github_token: Option<String>,
    pub r2_account_id: Option<String>,
    pub r2_bucket: Option<String>,
    pub r2_endpoint: Option<String>,
    pub r2_prefix: Option<String>,
    pub r2_access_key_id: Option<String>,
    pub r2_secret_access_key: Option<String>,
    /// R2: "off" | "periodic" | "manual"
    pub history_mode: Option<String>,
    pub history_repo: Option<String>,
    pub history_branch: Option<String>,
    pub history_every_hours: Option<u32>,
    /// R2 with a history repository that has files: the user agreed to start from them
    pub start_from_history: bool,
    pub sync_interval_min: Option<u32>,
    pub sync_on_startup: Option<bool>,
    pub commit_message_template: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupOutcome {
    pub vault: VaultSyncState,
    pub sync_result: Option<SyncResult>,
    /// R2 + history: how many files the repository gave as the starting point
    pub seeded_from_history: Option<usize>,
}

fn clean(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn normalize_mode(raw: &str) -> Result<String, String> {
    Ok(match raw.trim().to_lowercase().as_str() {
        "github" | "git" => "github",
        "r2" | "cloudflare-r2" | "cloudflare_r2" => "r2",
        "icloud" => "icloud",
        "local" | "" => "local",
        other => return Err(format!("Unsupported vault mode: {other}")),
    }
    .to_string())
}

fn default_r2_folder(bucket: &str) -> PathBuf {
    let safe: String = bucket.chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    default_local_vault_dir().join(safe)
}

fn r2_connection_endpoint(account: Option<&str>, endpoint: Option<&str>) -> Option<String> {
    endpoint.map(str::trim).filter(|s| !s.is_empty()).map(|s| s.trim_end_matches('/').to_string())
        .or_else(|| account.map(str::trim).filter(|s| !s.is_empty())
            .map(|s| format!("https://{s}.r2.cloudflarestorage.com")))
}

/// A first sync can fail after the vault has been registered. A retry of exactly the same
/// remote and local folder resumes that unfinished setup instead of creating a second vault.
/// Never reuse a completed vault or a different connection just because its path matches.
fn unfinished_setup(state: &LocalState, p: &SetupParams, mode: &str) -> Option<VaultSyncState> {
    let path = clean(&p.vault_path).map(|s| expand_tilde(&s));
    let (dir, matches_remote): (PathBuf, Box<dyn Fn(&VaultSyncState) -> bool>) = match mode {
        "r2" => {
            let bucket = clean(&p.r2_bucket)?;
            let endpoint = r2_connection_endpoint(p.r2_account_id.as_deref(), p.r2_endpoint.as_deref())?;
            let prefix = p.r2_prefix.as_deref().map(normalize_r2_prefix).filter(|s| !s.is_empty())
                .unwrap_or_else(|| "vault".to_string());
            let dir = path.unwrap_or_else(|| default_r2_folder(&bucket));
            (dir, Box::new(move |v| {
                v.r2_bucket.as_deref() == Some(bucket.as_str())
                    && normalize_r2_prefix(&v.r2_prefix) == prefix
                    && r2_connection_endpoint(v.r2_account_id.as_deref(), v.r2_endpoint.as_deref()).as_deref()
                        == Some(endpoint.as_str())
            }))
        }
        "github" => {
            let (owner, repo) = parse_github_repo(&clean(&p.github_repo)?).ok()?;
            let full_repo = format!("{owner}/{repo}");
            let branch = clean(&p.github_branch).unwrap_or_else(|| "main".to_string());
            let dir = path.unwrap_or_else(|| default_local_vault_dir().join(repo));
            (dir, Box::new(move |v| {
                v.github_repo.as_deref().is_some_and(|s| s.eq_ignore_ascii_case(&full_repo))
                    && v.github_branch == branch
            }))
        }
        _ => return None,
    };
    let dir = normalize_dir(&dir);
    state.vaults.iter().find(|v| {
        v.mode == mode && v.last_synced_at.is_none()
            && v.dir().is_some_and(|d| normalize_dir(&d) == dir)
            && matches_remote(v)
    }).cloned()
}

/// Adds a vault or changes one, and syncs it once.
pub async fn setup_vault(p: SetupParams) -> Result<SetupOutcome, String> {
    let mode = normalize_mode(&p.mode)?;
    let state = load_state();
    let prev = match clean(&p.vault_id) {
        Some(id) => Some(state.vault_by_id(&id).cloned().ok_or("This vault no longer exists.")?),
        None => unfinished_setup(&state, &p, &mode),
    };
    let id = prev.as_ref().map(|v| v.id.clone()).unwrap_or_else(new_vault_id);
    let mut next = prev.clone().unwrap_or_default();
    next.id = id.clone();
    next.initialized = true;
    next.mode = mode.clone();

    save_vault_credentials(
        &id,
        p.r2_access_key_id.as_deref(),
        p.r2_secret_access_key.as_deref(),
        p.github_token.as_deref(),
    )?;

    if let Some(v) = p.sync_interval_min {
        next.sync_interval_min = v;
    }
    if let Some(v) = p.sync_on_startup {
        next.sync_on_startup = v;
    }
    if let Some(t) = clean(&p.commit_message_template) {
        next.commit_message_template = t;
    }
    if let Some(b) = clean(&p.github_branch) {
        next.github_branch = b;
    }

    let path_given = clean(&p.vault_path).map(|s| expand_tilde(&s));
    let dir: PathBuf = match mode.as_str() {
        "local" => path_given.or_else(|| prev.as_ref().and_then(|v| v.dir())).unwrap_or_else(default_local_vault_dir),
        "icloud" => path_given.or_else(default_icloud_vault_dir).ok_or_else(|| {
            "iCloud Drive is unavailable on this build (personal sideload profiles cannot enable the iCloud capability). Choose GitHub Sync, Cloudflare R2, or Local instead.".to_string()
        })?,
        "github" => {
            let raw = clean(&p.github_repo)
                .or_else(|| next.github_repo.clone())
                .ok_or_else(|| "GitHub repository URL is required.".to_string())?;
            let (owner, repo) = parse_github_repo(&raw)?;
            let repo_name = format!("{owner}/{repo}");
            if next.github_repo.as_deref() != Some(repo_name.as_str()) {
                next.synced_blobs.clear();
                next.last_sync_sha = None;
                next.last_ref_etag = None;
            }
            next.github_repo = Some(repo_name);
            path_given
                .or_else(|| prev.as_ref().and_then(|v| v.dir()))
                .unwrap_or_else(|| default_local_vault_dir().join(&repo))
        }
        "r2" => {
            if let Some(a) = clean(&p.r2_account_id) {
                next.r2_account_id = Some(a);
            }
            if p.r2_endpoint.is_some() {
                next.r2_endpoint = clean(&p.r2_endpoint);
            }
            let bucket = clean(&p.r2_bucket)
                .or_else(|| next.r2_bucket.clone())
                .ok_or_else(|| "Cloudflare R2 bucket is required.".to_string())?;
            let prefix = p
                .r2_prefix
                .as_deref()
                .map(normalize_r2_prefix)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    let old = normalize_r2_prefix(&next.r2_prefix);
                    if old.is_empty() { "vault".to_string() } else { old }
                });
            if next.r2_bucket.as_deref() != Some(bucket.as_str()) || normalize_r2_prefix(&next.r2_prefix) != prefix {
                next.synced_blobs.clear();
                next.r2_head_etag = None;
                next.r2_github_initialized = false;
            }
            let default_dir = default_r2_folder(&bucket);
            next.r2_bucket = Some(bucket);
            next.r2_prefix = prefix;
            path_given
                .or_else(|| prev.as_ref().and_then(|v| v.dir()))
                .unwrap_or(default_dir)
        }
        _ => unreachable!(),
    };

    // A folder is one vault at most
    let normalized = normalize_dir(&dir);
    if let Some(other) = state.vaults.iter().find(|v| v.id != id && v.dir().map(|d| normalize_dir(&d)) == Some(normalized.clone())) {
        return Err(format!("“{}” already uses this folder.", other.name));
    }
    if prev.as_ref().and_then(|v| v.dir()).map(|d| normalize_dir(&d)) != Some(normalized.clone()) {
        next.synced_blobs.clear();
        next.last_sync_sha = None;
        next.r2_head_etag = None;
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create the vault folder: {e}"))?;
    next.vault_path = Some(dir.to_string_lossy().to_string());
    next.name = clean(&p.name)
        .or_else(|| prev.as_ref().map(|v| v.name.clone()).filter(|n| !n.trim().is_empty()))
        .unwrap_or_else(|| default_vault_name(&next.vault_path.clone().unwrap_or_default()));

    // History settings (R2)
    if mode == "r2" {
        if let Some(hours) = p.history_every_hours {
            next.history_every_hours = hours.max(1);
        }
        if let Some(h) = clean(&p.history_mode) {
            next.history_mode = match h.as_str() {
                "periodic" | "manual" => h,
                _ => "off".to_string(),
            };
        }
        if next.history_mode != "off" {
            let raw = clean(&p.history_repo)
                .or_else(|| next.r2_github_repo.clone())
                .ok_or_else(|| "GitHub repository for the history is required.".to_string())?;
            let (owner, repo) = parse_github_repo(&raw)?;
            let repo_name = format!("{owner}/{repo}");
            let branch = clean(&p.history_branch).unwrap_or_else(|| {
                if next.r2_github_branch.trim().is_empty() { "main".to_string() } else { next.r2_github_branch.clone() }
            });
            if next.r2_github_repo.as_deref() != Some(repo_name.as_str()) || next.r2_github_branch != branch {
                next.r2_github_initialized = false;
            }
            next.r2_github_repo = Some(repo_name);
            next.r2_github_branch = branch;
        }
    }

    // Check the connection and the history repository before anything is saved or replaced
    let mut needs_seed = false;
    if mode == "r2" {
        let r2 = r2_provider(&next)?;
        r2.test_connection().await.map_err(|e| e.to_string())?;
        if next.history_mode != "off" && !next.r2_github_initialized {
            let (api, branch) = history_repo_api(&next)?;
            let token = github_token_for(&next)
                .ok_or_else(|| "A GitHub token is needed for the history repository.".to_string())?;
            // Another device already keeps notes in this R2 vault: they are the truth, and the
            // repository only receives history from now on
            if r2_vault_has_files(&r2, &next.r2_prefix).await? {
                next.r2_github_initialized = true;
            } else if github_repo_has_files(&api, &branch, &token).await? {
                if !p.start_from_history {
                    return Err(REPO_HAS_FILES.to_string());
                }
                needs_seed = true;
            } else {
                next.r2_github_initialized = true;
            }
        }
    }

    let is_new = prev.is_none();
    mutate_state(|s| {
        if let Some(slot) = s.vault_by_id_mut(&id) {
            *slot = next.clone();
        } else {
            s.vaults.push(next.clone());
        }
        s.current_vault = Some(id.clone());
    })?;
    if is_new {
        clear_base_cache(&id);
    }

    let mut seeded = None;
    if needs_seed {
        let r2 = r2_provider(&next)?;
        let (api, branch) = history_repo_api(&next)?;
        let token = github_token_for(&next).unwrap_or_default();
        let _lock = VaultLock::acquire(&id);
        let res = init_r2_from_github(&api, &branch, &token, &r2, &next.r2_prefix, &dir).await?;
        seeded = Some(res.seeded_r2_objects);
        clear_base_cache(&id);
        next = update_vault(&id, |v| {
            v.synced_blobs = res.updated_blobs.clone();
            v.r2_github_initialized = true;
            v.history_last_at = Some(Utc::now().to_rfc3339());
            v.r2_head_etag = None;
        })?;
    }

    #[cfg(desktop)]
    let sync_result = if mode == "github" {
        let raw = next.github_repo.clone().unwrap_or_default();
        let (owner, repo) = parse_github_repo(&raw)?;
        let token = github_token_for(&next);
        let branch = next.github_branch.clone();
        let msg = format_commit_message(&next.commit_message_template, device_label());
        let d = dir.clone();
        let res = tokio::task::spawn_blocking(move || {
            crate::core::git_sync::setup_desktop_github_vault(&owner, &repo, &d, &branch, token.as_deref(), &msg)
        })
        .await
        .map_err(|e| format!("Git setup task failed: {e}"))??;
        update_vault(&id, |v| {
            if let Some(blobs) = res.updated_blobs.clone() {
                v.synced_blobs = blobs;
            }
            v.last_sync_sha = res.head_sha.clone();
            v.last_ref_etag = res.ref_etag.clone();
            v.last_synced_at = Some(res.synced_at.clone());
        })?;
        Some(res)
    } else if next.is_remote() {
        Some(sync_vault(&id, None).await?)
    } else {
        None
    };
    #[cfg(mobile)]
    let sync_result = if next.is_remote() { Some(sync_vault(&id, None).await?) } else { None };

    if mode == "r2" && next.history_mode != "off" && seeded.is_none() && next.history_last_sha.is_none() {
        // The first history commit records where the vault started
        let _ = save_history(&id, false, None).await;
    }
    let vault = load_state().vault_by_id(&id).cloned().unwrap_or(next);
    Ok(SetupOutcome { vault, sync_result, seeded_from_history: seeded })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsPatch {
    pub name: Option<String>,
    pub sync_interval_min: Option<u32>,
    pub sync_on_startup: Option<bool>,
    pub commit_message_template: Option<String>,
    pub github_branch: Option<String>,
    pub github_token: Option<String>,
    pub r2_poll_sec: Option<u32>,
    pub r2_push_delay_sec: Option<u32>,
    pub conflict_mode: Option<String>,
    pub history_mode: Option<String>,
    pub history_check_min: Option<u32>,
    pub history_every_hours: Option<u32>,
    pub history_commit_template: Option<String>,
}

/// Changes settings that need no new connection.
pub fn update_settings(vault_id: &str, p: SettingsPatch) -> Result<VaultSyncState, String> {
    if let Some(tok) = clean(&p.github_token) {
        save_vault_credentials(vault_id, None, None, Some(&tok))?;
    }
    let mut problem = None;
    let v = update_vault(vault_id, |v| {
        if let Some(n) = clean(&p.name) {
            v.name = n;
        }
        if let Some(x) = p.sync_interval_min {
            v.sync_interval_min = x;
        }
        if let Some(x) = p.sync_on_startup {
            v.sync_on_startup = x;
        }
        if let Some(t) = p.commit_message_template.as_deref() {
            v.commit_message_template = if t.trim().is_empty() { "sync: {{date}} ({{device}})".to_string() } else { t.trim().to_string() };
        }
        if let Some(b) = clean(&p.github_branch) {
            v.github_branch = b;
        }
        if let Some(x) = p.r2_poll_sec {
            v.r2_poll_sec = x;
        }
        if let Some(x) = p.r2_push_delay_sec {
            v.r2_push_delay_sec = x.clamp(1, 600);
        }
        if let Some(c) = clean(&p.conflict_mode) {
            v.conflict_mode = if c == "copy" { "copy".into() } else { "merge".into() };
        }
        if let Some(h) = clean(&p.history_mode) {
            let h = if h == "periodic" || h == "manual" { h } else { "off".to_string() };
            if h != "off" && v.r2_github_repo.is_none() {
                problem = Some("Set a GitHub repository for the history first.".to_string());
            } else {
                v.history_mode = h;
            }
        }
        if let Some(x) = p.history_check_min {
            v.history_check_min = x.max(1);
        }
        if let Some(x) = p.history_every_hours {
            v.history_every_hours = x.max(1);
        }
        if let Some(t) = p.history_commit_template.as_deref() {
            v.history_commit_template = if t.trim().is_empty() { "history: {{date}} ({{device}})".to_string() } else { t.trim().to_string() };
        }
    })?;
    match problem {
        Some(msg) => Err(msg),
        None => Ok(v),
    }
}

/// Takes a vault off the list. Its folder, R2 and GitHub keep every note.
pub fn remove_vault(vault_id: &str) -> Result<(), String> {
    let (found, _) = mutate_state(|s| {
        let before = s.vaults.len();
        s.vaults.retain(|v| v.id != vault_id);
        if s.current_vault.as_deref() == Some(vault_id) {
            s.current_vault = s.vaults.first().map(|v| v.id.clone());
        }
        before != s.vaults.len()
    })?;
    if !found {
        return Err("This vault no longer exists.".to_string());
    }
    clear_base_cache(vault_id);
    let mut creds = load_storage_credentials();
    if creds.vaults.remove(vault_id).is_some() {
        save_storage_credentials(&creds)?;
    }
    Ok(())
}

/// A text that sets up the same vault on another device: its connection, history settings and
/// keys. It holds secrets, so it travels only by the user's own clipboard.
pub fn setup_code(vault_id: &str) -> Result<String, String> {
    let v = load_state().vault_by_id(vault_id).cloned().ok_or_else(|| "This vault no longer exists.".to_string())?;
    let creds = vault_credentials(vault_id);
    crate::core::vault_setup_code::VaultSetupCode {
        v: 1,
        mode: v.mode,
        name: Some(v.name),
        github_repo: v.github_repo,
        github_branch: Some(v.github_branch),
        r2_account_id: v.r2_account_id,
        r2_endpoint: v.r2_endpoint,
        r2_bucket: v.r2_bucket,
        r2_prefix: Some(v.r2_prefix),
        history_mode: Some(v.history_mode),
        history_repo: v.r2_github_repo,
        history_branch: Some(v.r2_github_branch),
        history_every_hours: Some(v.history_every_hours),
        r2_access_key_id: creds.r2_access_key_id,
        r2_secret_access_key: creds.r2_secret_access_key,
        github_token: creds.github_token,
    }.encode()
}

/// Remembers the vault opened last.
pub fn set_current_vault(vault_id: &str) -> Result<(), String> {
    mutate_state(|s| {
        if s.vault_by_id(vault_id).is_some() {
            s.current_vault = Some(vault_id.to_string());
        }
    })?;
    Ok(())
}

/// Whether `path` lies inside `root` (or is it).
#[cfg_attr(mobile, allow(dead_code))]
pub fn is_within(path: &Path, root: &Path) -> bool {
    normalize_dir(path).starts_with(normalize_dir(root))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_only_an_unfinished_setup_for_the_same_remote_and_folder() {
        let dir = std::env::temp_dir().join(format!("nib-retry-{}", uuid::Uuid::new_v4().simple()));
        let path = dir.to_string_lossy().to_string();
        let mut state = LocalState::default();
        state.vaults.push(VaultSyncState {
            id: "unfinished".into(),
            mode: "r2".into(),
            vault_path: Some(path.clone()),
            r2_account_id: Some("account".into()),
            r2_bucket: Some("notes".into()),
            r2_prefix: "one".into(),
            ..Default::default()
        });
        let mut p = SetupParams {
            vault_path: Some(path),
            r2_account_id: Some("account".into()),
            r2_bucket: Some("notes".into()),
            r2_prefix: Some("one".into()),
            ..Default::default()
        };
        assert_eq!(unfinished_setup(&state, &p, "r2").unwrap().id, "unfinished");
        p.r2_prefix = Some("other".into());
        assert!(unfinished_setup(&state, &p, "r2").is_none());
        p.r2_prefix = Some("one".into());
        p.r2_account_id = Some("other-account".into());
        assert!(unfinished_setup(&state, &p, "r2").is_none());
        p.r2_account_id = Some("account".into());
        p.vault_path = Some(dir.join("other").to_string_lossy().into_owned());
        assert!(unfinished_setup(&state, &p, "r2").is_none());
        p.vault_path = Some(dir.to_string_lossy().into_owned());
        state.vaults[0].last_synced_at = Some("2026-01-01T00:00:00Z".into());
        assert!(unfinished_setup(&state, &p, "r2").is_none());
    }

    #[test]
    fn history_is_due_after_the_chosen_hours() {
        let mut v = VaultSyncState {
            mode: "r2".into(),
            history_mode: "periodic".into(),
            r2_github_repo: Some("me/notes".into()),
            history_every_hours: 24,
            ..Default::default()
        };
        let now = Utc::now();
        assert!(history_due(&v, now));
        v.history_last_at = Some((now - chrono::Duration::hours(23)).to_rfc3339());
        assert!(!history_due(&v, now));
        v.history_last_at = Some((now - chrono::Duration::hours(25)).to_rfc3339());
        assert!(history_due(&v, now));
        v.history_mode = "manual".into();
        assert!(!history_due(&v, now));
    }

    #[test]
    fn a_vault_is_found_by_id_name_or_exact_folder_only() {
        let tmp = std::env::temp_dir().join(format!("nib-vault-find-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(tmp.join("sub")).unwrap();
        let mut state = LocalState::default();
        state.vaults.push(VaultSyncState {
            id: "abc".into(),
            name: "Notes".into(),
            vault_path: Some(tmp.to_string_lossy().to_string()),
            ..Default::default()
        });
        assert_eq!(find_vault(&state, "abc").map(|v| v.id), Some("abc".into()));
        assert_eq!(find_vault(&state, "notes").map(|v| v.id), Some("abc".into()));
        assert_eq!(find_vault(&state, &format!("{}/", tmp.display())).map(|v| v.id), Some("abc".into()));
        // A subfolder of a vault is not the vault: it does not sync
        assert!(state.vault_for_dir(&tmp.join("sub")).is_none());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_old_single_vault_moves_into_the_list() {
        let raw = r#"{"vault":{"initialized":true,"mode":"github","vault_path":"/tmp/n","github_repo":"me/n"}}"#;
        let mut s: LocalState = serde_json::from_str(raw).unwrap();
        s.migrate();
        assert_eq!(s.vaults.len(), 1);
        assert_eq!(s.vaults[0].name, "n");
        assert_eq!(s.current_vault.as_deref(), Some(s.vaults[0].id.as_str()));
        let back = serde_json::to_string(&s).unwrap();
        assert!(!back.contains("\"vault\":"));
    }
}
