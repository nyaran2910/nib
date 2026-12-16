use crate::core::config::{
    credentials_status, expand_tilde, load_storage_credentials, save_local_state,
    save_storage_credentials, VaultSyncState,
};
use crate::core::git_sync::{
    default_icloud_vault_dir, default_local_vault_dir, device_label, format_commit_message,
    parse_github_repo, platform_kind, SyncResult,
};
#[cfg(desktop)]
use crate::core::git_sync::{setup_desktop_github_vault, sync_desktop_git_vault};
#[cfg(mobile)]
use crate::core::git_sync::sync_with_api;
use crate::core::r2_sync::{
    init_r2_from_github_and_install_workflow, normalize_r2_prefix, sync_r2_vault,
    trigger_r2_backup_workflow, update_r2_backup_workflow, GitHubBackupInitResult,
    R2BackupSchedule,
};
#[cfg(desktop)]
use crate::core::repo::local;
use crate::providers::storage::R2StorageProvider;
use crate::state::AppState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultInfo {
    pub state: VaultSyncState,
    pub platform: String,
    pub suggested_local_path: String,
    pub suggested_icloud_path: Option<String>,
    pub icloud_available: bool,
    pub has_github_token: bool,
    pub github_token_preview: Option<String>,
    pub has_r2_credentials: bool,
    pub r2_access_key_id_preview: Option<String>,
    pub has_r2_secret_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupVaultResult {
    pub info: VaultInfo,
    pub sync_result: Option<SyncResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitR2GithubBackupResult {
    pub info: VaultInfo,
    pub result: GitHubBackupInitResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateR2BackupResult {
    pub info: VaultInfo,
    pub secrets_uploaded: bool,
    pub secrets_warning: Option<String>,
}

fn build_vault_info(vault: VaultSyncState) -> VaultInfo {
    let creds = load_storage_credentials();
    let status = credentials_status(&creds);
    let icloud_dir = default_icloud_vault_dir();
    VaultInfo {
        state: vault,
        platform: platform_kind().to_string(),
        suggested_local_path: default_local_vault_dir().to_string_lossy().to_string(),
        suggested_icloud_path: icloud_dir.as_ref().map(|p| p.to_string_lossy().to_string()),
        icloud_available: icloud_dir.is_some(),
        has_github_token: status.has_github_token,
        github_token_preview: status.github_token_preview,
        has_r2_credentials: status.has_access_key_id && status.has_secret_access_key,
        r2_access_key_id_preview: status.access_key_id_preview,
        has_r2_secret_key: status.has_secret_access_key,
    }
}

fn r2_provider_from_vault(vault: &VaultSyncState) -> Result<R2StorageProvider, String> {
    let creds = load_storage_credentials();
    R2StorageProvider::from_vault_params(
        vault.r2_account_id.as_deref(),
        vault.r2_endpoint.as_deref(),
        vault.r2_bucket.as_deref(),
        None,
        &creds,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_vault_info(state: State<'_, AppState>) -> VaultInfo {
    let vault = state
        .local_state
        .read()
        .map(|s| s.vault.clone())
        .unwrap_or_default();
    build_vault_info(vault)
}

#[tauri::command]
pub fn clear_github_token(state: State<'_, AppState>) -> Result<VaultInfo, String> {
    let mut creds = load_storage_credentials();
    creds.github_token = None;
    save_storage_credentials(&creds)?;
    let vault = state
        .local_state
        .read()
        .map(|s| s.vault.clone())
        .unwrap_or_default();
    Ok(build_vault_info(vault))
}

#[tauri::command]
pub async fn setup_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    vault_path: Option<String>,
    github_repo: Option<String>,
    github_branch: Option<String>,
    github_token: Option<String>,
    r2_account_id: Option<String>,
    r2_bucket: Option<String>,
    r2_endpoint: Option<String>,
    r2_prefix: Option<String>,
    r2_access_key_id: Option<String>,
    r2_secret_access_key: Option<String>,
    sync_interval_min: Option<u32>,
    sync_on_startup: Option<bool>,
    commit_message_template: Option<String>,
) -> Result<SetupVaultResult, String> {
    let mode_norm = match mode.trim().to_lowercase().as_str() {
        "github" | "git" => "github".to_string(),
        "r2" | "cloudflare-r2" | "cloudflare_r2" => "r2".to_string(),
        "icloud" => "icloud".to_string(),
        "local" => "local".to_string(),
        other => return Err(format!("Unsupported vault mode: {other}")),
    };

    // Persist tokens & R2 keys strictly in device-local credentials.json (`0600`)
    if github_token.as_deref().map(str::trim).is_some_and(|s| !s.is_empty())
        || r2_access_key_id.as_deref().map(str::trim).is_some_and(|s| !s.is_empty())
        || r2_secret_access_key.as_deref().map(str::trim).is_some_and(|s| !s.is_empty())
    {
        let mut creds = load_storage_credentials();
        if let Some(tok) = github_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            creds.github_token = Some(tok.to_string());
        }
        if let Some(ak) = r2_access_key_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            creds.r2_access_key_id = Some(ak.to_string());
        }
        if let Some(sk) = r2_secret_access_key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            creds.r2_secret_access_key = Some(sk.to_string());
        }
        save_storage_credentials(&creds)?;
    }

    let prev_vault = state
        .local_state
        .read()
        .map(|s| s.vault.clone())
        .unwrap_or_default();
    let storage_cfg = state
        .config
        .read()
        .map(|c| c.storage.clone())
        .unwrap_or_default();

    let branch = github_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if prev_vault.github_branch.trim().is_empty() {
                "main"
            } else {
                &prev_vault.github_branch
            }
        })
        .to_string();

    let interval = sync_interval_min.unwrap_or(prev_vault.sync_interval_min);
    let on_startup = sync_on_startup.unwrap_or(prev_vault.sync_on_startup);
    let template = commit_message_template
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&prev_vault.commit_message_template)
        .to_string();

    let mut parsed_repo: Option<(String, String)> = None;
    let mut r2_setup: Option<(Option<String>, String, Option<String>, String)> = None;
    let target_dir: PathBuf = match mode_norm.as_str() {
        "local" => {
            let p = vault_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde)
                .unwrap_or_else(default_local_vault_dir);
            fs::create_dir_all(&p)
                .map_err(|e| format!("Failed to create local vault folder: {e}"))?;
            p
        }
        "icloud" => {
            let p = vault_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde)
                .or_else(default_icloud_vault_dir)
                .ok_or_else(|| {
                    "iCloud Drive is unavailable on this build (personal sideload profiles cannot enable the iCloud capability). Choose GitHub Sync, Cloudflare R2, or Local instead."
                        .to_string()
                })?;
            fs::create_dir_all(&p)
                .map_err(|e| format!("Failed to create iCloud vault folder: {e}"))?;
            p
        }
        "github" => {
            let raw_repo = github_repo
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(prev_vault.github_repo.as_deref())
                .ok_or_else(|| "GitHub repository URL is required.".to_string())?;
            let (owner, repo) = parse_github_repo(raw_repo)?;
            let dir = vault_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde)
                .unwrap_or_else(|| default_local_vault_dir().join(&repo));
            parsed_repo = Some((owner, repo));
            dir
        }
        "r2" => {
            let account_id = r2_account_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_vault.r2_account_id.clone())
                .or_else(|| storage_cfg.r2_account_id.clone());
            let endpoint = r2_endpoint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_vault.r2_endpoint.clone())
                .or_else(|| storage_cfg.r2_endpoint.clone());
            let bucket = r2_bucket
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| prev_vault.r2_bucket.clone())
                .or_else(|| storage_cfg.r2_bucket.clone())
                .ok_or_else(|| "Cloudflare R2 bucket is required.".to_string())?;
            let raw_prefix = r2_prefix
                .as_deref()
                .map(normalize_r2_prefix)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    let prev = normalize_r2_prefix(&prev_vault.r2_prefix);
                    if prev.is_empty() {
                        "vault".to_string()
                    } else {
                        prev
                    }
                });
            let safe_dir_name: String = bucket
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
                .collect();
            let dir = vault_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(expand_tilde)
                .unwrap_or_else(|| default_local_vault_dir().join(safe_dir_name));
            r2_setup = Some((account_id, bucket, endpoint, raw_prefix));
            dir
        }
        _ => unreachable!(),
    };

    let mut next_vault = prev_vault.clone();
    next_vault.initialized = true;
    next_vault.mode = mode_norm.clone();
    next_vault.vault_path = Some(target_dir.to_string_lossy().to_string());
    next_vault.github_branch = branch.clone();
    next_vault.sync_interval_min = interval;
    next_vault.sync_on_startup = on_startup;
    next_vault.commit_message_template = template.clone();

    let mut sync_result: Option<SyncResult> = None;

    if let Some((owner, repo)) = parsed_repo {
        let normalized_repo = format!("{owner}/{repo}");
        // What was synced before only says something about the same folder and repository
        let same_pair = prev_vault.mode == "github"
            && next_vault.github_repo.as_deref() == Some(normalized_repo.as_str())
            && prev_vault.vault_path == next_vault.vault_path;
        if !same_pair {
            next_vault.synced_blobs.clear();
            next_vault.last_sync_sha = None;
            next_vault.last_ref_etag = None;
        }
        next_vault.github_repo = Some(normalized_repo);

        let token = load_storage_credentials().github_token;
        let commit_msg = format_commit_message(&template, device_label());

        #[cfg(desktop)]
        let res = {
            let dir_clone = target_dir.clone();
            let owner_clone = owner.clone();
            let repo_clone = repo.clone();
            let branch_clone = branch.clone();
            let token_clone = token.clone();
            let msg_clone = commit_msg.clone();
            tokio::task::spawn_blocking(move || {
                setup_desktop_github_vault(
                    &owner_clone,
                    &repo_clone,
                    &dir_clone,
                    &branch_clone,
                    token_clone.as_deref(),
                    &msg_clone,
                )
            })
            .await
            .map_err(|e| format!("Git setup task failed: {e}"))??
        };

        #[cfg(mobile)]
        let res = sync_with_api(
            &format!("https://api.github.com/repos/{owner}/{repo}"),
            &target_dir,
            &branch,
            token.as_deref(),
            &commit_msg,
            &next_vault.synced_blobs,
            next_vault.last_sync_sha.as_deref(),
            next_vault.last_ref_etag.as_deref(),
        )
        .await?;

        if let Some(blobs) = res.updated_blobs.clone() {
            next_vault.synced_blobs = blobs;
        }
        next_vault.last_sync_sha = res.head_sha.clone();
        next_vault.last_ref_etag = res.ref_etag.clone();
        next_vault.last_synced_at = Some(res.synced_at.clone());
        sync_result = Some(res);
    } else if let Some((account_id, bucket, endpoint, prefix)) = r2_setup {
        let same_target = prev_vault.mode == "r2"
            && prev_vault.r2_bucket.as_deref() == Some(bucket.as_str())
            && normalize_r2_prefix(&prev_vault.r2_prefix) == prefix
            && prev_vault.vault_path == next_vault.vault_path;
        if !same_target {
            next_vault.synced_blobs.clear();
            next_vault.last_sync_sha = None;
            next_vault.last_ref_etag = None;
        }
        if prev_vault.r2_bucket.as_deref() != Some(bucket.as_str())
            || normalize_r2_prefix(&prev_vault.r2_prefix) != prefix
        {
            next_vault.r2_github_initialized = false;
            next_vault.r2_github_backup_enabled = false;
        }
        next_vault.r2_account_id = account_id;
        next_vault.r2_bucket = Some(bucket);
        next_vault.r2_endpoint = endpoint;
        next_vault.r2_prefix = prefix;

        let r2 = r2_provider_from_vault(&next_vault)?;
        r2.test_connection().await.map_err(|e| e.to_string())?;
        let res = sync_r2_vault(
            &r2,
            &next_vault.r2_prefix,
            &target_dir,
            &next_vault.synced_blobs,
        )
        .await?;

        if let Some(blobs) = res.updated_blobs.clone() {
            next_vault.synced_blobs = blobs;
        }
        next_vault.last_synced_at = Some(res.synced_at.clone());
        sync_result = Some(res);
    }

    // Save strictly to device-local `~/.local/state/nib/state.json`
    {
        let mut guard = state
            .local_state
            .write()
            .map_err(|_| "Failed to lock local state".to_string())?;
        guard.vault = next_vault.clone();
        save_local_state(&guard)?;
    }

    let info = build_vault_info(next_vault);
    let _ = app.emit("vault:updated", info.clone());
    if let Some(ref sr) = sync_result {
        let _ = app.emit("vault:synced", sr.clone());
    }

    Ok(SetupVaultResult { info, sync_result })
}

#[tauri::command]
pub fn update_vault_sync_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    sync_interval_min: u32,
    sync_on_startup: bool,
    commit_message_template: String,
    github_branch: Option<String>,
    github_token: Option<String>,
) -> Result<VaultInfo, String> {
    if let Some(tok) = github_token.as_deref() {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            let mut creds = load_storage_credentials();
            creds.github_token = Some(trimmed.to_string());
            save_storage_credentials(&creds)?;
        }
    }

    let next_vault = {
        let mut guard = state
            .local_state
            .write()
            .map_err(|_| "Failed to lock local state".to_string())?;
        guard.vault.sync_interval_min = sync_interval_min;
        guard.vault.sync_on_startup = sync_on_startup;
        guard.vault.commit_message_template = if commit_message_template.trim().is_empty() {
            "sync: {{date}} ({{device}})".to_string()
        } else {
            commit_message_template.trim().to_string()
        };
        if let Some(b) = github_branch.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            guard.vault.github_branch = b.to_string();
        }
        save_local_state(&guard)?;
        guard.vault.clone()
    };

    let info = build_vault_info(next_vault);
    let _ = app.emit("vault:updated", info.clone());
    Ok(info)
}

/// One sync or branch change at a time, also when several windows ask for one.
static REPO_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn vault_state(state: &AppState) -> VaultSyncState {
    let mut vault = state.local_state.read().map(|s| s.vault.clone()).unwrap_or_default();
    if vault.github_branch.trim().is_empty() {
        vault.github_branch = "main".to_string();
    }
    vault
}

/// Changes what this device remembers about the vault and tells every window.
fn update_vault(
    app: &AppHandle,
    state: &AppState,
    change: impl FnOnce(&mut VaultSyncState),
) -> Result<(), String> {
    let vault = {
        let mut guard = state
            .local_state
            .write()
            .map_err(|_| "Failed to lock local state".to_string())?;
        change(&mut guard.vault);
        save_local_state(&guard)?;
        guard.vault.clone()
    };
    let _ = app.emit("vault:updated", build_vault_info(vault));
    Ok(())
}

/// The opened folder when it is a Git repository, else the configured GitHub vault.
#[cfg(desktop)]
pub(crate) fn repo_dir(vault: &VaultSyncState, target_dir: Option<&str>) -> Result<PathBuf, String> {
    [target_dir, vault.vault_path.as_deref()]
        .into_iter()
        .flatten()
        .map(expand_tilde)
        .find(|dir| dir.join(".git").exists())
        .ok_or_else(|| "No Git vault configured yet. Run 'Setup Vault / Sync' first.".to_string())
}

#[cfg(desktop)]
fn is_vault(vault: &VaultSyncState, dir: &std::path::Path) -> bool {
    vault.vault_path.as_deref().map(expand_tilde).as_deref() == Some(dir)
}

/// The vault folder and its repository's address on GitHub.
#[cfg(mobile)]
pub(crate) fn github_vault(vault: &VaultSyncState) -> Result<(PathBuf, String), String> {
    if vault.mode != "github" {
        return Err("GitHub sync is not enabled for this vault.".to_string());
    }
    let dir = vault
        .vault_path
        .as_deref()
        .map(expand_tilde)
        .ok_or_else(|| "Vault folder is not configured.".to_string())?;
    let raw_repo = vault
        .github_repo
        .as_deref()
        .ok_or_else(|| "GitHub repository URL is not configured.".to_string())?;
    let (owner, repo) = parse_github_repo(raw_repo)?;
    Ok((dir, format!("https://api.github.com/repos/{owner}/{repo}")))
}

async fn sync_locked(
    app: &AppHandle,
    state: &AppState,
    target_dir: Option<&str>,
    commit_msg: &str,
) -> Result<SyncResult, String> {
    let vault = vault_state(state);
    if vault.mode == "r2" && vault.initialized {
        let dir = vault
            .vault_path
            .as_deref()
            .map(expand_tilde)
            .ok_or_else(|| "Vault folder is not configured.".to_string())?;
        let r2 = r2_provider_from_vault(&vault)?;
        let res = sync_r2_vault(&r2, &vault.r2_prefix, &dir, &vault.synced_blobs).await?;
        update_vault(app, state, |v| {
            if let Some(blobs) = res.updated_blobs.clone() {
                v.synced_blobs = blobs;
            }
            v.last_synced_at = Some(res.synced_at.clone());
        })?;
        let _ = app.emit("vault:synced", res.clone());
        return Ok(res);
    }

    let token = load_storage_credentials().github_token;

    #[cfg(desktop)]
    let (res, is_vault_target) = {
        let dir = repo_dir(&vault, target_dir)?;
        let is_vault_target = is_vault(&vault, &dir);
        let (branch, message) = (vault.github_branch.clone(), commit_msg.to_string());
        let res = tokio::task::spawn_blocking(move || {
            sync_desktop_git_vault(&dir, &branch, token.as_deref(), &message)
        })
        .await
        .map_err(|e| format!("Git sync task failed: {e}"))??;
        (res, is_vault_target)
    };

    #[cfg(mobile)]
    let (res, is_vault_target) = {
        let _ = target_dir;
        let (dir, api) = github_vault(&vault)?;
        let (branch, synced) = (&vault.github_branch, &vault.synced_blobs);
        (
            sync_with_api(
                &api,
                &dir,
                branch,
                token.as_deref(),
                commit_msg,
                synced,
                vault.last_sync_sha.as_deref(),
                vault.last_ref_etag.as_deref(),
            )
            .await?,
            true,
        )
    };

    if is_vault_target {
        update_vault(app, state, |vault| {
            if let Some(blobs) = res.updated_blobs.clone() {
                vault.synced_blobs = blobs;
            }
            vault.last_sync_sha = res.head_sha.clone();
            vault.last_ref_etag = res.ref_etag.clone();
            vault.last_synced_at = Some(res.synced_at.clone());
        })?;
    }
    let _ = app.emit("vault:synced", res.clone());
    Ok(res)
}

#[tauri::command]
pub async fn sync_vault_now(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
    message: Option<String>,
) -> Result<SyncResult, String> {
    let _turn = REPO_LOCK.lock().await;
    let message = message
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| default_message(&vault_state(&state)));
    sync_locked(&app, &state, target_dir.as_deref(), &message).await
}

fn default_message(vault: &VaultSyncState) -> String {
    format_commit_message(&vault.commit_message_template, device_label())
}

/// Commits what is there, changes to another branch (a new one with `create`) and syncs that.
#[tauri::command]
pub async fn switch_branch(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
    name: String,
    create: bool,
) -> Result<SyncResult, String> {
    let _turn = REPO_LOCK.lock().await;
    let vault = vault_state(&state);
    let message = default_message(&vault);
    let target_dir = target_dir.as_deref();

    #[cfg(desktop)]
    {
        let dir = repo_dir(&vault, target_dir)?;
        let (repo, branch, text) = (dir.clone(), name.clone(), message.clone());
        tokio::task::spawn_blocking(move || local::switch_branch(&repo, &branch, create, &text))
            .await
            .map_err(|e| format!("Git task failed: {e}"))??;
        if is_vault(&vault, &dir) {
            update_vault(&app, &state, |vault| {
            vault.github_branch = name;
            vault.last_ref_etag = None;
        })?;
        }
        sync_locked(&app, &state, target_dir, &message).await
    }

    #[cfg(mobile)]
    {
        // Everything has to be on the old branch first, as the notes of the new one replace it
        sync_locked(&app, &state, target_dir, &message).await?;
        let repo = crate::commands::git::github_repo(&state)?;
        if create {
            repo.create_branch(&name).await?;
        } else {
            repo.head_of(&name).await?;
        }
        // From here on there is no way back: after a sync that stopped halfway, the old branch
        // would take the new one's notes for edits. The next sync finishes it.
        update_vault(&app, &state, |vault| {
            vault.github_branch = name;
            vault.last_ref_etag = None;
        })?;
        sync_locked(&app, &state, target_dir, &message).await
    }
}

#[tauri::command]
pub async fn init_r2_github_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    github_repo: String,
    github_branch: Option<String>,
    github_token: Option<String>,
    frequency: String,
    hour: u8,
    weekday: u8,
    day: u8,
    tz_offset_min: i32,
    confirmed_wipe: bool,
) -> Result<InitR2GithubBackupResult, String> {
    if !confirmed_wipe {
        return Err(
            "Explicit confirmation is required: linking GitHub deletes existing R2 data and initializes R2 from GitHub."
                .to_string(),
        );
    }
    let _turn = REPO_LOCK.lock().await;
    let vault = vault_state(&state);
    if vault.mode != "r2" || !vault.initialized {
        return Err("Configure Cloudflare R2 vault sync before linking GitHub backup.".to_string());
    }

    if let Some(tok) = github_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut creds = load_storage_credentials();
        creds.github_token = Some(tok.to_string());
        save_storage_credentials(&creds)?;
    }

    let creds = load_storage_credentials();
    let token = creds
        .github_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub Personal Access Token is required.".to_string())?
        .to_string();

    let (owner, repo) = parse_github_repo(&github_repo)?;
    let normalized_repo = format!("{owner}/{repo}");
    let branch = github_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("main")
        .to_string();
    let vault_dir = vault
        .vault_path
        .as_deref()
        .map(expand_tilde)
        .ok_or_else(|| "Vault folder is not configured.".to_string())?;
    let r2 = r2_provider_from_vault(&vault)?;
    let schedule = R2BackupSchedule {
        frequency: frequency.trim().to_ascii_lowercase(),
        hour,
        weekday,
        day,
        tz_offset_min,
    };

    let init_res = init_r2_from_github_and_install_workflow(
        &format!("https://api.github.com/repos/{owner}/{repo}"),
        &branch,
        &token,
        &r2,
        &vault.r2_prefix,
        &vault_dir,
        &schedule,
    )
    .await?;

    let now_iso = Utc::now().to_rfc3339();
    update_vault(&app, &state, |v| {
        v.r2_github_backup_enabled = true;
        v.r2_github_repo = Some(normalized_repo);
        v.r2_github_branch = branch;
        v.r2_backup_frequency = schedule.frequency.clone();
        v.r2_backup_hour = schedule.hour;
        v.r2_backup_weekday = schedule.weekday;
        v.r2_backup_day = schedule.day;
        v.r2_backup_tz_offset_min = schedule.tz_offset_min;
        v.r2_github_initialized = true;
        v.r2_github_secrets_configured = init_res.secrets_uploaded;
        v.synced_blobs = init_res.updated_blobs.clone();
        v.last_synced_at = Some(now_iso);
    })?;

    Ok(InitR2GithubBackupResult {
        info: build_vault_info(vault_state(&state)),
        result: init_res,
    })
}

#[tauri::command]
pub async fn update_r2_github_backup_schedule(
    app: AppHandle,
    state: State<'_, AppState>,
    frequency: String,
    hour: u8,
    weekday: u8,
    day: u8,
    tz_offset_min: i32,
    github_token: Option<String>,
) -> Result<UpdateR2BackupResult, String> {
    let _turn = REPO_LOCK.lock().await;
    let vault = vault_state(&state);
    if vault.mode != "r2" || !vault.initialized {
        return Err("Cloudflare R2 vault sync is not active.".to_string());
    }
    if !vault.r2_github_initialized {
        return Err("Initialize GitHub backup first before updating its schedule.".to_string());
    }
    let raw_repo = vault
        .r2_github_repo
        .as_deref()
        .ok_or_else(|| "GitHub backup repository is not set.".to_string())?;
    let (owner, repo) = parse_github_repo(raw_repo)?;
    let branch = if vault.r2_github_branch.trim().is_empty() {
        "main".to_string()
    } else {
        vault.r2_github_branch.clone()
    };

    if let Some(tok) = github_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut creds = load_storage_credentials();
        creds.github_token = Some(tok.to_string());
        save_storage_credentials(&creds)?;
    }

    let creds = load_storage_credentials();
    let token = creds
        .github_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub Personal Access Token is required.".to_string())?
        .to_string();

    let r2 = r2_provider_from_vault(&vault)?;
    let schedule = R2BackupSchedule {
        frequency: frequency.trim().to_ascii_lowercase(),
        hour,
        weekday,
        day,
        tz_offset_min,
    };

    let (secrets_uploaded, secrets_warning) = update_r2_backup_workflow(
        &format!("https://api.github.com/repos/{owner}/{repo}"),
        &branch,
        &token,
        &r2,
        &vault.r2_prefix,
        &schedule,
    )
    .await?;

    update_vault(&app, &state, |v| {
        v.r2_github_backup_enabled = true;
        v.r2_backup_frequency = schedule.frequency.clone();
        v.r2_backup_hour = schedule.hour;
        v.r2_backup_weekday = schedule.weekday;
        v.r2_backup_day = schedule.day;
        v.r2_backup_tz_offset_min = schedule.tz_offset_min;
        if secrets_uploaded {
            v.r2_github_secrets_configured = true;
        }
    })?;

    Ok(UpdateR2BackupResult {
        info: build_vault_info(vault_state(&state)),
        secrets_uploaded,
        secrets_warning,
    })
}

#[tauri::command]
pub fn disable_r2_github_backup(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<VaultInfo, String> {
    update_vault(&app, &state, |v| {
        v.r2_github_backup_enabled = false;
    })?;
    Ok(build_vault_info(vault_state(&state)))
}

#[tauri::command]
pub async fn trigger_r2_github_backup_now(state: State<'_, AppState>) -> Result<(), String> {
    let vault = vault_state(&state);
    if vault.mode != "r2" || !vault.r2_github_backup_enabled {
        return Err("R2 GitHub backup is not enabled.".to_string());
    }
    let raw_repo = vault
        .r2_github_repo
        .as_deref()
        .ok_or_else(|| "GitHub backup repository is not set.".to_string())?;
    let (owner, repo) = parse_github_repo(raw_repo)?;
    let branch = if vault.r2_github_branch.trim().is_empty() {
        "main"
    } else {
        vault.r2_github_branch.as_str()
    };
    let creds = load_storage_credentials();
    let token = creds
        .github_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub Personal Access Token is required.".to_string())?;
    trigger_r2_backup_workflow(
        &format!("https://api.github.com/repos/{owner}/{repo}"),
        branch,
        token,
    )
    .await
}
