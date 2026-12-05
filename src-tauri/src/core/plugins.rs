//! Plugins kept in a vault at `.nib/plugins/<id>/` (`manifest.json` and `main.js`).
//!
//! They arrive with sync, so finding one never runs it: each device allows a plugin by the hash of
//! exactly the code that was looked at, and changed code has to be allowed again.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_CODE_BYTES: u64 = 20 * 1024 * 1024;
/// Version of the API described in docs/plugins.md
const API_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub author: String,
    pub api: u32,
    #[serde(default)]
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginInfo {
    pub id: String,
    pub manifest: Option<PluginManifest>,
    /// Why it cannot run, when it cannot
    pub error: Option<String>,
    pub hash: String,
}

pub fn plugins_dir(vault: &Path) -> PathBuf {
    vault.join(".nib").join("plugins")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn plugin_dir(vault: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("The folder name may only use a-z, 0-9 and \"-\"".to_string());
    }
    let dir = plugins_dir(vault).join(id);
    // A link could otherwise lead outside the vault
    let (real, root) = (dir.canonicalize(), vault.canonicalize());
    if !matches!((&real, &root), (Ok(dir), Ok(root)) if dir.starts_with(root)) {
        return Err("The plugin is not inside the vault".to_string());
    }
    Ok(dir)
}

/// What the plugin has stored, as JSON. Kept beside it, so it syncs with the vault.
pub fn read_data(vault: &Path, id: &str) -> Result<Option<String>, String> {
    match fs::read_to_string(plugin_dir(vault, id)?.join("data.json")) {
        Ok(data) => Ok(Some(data)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("data.json cannot be read: {e}")),
    }
}

pub fn write_data(vault: &Path, id: &str, data: &str) -> Result<(), String> {
    fs::write(plugin_dir(vault, id)?.join("data.json"), data)
        .map_err(|e| format!("data.json cannot be written: {e}"))
}

fn read_parts(vault: &Path, id: &str) -> Result<(PluginManifest, String, String), String> {
    let dir = plugin_dir(vault, id)?;
    let read = |name: &str| -> Result<String, String> {
        let path = dir.join(name);
        let size = fs::metadata(&path).map_err(|_| format!("{name} is missing"))?.len();
        if size > MAX_CODE_BYTES {
            return Err(format!("{name} is too large"));
        }
        fs::read_to_string(&path).map_err(|e| format!("{name} cannot be read: {e}"))
    };
    let raw = read("manifest.json")?;
    let code = read("main.js")?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|e| format!("manifest.json is not valid: {e}"))?;
    if manifest.id != id {
        return Err(format!("The manifest says \"{}\"", manifest.id));
    }
    if manifest.api != API_VERSION {
        return Err(format!("Needs plugin API {}", manifest.api));
    }
    let mut hasher = Sha256::new();
    hasher.update((raw.len() as u64).to_le_bytes());
    hasher.update(&raw);
    hasher.update(&code);
    Ok((manifest, code, hex::encode(hasher.finalize())))
}

pub fn list(vault: &Path) -> Vec<PluginInfo> {
    let mut found: Vec<PluginInfo> = fs::read_dir(plugins_dir(vault))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| {
            let id = entry.file_name().to_string_lossy().to_string();
            match read_parts(vault, &id) {
                Ok((manifest, _, hash)) => PluginInfo { id, manifest: Some(manifest), error: None, hash },
                Err(error) => PluginInfo { id, manifest: None, error: Some(error), hash: String::new() },
            }
        })
        .collect();
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

/// The plugin's code, if it is still exactly what was allowed.
pub fn load(vault: &Path, id: &str, allowed_hash: &str) -> Result<String, String> {
    let (_, code, hash) = read_parts(vault, id)?;
    if hash != allowed_hash {
        return Err("The plugin has changed and must be allowed again".to_string());
    }
    Ok(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_allowed_code_is_loaded() {
        let vault = std::env::temp_dir().join(format!("nib-plugins-{}", uuid::Uuid::new_v4()));
        let dir = plugins_dir(&vault).join("demo");
        fs::create_dir_all(&dir).unwrap();
        fs::create_dir_all(plugins_dir(&vault).join("broken")).unwrap();
        let manifest = r#"{"id":"demo","name":"Demo","api":1,"permissions":["notes:read"]}"#;
        fs::write(dir.join("manifest.json"), manifest).unwrap();
        fs::write(dir.join("main.js"), "one").unwrap();

        let found = list(&vault);
        assert_eq!(found[0].error.as_deref(), Some("manifest.json is missing"));
        let hash = found[1].hash.clone();
        assert_eq!(load(&vault, "demo", &hash).unwrap(), "one");

        fs::write(dir.join("main.js"), "two").unwrap();
        assert!(load(&vault, "demo", &hash).is_err());
        assert!(load(&vault, "../demo", &hash).is_err());

        assert_eq!(read_data(&vault, "demo").unwrap(), None);
        write_data(&vault, "demo", "{}").unwrap();
        assert_eq!(read_data(&vault, "demo").unwrap().as_deref(), Some("{}"));
        assert!(write_data(&vault, "..", "{}").is_err());

        // Asking for more rights also counts as a change
        fs::write(dir.join("main.js"), "one").unwrap();
        fs::write(dir.join("manifest.json"), manifest.replace("notes:read", "network")).unwrap();
        assert!(load(&vault, "demo", &hash).is_err());
        fs::remove_dir_all(&vault).unwrap();
    }
}
