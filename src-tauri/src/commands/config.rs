use crate::core::config::{
    folder_config_file, global_config_file, load_effective_config, local_state_file,
    save_global_config as write_global_config, AppConfig,
    ConfigPathsInfo, LocalState,
};
use crate::state::AppState;
use std::path::Path;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub fn get_config(
    state: State<'_, AppState>,
    folder_path: Option<String>,
) -> Result<AppConfig, String> {
    let cfg = load_effective_config(folder_path.as_deref().map(Path::new))?;
    if folder_path.is_none() {
        if let Ok(mut guard) = state.config.write() {
            *guard = cfg.clone();
        }
    }
    Ok(cfg)
}

#[tauri::command]
pub fn save_global_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<(), String> {
    write_global_config(&config)?;
    if let Ok(mut guard) = state.config.write() {
        *guard = config.clone();
    }
    // Broadcast updated config to all open windows so every WebView stays in sync
    let _ = app.emit("config:updated", config);
    Ok(())
}

#[tauri::command]
pub fn get_config_paths(folder_path: Option<String>) -> ConfigPathsInfo {
    ConfigPathsInfo {
        global_config_file: global_config_file().to_string_lossy().to_string(),
        local_state_file: local_state_file().to_string_lossy().to_string(),
        folder_config_file: folder_path
            .as_deref()
            .map(|f| folder_config_file(Path::new(f)).to_string_lossy().to_string()),
    }
}

#[tauri::command]
pub fn get_local_state(state: State<'_, AppState>) -> LocalState {
    let fresh = crate::core::vault_ops::load_state();
    if let Ok(mut guard) = state.local_state.write() {
        *guard = fresh.clone();
    }
    let mut out = fresh;
    for v in &mut out.vaults {
        v.synced_blobs.clear();
    }
    out
}

#[tauri::command]
pub fn save_local_state(state: State<'_, AppState>, local_state: LocalState) -> Result<(), String> {
    // Only what windows remember; vaults are changed by commands::sync (and the command line)
    let (_, fresh) = crate::core::vault_ops::mutate_state(|s| {
        s.recent_paths = local_state.recent_paths;
        s.sidebar_visible = local_state.sidebar_visible;
        s.last_opened_file = local_state.last_opened_file;
    })?;
    if let Ok(mut guard) = state.local_state.write() {
        *guard = fresh;
    }
    Ok(())
}

/// Updates the native menu's language on platforms that show one.
#[tauri::command]
pub fn set_menu_language(app: AppHandle, language: String) -> Result<(), String> {
    #[cfg(all(desktop, not(target_os = "windows")))]
    crate::menu::set_menu(&app, &language).map_err(|e| format!("Failed to update the menu: {e}"))?;
    // The frontend calls this on language changes on all platforms. It must not recreate
    // the Windows native menu after startup.
    #[cfg(any(mobile, target_os = "windows"))]
    let _ = (app, language);
    Ok(())
}

#[tauri::command]
pub fn custom_themes() -> std::collections::BTreeMap<String, serde_json::Value> {
    let dir = crate::core::config::global_config_dir().join("themes");
    let _ = std::fs::create_dir_all(&dir);
    let mut themes = std::collections::BTreeMap::new();
    for file in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = file.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json")
            || !file.file_type().is_ok_and(|t| t.is_file())
            || !file.metadata().is_ok_and(|m| m.len() <= 65536) { continue; }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else { continue };
        if !id.is_empty() && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
            if let Some(v) = std::fs::read(&path).ok().and_then(|s| serde_json::from_slice(&s).ok()) {
                themes.insert(id.to_string(), v);
            }
        }
    }
    themes
}
