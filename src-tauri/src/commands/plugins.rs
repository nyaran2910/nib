use crate::core::config::expand_tilde;
use crate::core::plugins::{self, PluginInfo, PluginManifest};
use crate::core::search::NoteInfo;
use crate::state::AppState;
use serde::Serialize;
use std::path::Path;
use tauri::State;

#[derive(Serialize)]
pub struct PluginStatus {
    #[serde(flatten)]
    info: PluginInfo,
    /// "off" | "on" | "changed" (was on, but its code is no longer the allowed one)
    status: &'static str,
}

fn vault_key(root: &Path) -> String {
    root.to_string_lossy().trim_end_matches('/').to_string()
}

#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>, root_path: String) -> Vec<PluginStatus> {
    let root = expand_tilde(&root_path);
    let allowed = state
        .local_state
        .read()
        .ok()
        .and_then(|s| s.allowed_plugins.get(&vault_key(&root)).cloned())
        .unwrap_or_default();
    plugins::list(&root)
        .into_iter()
        .map(|info| {
            let status = match allowed.get(&info.id) {
                None => "off",
                Some(hash) if *hash == info.hash => "on",
                Some(_) => "changed",
            };
            PluginStatus { info, status }
        })
        .collect()
}

#[tauri::command]
pub fn list_included_plugins() -> Vec<PluginManifest> {
    plugins::included()
}

#[tauri::command]
pub fn add_included_plugin(root_path: String, id: String) -> Result<(), String> {
    plugins::add_included(&expand_tilde(&root_path), &id)
}

#[tauri::command]
pub fn remove_plugin(root_path: String, id: String) -> Result<(), String> {
    plugins::remove(&expand_tilde(&root_path), &id)
}

/// Allows a plugin on this device by the hash the user was shown, or with `None` stops allowing it.
#[tauri::command]
pub fn allow_plugin(
    state: State<'_, AppState>,
    root_path: String,
    id: String,
    hash: Option<String>,
) -> Result<(), String> {
    let root = expand_tilde(&root_path);
    let (_, fresh) = crate::core::vault_ops::mutate_state(|local| {
        let allowed = local.allowed_plugins.entry(vault_key(&root)).or_default();
        match hash {
            Some(hash) => allowed.insert(id, hash),
            None => allowed.remove(&id),
        };
    })?;
    if let Ok(mut guard) = state.local_state.write() {
        *guard = fresh;
    }
    Ok(())
}

#[tauri::command]
pub fn read_plugin(
    state: State<'_, AppState>,
    root_path: String,
    id: String,
) -> Result<String, String> {
    let root = expand_tilde(&root_path);
    let hash = state
        .local_state
        .read()
        .ok()
        .and_then(|s| s.allowed_plugins.get(&vault_key(&root))?.get(&id).cloned())
        .ok_or_else(|| "The plugin is not allowed on this device".to_string())?;
    plugins::load(&root, &id, &hash)
}

#[tauri::command]
pub fn read_plugin_data(root_path: String, id: String) -> Result<Option<String>, String> {
    plugins::read_data(&expand_tilde(&root_path), &id)
}

#[tauri::command]
pub fn write_plugin_data(root_path: String, id: String, data: String) -> Result<(), String> {
    plugins::write_data(&expand_tilde(&root_path), &id, &data)
}

/// What every note in the vault says about itself, from the search index.
#[tauri::command]
pub async fn list_notes(
    state: State<'_, AppState>,
    root_path: String,
) -> Result<Vec<NoteInfo>, String> {
    let index = std::sync::Arc::clone(&state.search_index);
    let root = expand_tilde(&root_path);
    tokio::task::spawn_blocking(move || {
        index.read().map(|index| index.notes(&root)).unwrap_or_default()
    })
    .await
    .map_err(|e| format!("Failed to list notes: {e}"))
}

#[tauri::command]
pub async fn community_plugins() -> Result<Vec<crate::core::community::Entry>, String> {
    crate::core::community::catalog().await
}

#[tauri::command]
pub async fn install_community_plugin(root_path: String, id: String, sha256: String) -> Result<(), String> {
    crate::core::community::install(&expand_tilde(&root_path), &id, Some(&sha256)).await
}
