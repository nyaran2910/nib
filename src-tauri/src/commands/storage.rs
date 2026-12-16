use crate::core::config::{
    credentials_status, load_effective_config, load_storage_credentials,
    save_storage_credentials, save_vault_storage_config, StorageConfig, StorageCredentialsStatus,
};
use crate::core::r2_migrate::{LocalImageSummary, R2MigrationResult};
use crate::providers::storage::{
    LocalCacheStorageProvider, R2StorageProvider, StorageProvider, UploadedAsset,
};
use crate::state::AppState;
use base64::Engine;
use std::collections::HashSet;
use std::path::Path;
use tauri::State;

fn effective_storage_config(state: &AppState, folder_path: Option<&str>) -> StorageConfig {
    if let Some(dir) = folder_path.filter(|s| !s.trim().is_empty()) {
        if let Ok(cfg) = load_effective_config(Some(Path::new(dir))) {
            return cfg.storage;
        }
    }
    state
        .config
        .read()
        .map(|c| c.storage.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn get_storage_credentials_status() -> StorageCredentialsStatus {
    let creds = load_storage_credentials();
    credentials_status(&creds)
}

#[tauri::command]
pub fn save_r2_credentials(
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
) -> Result<StorageCredentialsStatus, String> {
    let mut current = load_storage_credentials();
    if let Some(ak) = access_key_id {
        if !ak.trim().is_empty() {
            current.r2_access_key_id = Some(ak.trim().to_string());
        }
    }
    if let Some(sk) = secret_access_key {
        if !sk.trim().is_empty() {
            current.r2_secret_access_key = Some(sk.trim().to_string());
        }
    }
    save_storage_credentials(&current)?;
    Ok(credentials_status(&current))
}

#[tauri::command]
pub fn clear_r2_credentials() -> Result<StorageCredentialsStatus, String> {
    let mut current = load_storage_credentials();
    current.r2_access_key_id = None;
    current.r2_secret_access_key = None;
    save_storage_credentials(&current)?;
    Ok(credentials_status(&current))
}

/// Converts a PNG to WebP; both as base64.
#[tauri::command]
pub async fn encode_webp(data_base64: String, lossless: bool, quality: u8) -> Result<String, String> {
    let engine = base64::engine::general_purpose::STANDARD;
    tokio::task::spawn_blocking(move || {
        let png = engine
            .decode(data_base64.trim())
            .map_err(|e| format!("Invalid base64 image payload: {e}"))?;
        crate::core::webp::from_png(&png, lossless, quality).map(|webp| engine.encode(webp))
    })
    .await
    .map_err(|e| format!("The image cannot be converted to WebP: {e}"))?
}

/// Uploads a pasted/dropped image.
/// - When provider == "r2": uploads to Cloudflare R2 (SigV4).
/// - When provider == "local_folder" (default): saves directly into `<note_dir>/<local_images_dir>/`
///   and returns a portable relative link (`./images/<filename>`) so the folder stays 100% Git-friendly.
#[tauri::command]
pub async fn upload_pasted_image(
    state: State<'_, AppState>,
    filename_hint: String,
    mime_type: String,
    data_base64: String,
    active_file_path: Option<String>,
    root_dir: Option<String>,
) -> Result<UploadedAsset, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|e| format!("Invalid base64 image payload: {e}"))?;

    let storage_cfg = effective_storage_config(&state, root_dir.as_deref());

    if storage_cfg.provider == "r2" {
        let creds = load_storage_credentials();
        let r2 = R2StorageProvider::from_config(&storage_cfg, &creds)
            .map_err(|e| e.to_string())?;
        return r2
            .upload_asset(&filename_hint, &mime_type, bytes)
            .await
            .map_err(|e| e.to_string());
    }

    // Save inside the opened Markdown directory (Git-friendly, self-contained)
    let base_dir = active_file_path
        .as_deref()
        .and_then(|fp| std::path::Path::new(fp).parent().map(|p| p.to_path_buf()))
        .or_else(|| root_dir.as_deref().map(std::path::PathBuf::from));

    if let Some(note_dir) = base_dir {
        let images_subdir = storage_cfg
            .local_images_dir
            .trim()
            .trim_matches('/');
        let images_subdir = if images_subdir.is_empty() {
            "images"
        } else {
            images_subdir
        };
        let target_dir = note_dir.join(images_subdir);
        std::fs::create_dir_all(&target_dir)
            .map_err(|e| format!("Failed to create images folder: {e}"))?;

        let ext = match mime_type.to_lowercase().as_str() {
            "image/webp" => "webp",
            "image/png" => "png",
            "image/jpeg" | "image/jpg" => "jpg",
            "image/gif" => "gif",
            "image/svg+xml" => "svg",
            "image/avif" => "avif",
            _ => "png",
        };
        let safe_stem: String = filename_hint
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(32)
            .collect();
        let stem = if safe_stem.is_empty() {
            "image"
        } else {
            &safe_stem
        };
        let short_id = &uuid::Uuid::new_v4().simple().to_string()[..8];
        let file_name = format!("{stem}-{short_id}.{ext}");
        let full_path = target_dir.join(&file_name);
        std::fs::write(&full_path, &bytes)
            .map_err(|e| format!("Failed to save image to folder: {e}"))?;

        let rel_url = format!("./{images_subdir}/{file_name}");
        return Ok(UploadedAsset {
            key: full_path.to_string_lossy().to_string(),
            url: rel_url,
            mime_type,
            bytes: bytes.len(),
            synced: false,
        });
    }

    let local = LocalCacheStorageProvider;
    local
        .upload_asset(&filename_hint, &mime_type, bytes)
        .await
        .map_err(|e| e.to_string())
}

/// Fallback image loader returning a data URL for local paths if WKWebView asset:// fails.
#[tauri::command]
pub fn read_image_data_url(path: String) -> Result<String, String> {
    let p = std::path::PathBuf::from(path.trim_start_matches("file://"));
    let bytes = std::fs::read(&p).map_err(|e| format!("Failed to read image: {e}"))?;
    let mime = match p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("webp") => "image/webp",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("avif") => "image/avif",
        _ => "application/octet-stream",
    };
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[tauri::command]
pub fn list_trashed_images(state: State<'_, AppState>) -> Vec<crate::core::images::TrashEntry> {
    state
        .image_refs
        .lock()
        .map(|refs| refs.trash_entries().to_vec())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn purge_expired_trash(
    state: State<'_, AppState>,
    root_dir: Option<String>,
) -> Result<usize, String> {
    let expired = state
        .image_refs
        .lock()
        .map(|refs| refs.expired_keys())
        .unwrap_or_default();
    if expired.is_empty() {
        return Ok(0);
    }

    let storage_cfg = effective_storage_config(&state, root_dir.as_deref());
    let creds = load_storage_credentials();
    let r2 = R2StorageProvider::from_config(&storage_cfg, &creds).ok();
    let cache_dir = crate::core::config::local_state_dir().join("media-cache");

    let mut purged = HashSet::new();
    for key in expired {
        let p = std::path::PathBuf::from(&key);
        if p.starts_with(&cache_dir) {
            if !p.exists() || std::fs::remove_file(&p).is_ok() {
                purged.insert(key);
            }
        } else if let Some(ref provider) = r2 {
            if let Some(obj_key) = provider.key_from_url(&key) {
                if provider.delete_object(&obj_key).await.is_ok() {
                    purged.insert(key);
                }
            } else {
                purged.insert(key);
            }
        } else {
            purged.insert(key);
        }
    }

    let removed = state
        .image_refs
        .lock()
        .map(|mut refs| refs.remove_trash_keys(&purged))
        .unwrap_or(0);
    Ok(removed)
}

#[tauri::command]
pub async fn test_r2_connection(
    state: State<'_, AppState>,
    root_dir: Option<String>,
    account_id: Option<String>,
    bucket: Option<String>,
    endpoint: Option<String>,
    access_key_id: Option<String>,
    secret_access_key: Option<String>,
) -> Result<String, String> {
    let mut cfg = effective_storage_config(&state, root_dir.as_deref());
    if let Some(v) = account_id.filter(|s| !s.trim().is_empty()) {
        cfg.r2_account_id = Some(v.trim().to_string());
    }
    if let Some(v) = bucket.filter(|s| !s.trim().is_empty()) {
        cfg.r2_bucket = Some(v.trim().to_string());
    }
    if let Some(v) = endpoint.filter(|s| !s.trim().is_empty()) {
        cfg.r2_endpoint = Some(v.trim().to_string());
    }

    let mut creds = load_storage_credentials();
    if let Some(v) = access_key_id.filter(|s| !s.trim().is_empty()) {
        creds.r2_access_key_id = Some(v.trim().to_string());
    }
    if let Some(v) = secret_access_key.filter(|s| !s.trim().is_empty()) {
        creds.r2_secret_access_key = Some(v.trim().to_string());
    }

    let r2 = R2StorageProvider::from_config(&cfg, &creds).map_err(|e| e.to_string())?;
    r2.test_connection().await.map_err(|e| e.to_string())?;
    Ok("Connected".to_string())
}

#[tauri::command]
pub fn save_vault_storage_settings(
    vault_dir: String,
    storage: StorageConfig,
) -> Result<(), String> {
    save_vault_storage_config(Path::new(&vault_dir), &storage)
}

#[tauri::command]
pub async fn scan_vault_local_images(vault_dir: String) -> Result<LocalImageSummary, String> {
    tokio::task::spawn_blocking(move || {
        crate::core::r2_migrate::scan_vault_local_images(Path::new(&vault_dir))
    })
    .await
    .map_err(|e| format!("Failed to scan vault images: {e}"))?
}

#[tauri::command]
pub async fn migrate_local_images_to_r2(
    state: State<'_, AppState>,
    vault_dir: String,
    remove_local: Option<bool>,
) -> Result<R2MigrationResult, String> {
    let cfg = effective_storage_config(&state, Some(&vault_dir));
    let creds = load_storage_credentials();
    let r2 = R2StorageProvider::from_config(&cfg, &creds).map_err(|e| e.to_string())?;
    let res = crate::core::r2_migrate::migrate_local_images_to_r2(
        Path::new(&vault_dir),
        &cfg,
        &r2,
        remove_local.unwrap_or(true),
    )
    .await?;

    let retention = cfg.trash_retention_days;
    for (path, content) in &res.updated_notes {
        if let Ok(mut index) = state.search_index.write() {
            index.upsert(path, content);
        }
        if let Ok(mut refs) = state.image_refs.lock() {
            refs.update_document(path, content, retention);
        }
    }

    Ok(res)
}
