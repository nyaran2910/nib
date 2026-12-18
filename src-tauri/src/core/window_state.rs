//! What a new window can bring back: the window closed last, and the one put away with Close
//! Window (`nib:close-window`). Both live in `~/.local/state/nib/windows.json`.

use crate::core::config::local_state_dir;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerState {
    pub id: String,
    pub kind: String,
    pub pane_id: String,
    pub title: String,
    pub path: Option<String>,
    /// Text of a note that is unsaved or has no file yet
    pub draft_content: Option<String>,
    pub dirty: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PaneState {
    pub id: String,
    pub panel: String,
    pub active_container_id: Option<String>,
    #[serde(default = "default_pane_weight")]
    pub weight: f64,
}

fn default_pane_weight() -> f64 {
    1.0
}

/// Folder, panels, panes and tabs of one window
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowState {
    pub root_dir: Option<String>,
    pub panes: Vec<PaneState>,
    pub containers: Vec<ContainerState>,
    pub active_pane_id: String,
    pub active_editor_id: Option<String>,
    pub left_visible: bool,
    pub right_visible: bool,
    pub bottom_visible: bool,
    pub left_width: u16,
    pub right_width: u16,
    pub bottom_height: u16,
    #[serde(default)]
    pub center_layout: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct SavedWindows {
    /// The window closed last, however it was closed
    pub last: Option<WindowState>,
    /// The window closed with Close Window, until a new window takes it back
    pub kept: Option<WindowState>,
}

/// The window of the last session from before sessions were removed, as Close Window keeps it.
fn last_session(dir: &Path) -> Option<WindowState> {
    let raw = fs::read_to_string(dir.join("sessions.json")).ok()?;
    let store: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let records = ["named", "history"]
        .iter()
        .filter_map(|key| store.get(key)?.as_array())
        .flatten();
    let last = store.get("last_session_id").and_then(|id| id.as_str());
    let record = records
        .clone()
        .find(|r| last.is_some() && r.get("id").and_then(|id| id.as_str()) == last)
        .or_else(|| store.get("history")?.as_array()?.first())
        .or_else(|| records.clone().next())?;
    serde_json::from_value(record.clone()).ok()
}

/// The open windows' current state, and what was saved when windows closed.
pub struct WindowStates {
    file: PathBuf,
    saved: SavedWindows,
    live: HashMap<String, WindowState>,
    /// Labels of open windows, the one focused most recently last
    focus: Vec<String>,
    quitting: bool,
}

impl WindowStates {
    pub fn load() -> Self {
        Self::load_in(&local_state_dir())
    }

    /// The first time, the last session's window is kept so updating Nib loses no tabs.
    fn load_in(dir: &Path) -> Self {
        let file = dir.join("windows.json");
        let first = !file.exists();
        let mut states = Self {
            saved: fs::read_to_string(&file)
                .ok()
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default(),
            file,
            live: HashMap::new(),
            focus: Vec::new(),
            quitting: false,
        };
        if first {
            if let Some(window) = last_session(dir) {
                states.saved.kept = Some(window);
                let _ = states.flush();
            }
        }
        states
    }

    fn flush(&self) -> Result<(), String> {
        if let Some(dir) = self.file.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("Failed to create state dir: {e}"))?;
        }
        let raw = serde_json::to_string_pretty(&self.saved)
            .map_err(|e| format!("Failed to serialize windows: {e}"))?;
        fs::write(&self.file, raw).map_err(|e| format!("Failed to write windows: {e}"))
    }

    pub fn update(&mut self, label: &str, state: WindowState) {
        self.live.insert(label.to_string(), state);
    }

    /// Each open window's folder, by window label.
    pub fn roots(&self) -> Vec<(String, String)> {
        self.live
            .iter()
            .filter_map(|(label, w)| w.root_dir.clone().map(|r| (label.clone(), r)))
            .collect()
    }

    /// The window focused most recently.
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn focused_label(&self) -> Option<String> {
        self.focus.last().cloned()
    }

    pub fn focused(&mut self, label: &str) {
        self.focus.retain(|known| known != label);
        self.focus.push(label.to_string());
    }

    /// A window closed. While the app quits, the window that was in front is saved instead.
    pub fn closed(&mut self, label: &str) -> Result<(), String> {
        self.focus.retain(|known| known != label);
        let state = self.live.remove(label);
        if self.quitting {
            return Ok(());
        }
        match state {
            Some(state) => {
                self.saved.last = Some(state);
                self.flush()
            }
            None => Ok(()),
        }
    }

    /// Saves the window in front as the last one; later calls and closing windows change nothing.
    pub fn quit(&mut self) -> Result<(), String> {
        if self.quitting {
            return Ok(());
        }
        self.quitting = true;
        let front = self
            .focus
            .iter()
            .rev()
            .find_map(|label| self.live.get(label))
            .or_else(|| self.live.values().next())
            .cloned();
        match front {
            Some(state) => {
                self.saved.last = Some(state);
                self.flush()
            }
            None => Ok(()),
        }
    }

    /// Close Window: the window comes back in the next new window.
    pub fn keep(&mut self, label: &str, state: WindowState) -> Result<(), String> {
        self.live.insert(label.to_string(), state.clone());
        self.saved.last = Some(state.clone());
        self.saved.kept = Some(state);
        self.flush()
    }

    /// The window a new window brings back: the kept one, or with `only_kept` false the last one.
    /// Either is handed out once, so the windows opened after it start empty.
    pub fn take(&mut self, only_kept: bool) -> Result<Option<WindowState>, String> {
        let kept = self.saved.kept.take();
        let last = self.saved.last.take();
        if kept.is_none() && last.is_none() {
            return Ok(None);
        }
        self.flush()?;
        Ok(if only_kept { kept } else { last })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(path: &str) -> WindowState {
        WindowState {
            root_dir: Some("/tmp/notes".into()),
            panes: vec![PaneState {
                id: "pane-main-1".into(),
                panel: "center".into(),
                active_container_id: Some("c-1".into()),
                weight: 1.0,
            }],
            containers: vec![ContainerState {
                id: "c-1".into(),
                kind: "editor".into(),
                pane_id: "pane-main-1".into(),
                title: path.into(),
                path: Some(format!("/tmp/notes/{path}")),
                draft_content: None,
                dirty: false,
            }],
            active_pane_id: "pane-main-1".into(),
            active_editor_id: Some("c-1".into()),
            left_visible: true,
            right_visible: false,
            bottom_visible: false,
            left_width: 248,
            right_width: 248,
            bottom_height: 220,
            center_layout: None,
        }
    }

    fn title(state: &Option<WindowState>) -> Option<&str> {
        state.as_ref().map(|s| s.containers[0].title.as_str())
    }

    /// Runs `f` with a fresh temporary state directory.
    fn with_file(name: &str, f: impl FnOnce(&PathBuf)) {
        let dir = std::env::temp_dir().join(format!("nib-windows-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        f(&dir);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn kept_window_comes_back_once() {
        with_file("kept", |file| {
            let mut states = WindowStates::load_in(file);
            states.keep("main", window("a.md")).unwrap();
            states.closed("main").unwrap();

            let mut reopened = WindowStates::load_in(file);
            assert_eq!(title(&reopened.take(true).unwrap()), Some("a.md"));
            assert_eq!(title(&reopened.take(true).unwrap()), None);
            assert_eq!(title(&WindowStates::load_in(file).take(true).unwrap()), None);
        });
    }

    #[test]
    fn last_window_is_the_one_closed_last() {
        with_file("last", |file| {
            let mut states = WindowStates::load_in(file);
            states.update("main", window("a.md"));
            states.update("w2", window("b.md"));
            states.closed("w2").unwrap();
            states.closed("main").unwrap();
            let mut reopened = WindowStates::load_in(file);
            assert_eq!(title(&reopened.take(false).unwrap()), Some("a.md"));
            assert_eq!(title(&reopened.take(false).unwrap()), None);
        });
    }

    #[test]
    fn quitting_saves_the_window_in_front() {
        with_file("quit", |file| {
            let mut states = WindowStates::load_in(file);
            states.update("main", window("a.md"));
            states.update("w2", window("b.md"));
            states.focused("w2");
            states.focused("main");
            states.quit().unwrap();
            // Windows torn down while quitting do not replace it
            states.closed("w2").unwrap();
            let mut reopened = WindowStates::load_in(file);
            assert_eq!(title(&reopened.take(false).unwrap()), Some("a.md"));
        });
    }

    #[test]
    fn the_last_session_is_kept_once_when_updating() {
        with_file("sessions", |dir| {
            let mut old = serde_json::to_value(window("b.md")).unwrap();
            old["id"] = "s2".into();
            old["name"] = "default".into();
            old["kind"] = "ephemeral".into();
            let mut older = serde_json::to_value(window("a.md")).unwrap();
            older["id"] = "s1".into();
            let store = serde_json::json!({ "last_session_id": "s2", "named": [], "history": [old, older] });
            fs::write(dir.join("sessions.json"), store.to_string()).unwrap();

            let mut states = WindowStates::load_in(dir);
            assert_eq!(title(&states.take(true).unwrap()), Some("b.md"));
            // windows.json exists now, so the old session is not brought back again
            assert_eq!(title(&WindowStates::load_in(dir).take(true).unwrap()), None);
        });
    }

    #[test]
    fn restoring_the_last_window_drops_a_kept_one() {
        with_file("drop", |file| {
            let mut states = WindowStates::load_in(file);
            states.keep("main", window("a.md")).unwrap();
            assert_eq!(title(&states.take(false).unwrap()), Some("a.md"));
            assert_eq!(title(&states.take(true).unwrap()), None);
        });
    }
}
