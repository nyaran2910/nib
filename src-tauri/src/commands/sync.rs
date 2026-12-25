//! Vaults and sync for the windows. The work itself is in `core::vault_ops`, shared with the
//! `nib` command line; this layer finds the vault of a window and tells every window when
//! something changed.

use crate::core::config::{
    credentials_status, expand_tilde, load_storage_credentials, LocalState, VaultSyncState,
};
use crate::core::git_sync::{default_icloud_vault_dir, default_local_vault_dir, platform_kind, HistoryResult, SyncResult};
use crate::core::vault_ops::{self, SettingsPatch, SetupParams};
use crate::providers::storage::{parse_r2_address, R2Address, R2StorageProvider};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultInfo {
    /// The vault of the window (or the one asked for). `initialized` is false when there is none.
    pub state: VaultSyncState,
    /// Every vault on this device (without sync bookkeeping)
    pub vaults: Vec<VaultSyncState>,
    pub current_vault: Option<String>,
    pub onboarding_done: bool,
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
    pub seeded_from_history: Option<usize>,
}

fn light(v: &VaultSyncState) -> VaultSyncState {
    let mut v = v.clone();
    v.synced_blobs.clear();
    v
}

/// The vault a window means: the one asked for by ID, else the one rooted at its folder. The phone
/// has no folders of its own and always means the current vault.
fn pick_vault(state: &LocalState, vault_id: Option<&str>, root_dir: Option<&str>) -> Option<VaultSyncState> {
    if let Some(id) = vault_id.filter(|s| !s.is_empty()) {
        return state.vault_by_id(id).cloned();
    }
    if let Some(dir) = root_dir.filter(|s| !s.trim().is_empty()) {
        if let Some(v) = state.vault_for_dir(&expand_tilde(dir)) {
            return Some(v.clone());
        }
    }
    if cfg!(mobile) {
        return state.current().cloned();
    }
    None
}

pub(crate) fn build_vault_info(state: &LocalState, vault: Option<VaultSyncState>) -> VaultInfo {
    let vault = vault.unwrap_or_default();
    let creds = load_storage_credentials().for_vault(&vault.id);
    let status = credentials_status(&creds);
    let icloud_dir = default_icloud_vault_dir();
    VaultInfo {
        state: light(&vault),
        vaults: state.vaults.iter().map(light).collect(),
        current_vault: state.current_vault.clone(),
        onboarding_done: state.onboarding_done,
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

/// Refreshes the app's copy of the device state and tells every window.
pub(crate) fn announce(app: &AppHandle, state: &AppState) {
    let fresh = vault_ops::load_state();
    if let Ok(mut guard) = state.local_state.write() {
        *guard = fresh;
    }
    let _ = app.emit("vault:updated", ());
}

/// The vault rooted at a window's folder, for commands that only make sense there.
fn vault_of_window(target_dir: Option<&str>) -> Result<VaultSyncState, String> {
    let state = vault_ops::load_state();
    pick_vault(&state, None, target_dir)
        .ok_or_else(|| "This folder is not a vault. Sync runs only for a vault opened at its root.".to_string())
}

#[tauri::command]
pub fn get_vault_info(root_dir: Option<String>, vault_id: Option<String>) -> VaultInfo {
    let state = vault_ops::load_state();
    let vault = pick_vault(&state, vault_id.as_deref(), root_dir.as_deref());
    build_vault_info(&state, vault)
}

#[tauri::command]
pub async fn setup_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    params: SetupParams,
) -> Result<SetupVaultResult, String> {
    let _turn = REPO_LOCK.lock().await;
    let outcome = vault_ops::setup_vault(params).await;
    announce(&app, &state);
    let outcome = outcome?;
    let fresh = vault_ops::load_state();
    let info = build_vault_info(&fresh, Some(outcome.vault.clone()));
    if let Some(ref sr) = outcome.sync_result {
        let _ = app.emit("vault:synced", sr.clone());
    }
    Ok(SetupVaultResult { info, sync_result: outcome.sync_result, seeded_from_history: outcome.seeded_from_history })
}

#[tauri::command]
pub fn update_vault_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
    patch: SettingsPatch,
) -> Result<VaultInfo, String> {
    let res = vault_ops::update_settings(&vault_id, patch);
    announce(&app, &state);
    let vault = res?;
    Ok(build_vault_info(&vault_ops::load_state(), Some(vault)))
}

#[tauri::command]
pub fn remove_vault(app: AppHandle, state: State<'_, AppState>, vault_id: String) -> Result<(), String> {
    let res = vault_ops::remove_vault(&vault_id);
    announce(&app, &state);
    res
}

#[tauri::command]
pub fn set_current_vault(app: AppHandle, state: State<'_, AppState>, vault_id: String) -> Result<(), String> {
    vault_ops::set_current_vault(&vault_id)?;
    announce(&app, &state);
    Ok(())
}

#[tauri::command]
pub fn set_onboarding_done(state: State<'_, AppState>, done: bool) -> Result<(), String> {
    vault_ops::mutate_state(|s| s.onboarding_done = done)?;
    if let Ok(mut guard) = state.local_state.write() {
        guard.onboarding_done = done;
    }
    Ok(())
}

#[tauri::command]
pub fn clear_github_token(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_id: String,
) -> Result<VaultInfo, String> {
    vault_ops::clear_vault_github_token(&vault_id)?;
    announce(&app, &state);
    let s = vault_ops::load_state();
    let v = s.vault_by_id(&vault_id).cloned();
    Ok(build_vault_info(&s, v))
}

/// One sync or branch change at a time in this process (the vault lock covers other processes).
static REPO_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Syncs the vault rooted at the window's folder. A subfolder of a vault does not sync.
#[tauri::command]
pub async fn sync_vault_now(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
    message: Option<String>,
) -> Result<SyncResult, String> {
    let _turn = REPO_LOCK.lock().await;
    let vault = vault_of_window(target_dir.as_deref())?;
    let res = vault_ops::sync_vault(&vault.id, message.as_deref()).await;
    announce(&app, &state);
    let res = res?;
    let _ = app.emit("vault:synced", res.clone());
    Ok(res)
}

/// R2: syncs only when another device changed something (one cheap request otherwise).
#[tauri::command]
pub async fn poll_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
) -> Result<Option<SyncResult>, String> {
    let vault = vault_of_window(target_dir.as_deref())?;
    if !vault_ops::remote_has_changes(&vault.id).await? {
        return Ok(None);
    }
    let _turn = REPO_LOCK.lock().await;
    let res = vault_ops::sync_vault(&vault.id, None).await;
    announce(&app, &state);
    let res = res?;
    let _ = app.emit("vault:synced", res.clone());
    Ok(Some(res))
}

/// Saves the R2 vault's history to GitHub: now, or only when the periodic history is due.
#[tauri::command]
pub async fn save_vault_history(
    app: AppHandle,
    state: State<'_, AppState>,
    target_dir: Option<String>,
    only_if_due: bool,
    message: Option<String>,
) -> Result<Option<HistoryResult>, String> {
    let vault = vault_of_window(target_dir.as_deref())?;
    let _turn = REPO_LOCK.lock().await;
    let res = vault_ops::save_history(&vault.id, only_if_due, message.as_deref()).await;
    // A no-op check must not restart the window's polling and history timers.
    if !matches!(&res, Ok(None)) {
        announce(&app, &state);
    }
    res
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
    let vault = vault_of_window(target_dir.as_deref())?;
    if vault.mode != "github" {
        return Err("Branches are for GitHub vaults.".to_string());
    }
    let message = crate::core::git_sync::format_commit_message(
        &vault.commit_message_template,
        crate::core::git_sync::device_label(),
    );

    #[cfg(desktop)]
    {
        let dir = vault.dir().ok_or_else(|| "Vault folder is not configured.".to_string())?;
        let (branch, text) = (name.clone(), message.clone());
        tokio::task::spawn_blocking(move || {
            crate::core::repo::local::switch_branch(&dir, &branch, create, &text)
        })
        .await
        .map_err(|e| format!("Git task failed: {e}"))??;
    }

    #[cfg(mobile)]
    {
        // Everything has to be on the old branch first, as the notes of the new one replace it
        vault_ops::sync_vault(&vault.id, Some(&message)).await?;
        let repo = crate::commands::git::github_repo(&state, target_dir.as_deref())?;
        if create {
            repo.create_branch(&name).await?;
        } else {
            repo.head_of(&name).await?;
        }
    }

    // From here on there is no way back: the next sync finishes the change
    vault_ops::mutate_state(|s| {
        if let Some(v) = s.vault_by_id_mut(&vault.id) {
            v.github_branch = name.clone();
            v.last_ref_etag = None;
        }
    })?;
    let res = vault_ops::sync_vault(&vault.id, Some(&message)).await;
    announce(&app, &state);
    let res = res?;
    let _ = app.emit("vault:synced", res.clone());
    Ok(res)
}

/// Reads a pasted R2 S3 API URL (or account ID) into its parts.
#[tauri::command]
pub fn parse_r2_url(text: String) -> Option<R2Address> {
    parse_r2_address(&text)
}

/// Buckets the keys can see, for picking one. Keys made for a single bucket cannot list them:
/// that is not an error, the list is just empty.
#[tauri::command]
pub async fn list_r2_buckets(
    vault_id: Option<String>,
    account_id: Option<String>,
    endpoint: Option<String>,
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
) -> Result<Vec<String>, String> {
    let mut creds = load_storage_credentials().for_vault(vault_id.as_deref().unwrap_or(""));
    if let Some(v) = access_key_id.filter(|s| !s.trim().is_empty()) {
        creds.r2_access_key_id = Some(v.trim().to_string());
    }
    if let Some(v) = secret_access_key.filter(|s| !s.trim().is_empty()) {
        creds.r2_secret_access_key = Some(v.trim().to_string());
    }
    let Ok(r2) = R2StorageProvider::from_vault_params(
        account_id.as_deref(),
        endpoint.as_deref(),
        Some("_"),
        None,
        &creds,
    ) else {
        return Ok(Vec::new());
    };
    Ok(r2.list_buckets().await.unwrap_or_default())
}

/// Tests R2 keys for a vault being set up (stored keys of `vault_id` fill what is left empty).
#[tauri::command]
pub async fn test_vault_r2(
    vault_id: Option<String>,
    account_id: Option<String>,
    endpoint: Option<String>,
    bucket: Option<String>,
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
) -> Result<(), String> {
    let mut creds = load_storage_credentials().for_vault(vault_id.as_deref().unwrap_or(""));
    if let Some(v) = access_key_id.filter(|s| !s.trim().is_empty()) {
        creds.r2_access_key_id = Some(v.trim().to_string());
    }
    if let Some(v) = secret_access_key.filter(|s| !s.trim().is_empty()) {
        creds.r2_secret_access_key = Some(v.trim().to_string());
    }
    let r2 = R2StorageProvider::from_vault_params(
        account_id.as_deref(),
        endpoint.as_deref(),
        bucket.as_deref(),
        None,
        &creds,
    )
    .map_err(|e| e.to_string())?;
    r2.test_connection().await.map_err(|e| e.to_string())
}

/// A setup code for the same vault on another device (contains its keys).
#[tauri::command]
pub fn vault_setup_code(vault_id: String) -> Result<String, String> {
    vault_ops::setup_code(&vault_id)
}

#[tauri::command]
pub fn parse_vault_setup_code(code: String) -> Result<crate::core::vault_setup_code::VaultSetupCode, String> {
    crate::core::vault_setup_code::VaultSetupCode::decode(&code)
}

#[tauri::command]
pub fn remote_mcp_endpoint(vault_id: String, copy_key: bool) -> Result<String, String> {
    let state = vault_ops::load_state();
    let vault = state.vault_by_id(&vault_id).ok_or("Unknown vault")?;
    crate::core::remote_mcp::endpoint(vault, copy_key)
}
