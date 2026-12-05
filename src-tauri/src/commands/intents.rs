use crate::core::intents::{take_pending, WindowRequest};

/// What Shortcuts asked of the window since it last looked (see `core/intents.rs`).
#[tauri::command]
pub fn take_intents() -> Vec<WindowRequest> {
    take_pending()
}
