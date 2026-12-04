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
use crate::core::git_sync::sync_github_api_vault;
use crate::state::AppState;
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
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SetupVaultResult {
    pub info: VaultInfo,
    pub sync_result: Option<SyncResult>,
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
    }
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
    sync_interval_min: Option<u32>,
    sync_on_startup: Option<bool>,
    commit_message_template: Option<String>,
) -> Result<SetupVaultResult, String> {
    let mode_norm = match mode.trim().to_lowercase().as_str() {
        "github" | "git" => "github".to_string(),
        "icloud" => "icloud".to_string(),
        "local" => "local".to_string(),
        other => return Err(format!("Unsupported vault mode: {other}")),
    };

    // Persist GitHub token strictly in device-local credentials.json if provided
    if let Some(tok) = github_token.as_deref() {
        let trimmed = tok.trim();
        if !trimmed.is_empty() {
            let mut creds = load_storage_credentials();
            creds.github_token = Some(trimmed.to_string());
            save_storage_credentials(&creds)?;
        }
    }

    let prev_vault = state
        .local_state
        .read()
        .map(|s| s.vault.clone())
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
                    "iCloud Drive is unavailable on this build (personal sideload profiles cannot enable the iCloud capability). Choose GitHub Sync or Local instead."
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
        let same_pair = next_vault.github_repo.as_deref() == Some(normalized_repo.as_str())
            && prev_vault.vault_path == next_vault.vault_path;
        if !same_pair {
            next_vault.synced_blobs.clear();
            next_vault.last_sync_sha = None;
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
        let res = sync_github_api_vault(
            &target_dir,
            &owner,
            &repo,
            &branch,
            token.as_deref(),
            &commit_msg,
            &next_vault.synced_blobs,
        )
        .await?;

        if let Some(blobs) = res.updated_blobs.clone() {
            next_vault.synced_blobs = blobs;
        }
        next_vault.last_sync_sha = res.head_sha.clone();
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

#[tauri::command]
pub async fn sync_vault_now(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
) -> Result<SyncResult, String> {
    let vault = state
        .local_state
        .read()
        .map(|s| s.vault.clone())
        .unwrap_or_default();

    let token = load_storage_credentials().github_token;
    let commit_msg = format_commit_message(&vault.commit_message_template, device_label());
    let branch = if vault.github_branch.trim().is_empty() {
        "main".to_string()
    } else {
        vault.github_branch.clone()
    };

    #[cfg(desktop)]
    let (res, is_vault_target) = {
        // On desktop, allow syncing the currently opened Git folder OR the configured GitHub vault
        let opened_git = target_dir
            .as_deref()
            .map(expand_tilde)
            .filter(|p| p.join(".git").exists());
        let vault_path_buf = vault.vault_path.as_deref().map(expand_tilde);
        let dir = opened_git
            .or_else(|| vault_path_buf.clone().filter(|p| p.join(".git").exists()))
            .ok_or_else(|| {
                "No Git vault configured yet. Run 'Setup Vault / Sync' first.".to_string()
            })?;
        let matches_vault = vault_path_buf.as_deref() == Some(dir.as_path());
        let branch_clone = branch.clone();
        let token_clone = token.clone();
        let msg_clone = commit_msg.clone();
        let out = tokio::task::spawn_blocking(move || {
            sync_desktop_git_vault(&dir, &branch_clone, token_clone.as_deref(), &msg_clone)
        })
        .await
        .map_err(|e| format!("Git sync task failed: {e}"))??;
        (out, matches_vault)
    };

    #[cfg(mobile)]
    let (res, is_vault_target) = {
        let _ = target_dir;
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
        let out = sync_github_api_vault(
            &dir,
            &owner,
            &repo,
            &branch,
            token.as_deref(),
            &commit_msg,
            &vault.synced_blobs,
        )
        .await?;
        (out, true)
    };

    if is_vault_target {
        let next_vault = {
            let mut guard = state
                .local_state
                .write()
                .map_err(|_| "Failed to lock local state".to_string())?;
            if let Some(blobs) = res.updated_blobs.clone() {
                guard.vault.synced_blobs = blobs;
            }
            guard.vault.last_sync_sha = res.head_sha.clone();
            guard.vault.last_synced_at = Some(res.synced_at.clone());
            save_local_state(&guard)?;
            guard.vault.clone()
        };
        let _ = app.emit("vault:updated", build_vault_info(next_vault));
    }

    let _ = app.emit("vault:synced", res.clone());
    Ok(res)
}
