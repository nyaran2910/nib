//! Cloud endpoint metadata and owner login, provisioned outside the synced folder.
use super::config::{local_state_dir, VaultSyncState};

#[derive(serde::Deserialize)]
struct Connection {
    vault: String,
    bucket: String,
    prefix: String,
    url: String,
    key: String,
}

impl Connection {
    fn matches(&self, v: &VaultSyncState) -> bool {
        v.mode == "r2"
            && self.vault == v.id
            && Some(&self.bucket) == v.r2_bucket.as_ref()
            && self.prefix == v.r2_prefix
            && self.url.starts_with("https://")
            && self.url.ends_with("/mcp")
            && self.key.len() == 43
    }
}

pub fn endpoint(v: &VaultSyncState, copy_key: bool) -> Result<String, String> {
    let path = local_state_dir().join("mcp/credentials.json");
    let unavailable = "No remote MCP connection for this vault on this device.";
    let cfg: Connection = serde_json::from_slice(&std::fs::read(path).map_err(|_| unavailable)?)
        .map_err(|_| unavailable)?;
    if !cfg.matches(v) {
        return Err(unavailable.into());
    }
    if copy_key {
        #[cfg(target_os = "macos")]
        {
            use std::io::Write;
            use std::process::{Command, Stdio};
            let mut child = Command::new("/usr/bin/pbcopy")
                .stdin(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())?;
            let mut input = child.stdin.take().ok_or("Clipboard unavailable")?;
            input
                .write_all(cfg.key.as_bytes())
                .map_err(|e| e.to_string())?;
            drop(input);
            if !child.wait().map_err(|e| e.to_string())?.success() {
                return Err("Clipboard unavailable".into());
            }
        }
        #[cfg(not(target_os = "macos"))]
        return Err("Copy the connection key on the Mac where it was set up.".into());
    }
    Ok(cfg.url)
}

#[test]
fn connection_is_bound_to_one_vault_and_prefix() {
    let cfg = Connection {
        vault: "v".into(),
        bucket: "test".into(),
        prefix: "vault".into(),
        url: "https://example.com/mcp".into(),
        key: "x".repeat(43),
    };
    let mut v = VaultSyncState {
        id: "v".into(),
        mode: "r2".into(),
        r2_bucket: Some("test".into()),
        r2_prefix: "vault".into(),
        ..Default::default()
    };
    assert!(cfg.matches(&v));
    v.r2_prefix = "different".into();
    assert!(!cfg.matches(&v));
    v.r2_prefix = "vault".into();
    v.id = "other".into();
    assert!(!cfg.matches(&v));
}
