//! Desktop: notices changes other devices made to R2 vaults that windows have open, also while
//! those windows are hidden (their web views throttle timers). One conditional GET per vault every
//! `r2_poll_sec`; retry until a window has synced the observed marker.

use crate::core::config::{expand_tilde, normalize_dir};
use crate::core::r2_sync::remote_changed;
use crate::core::vault_ops;
use crate::state::AppState;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_check: HashMap<String, Instant> = HashMap::new();

        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let roots = app
                .state::<AppState>()
                .windows
                .lock()
                .map(|w| w.roots())
                .unwrap_or_default();
            if roots.is_empty() {
                continue;
            }
            let state = vault_ops::load_state();
            let mut by_vault: HashMap<String, Vec<String>> = HashMap::new();
            for (label, root) in roots {
                if let Some(v) = state.vault_for_dir(&expand_tilde(&root)) {
                    if v.mode == "r2" && v.r2_poll_sec > 0 {
                        by_vault.entry(v.id.clone()).or_default().push(label);
                    }
                }
            }
            for (id, labels) in by_vault {
                let Some(v) = state.vault_by_id(&id) else { continue };
                let due = last_check
                    .get(&id)
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(u64::from(v.r2_poll_sec.max(2))));
                if !due {
                    continue;
                }
                last_check.insert(id.clone(), Instant::now());
                let Ok(r2) = vault_ops::r2_provider(v) else { continue };
                let Ok(Some(_tag)) = remote_changed(&r2, &v.r2_prefix, v.r2_head_etag.as_deref()).await else {
                    continue;
                };

                let root = v.vault_path.clone().map(|p| normalize_dir(&expand_tilde(&p)).to_string_lossy().to_string());
                for label in labels {
                    if let Some(w) = app.get_webview_window(&label) {
                        let _ = w.emit("vault:remote-changed", serde_json::json!({ "vault": id, "root": root }));
                    }
                }
            }
        }
    });
}
