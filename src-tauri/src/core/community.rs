use super::plugins::{plugins_dir, valid_id, PluginManifest};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Duration};

const BASE: &str = "https://raw.githubusercontent.com/nyaran2910/nib-community/main";
#[derive(Serialize, Deserialize)]
pub struct Entry {
    pub manifest: PluginManifest,
    pub sha256: String,
}

async fn download(path: &str) -> Result<Vec<u8>, String> {
    let mut response = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?
        .get(format!("{BASE}/{path}"))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())?;
    let mut data = Vec::new();
    while let Some(bytes) = response.chunk().await.map_err(|e| e.to_string())? {
        if data.len() + bytes.len() > 1048576 {
            return Err("Download too large".into());
        }
        data.extend_from_slice(&bytes);
    }
    Ok(data)
}
pub async fn catalog() -> Result<Vec<Entry>, String> {
    let entries: Vec<Entry> =
        serde_json::from_slice(&download("registry.json").await?).map_err(|e| e.to_string())?;
    if entries
        .iter()
        .any(|e| !valid_id(&e.manifest.id) || e.manifest.api != 1 || e.sha256.len() != 64)
    {
        return Err("Invalid registry".into());
    }
    Ok(entries)
}
pub async fn install(root: &Path, id: &str, expected: Option<&str>) -> Result<(), String> {
    let entry = catalog()
        .await?
        .into_iter()
        .find(|e| e.manifest.id == id)
        .ok_or("Unknown plugin")?;
    if expected.is_some_and(|s| s != entry.sha256) {
        return Err("Registry changed. Refresh and try again.".into());
    }
    let js = download(&format!("plugins/{id}/main.js")).await?;
    save(root, &entry, &js)
}
fn save(root: &Path, entry: &Entry, js: &[u8]) -> Result<(), String> {
    let id = &entry.manifest.id;
    if !valid_id(id) || format!("{:x}", Sha256::digest(js)) != entry.sha256 {
        return Err("Plugin checksum mismatch".into());
    }
    let io = |e: std::io::Error| e.to_string();
    let root = root.canonicalize().map_err(io)?;
    for dir in [root.join(".nib"), plugins_dir(&root)] {
        if dir.is_symlink() {
            return Err("Plugin directory is a symbolic link".into());
        }
        if !dir.is_dir() {
            fs::create_dir(&dir).map_err(io)?;
        }
    }
    let dir = plugins_dir(&root).join(id);
    fs::create_dir(&dir).map_err(io)?;
    let result = (|| {
        fs::write(dir.join("main.js"), js)?;
        fs::write(
            dir.join("manifest.json"),
            serde_json::to_vec_pretty(&entry.manifest)?,
        )
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(dir);
    }
    result.map_err(io)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verified_install_is_disabled_until_allowed() {
        let root = std::env::temp_dir().join(format!("nib-community-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let js = b"export default {}";
        let entry = Entry {
            manifest: serde_json::from_str(r#"{"id":"sample","name":"Sample","api":1}"#).unwrap(),
            sha256: format!("{:x}", Sha256::digest(js)),
        };
        assert!(save(&root, &entry, b"tampered").is_err());
        save(&root, &entry, js).unwrap();
        assert!(save(&root, &entry, js).is_err());
        assert!(crate::core::plugins::load(&root, "sample", "").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
