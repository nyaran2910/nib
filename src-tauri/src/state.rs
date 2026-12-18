use crate::core::config::{load_effective_config, load_local_state, AppConfig, LocalState};
use crate::core::images::ImageRefManager;
use crate::core::search::SearchIndex;
use crate::core::watcher::WatcherManager;
use crate::core::window_state::{ContainerState, PaneState, WindowStates};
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
    pub panes: Vec<PaneState>,
    pub containers: Vec<ContainerState>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct WindowLaunchTarget {
    pub root_dir: Option<String>,
    pub file_path: Option<String>,
    pub draft_title: Option<String>,
    pub draft_content: Option<String>,
    pub inherited_layout: Option<InheritedPanelLayout>,
    /// Asked for with `nib <folder or note>`, so no closed window is brought back instead
    pub from_command_line: bool,
}

/// Centralized application state managed once by Tauri across all WebView windows.
pub struct AppState {
    pub config: RwLock<AppConfig>,
    pub local_state: RwLock<LocalState>,
    pub watchers: Mutex<WatcherManager>,
    pub search_index: Arc<RwLock<SearchIndex>>,
    pub image_refs: Mutex<ImageRefManager>,
    pub windows: Mutex<WindowStates>,
    pub window_targets: Mutex<HashMap<String, WindowLaunchTarget>>,
    /// The first window asked what to open; later "open these files" events get windows of their own
    pub main_target_taken: Mutex<bool>,
}

impl AppState {
    pub fn new() -> Self {
        #[cfg(target_os = "ios")]
        crate::core::config::repair_container_paths();
        let config = load_effective_config(None).unwrap_or_default();
        let local_state = load_local_state();
        Self {
            config: RwLock::new(config),
            local_state: RwLock::new(local_state),
            watchers: Mutex::new(WatcherManager::new()),
            search_index: Arc::new(RwLock::new(SearchIndex::new())),
            image_refs: Mutex::new(ImageRefManager::new()),
            windows: Mutex::new(WindowStates::load()),
            window_targets: Mutex::new(HashMap::new()),
            main_target_taken: Mutex::new(false),
        }
    }
}
