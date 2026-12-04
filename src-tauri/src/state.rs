use crate::core::config::{load_effective_config, load_local_state, AppConfig, LocalState};
use crate::core::images::ImageRefManager;
use crate::core::search::SearchIndex;
use crate::core::sessions::{SessionContainerState, SessionManager, SessionPaneState};
use crate::core::watcher::WatcherManager;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct InheritedPanelLayout {
    pub left_visible: bool,
    pub right_visible: bool,
    pub bottom_visible: bool,
    pub left_width: u16,
    pub right_width: u16,
    pub bottom_height: u16,
    pub panes: Vec<SessionPaneState>,
    pub containers: Vec<SessionContainerState>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowLaunchTarget {
    pub root_dir: Option<String>,
    pub file_path: Option<String>,
    pub draft_title: Option<String>,
    pub draft_content: Option<String>,
    pub inherited_layout: Option<InheritedPanelLayout>,
}

/// Centralized application state managed once by Tauri across all WebView windows.
/// Acts as the in-process tmux-style session server + shared watcher/search core.
pub struct AppState {
    pub config: RwLock<AppConfig>,
    pub local_state: RwLock<LocalState>,
    pub watchers: Mutex<WatcherManager>,
    pub search_index: Arc<RwLock<SearchIndex>>,
    pub image_refs: Mutex<ImageRefManager>,
    pub sessions: Mutex<SessionManager>,
    pub window_targets: Mutex<HashMap<String, WindowLaunchTarget>>,
}

impl AppState {
    pub fn new() -> Self {
        #[cfg(target_os = "ios")]
        crate::core::config::repair_container_paths();
        let config = load_effective_config(None).unwrap_or_default();
        let local_state = load_local_state();
        let sessions = SessionManager::load();
        Self {
            config: RwLock::new(config),
            local_state: RwLock::new(local_state),
            watchers: Mutex::new(WatcherManager::new()),
            search_index: Arc::new(RwLock::new(SearchIndex::new())),
            image_refs: Mutex::new(ImageRefManager::new()),
            sessions: Mutex::new(sessions),
            window_targets: Mutex::new(HashMap::new()),
        }
    }
}
