//! The C functions `src-tauri/ios/NibIntents.swift` calls for Shortcuts; the work is in
//! `core/intents.rs`.

use std::ffi::{c_char, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter};

static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Runs one JSON request and returns the JSON reply, to be freed with `nib_intent_free`.
///
/// # Safety
/// `request` is null or a NUL-terminated string.
#[no_mangle]
pub unsafe extern "C" fn nib_intent(request: *const c_char) -> *mut c_char {
    let request = if request.is_null() {
        String::new()
    } else {
        CStr::from_ptr(request).to_string_lossy().into_owned()
    };
    let (reply, queued) = catch_unwind(AssertUnwindSafe(|| crate::core::intents::handle(&request)))
        .unwrap_or_else(|_| (r#"{"error":"Nib failed.","code":"io"}"#.to_string(), false));
    // Before the window is up, it takes the queue once it has loaded
    if queued {
        if let Some(app) = APP.get() {
            let _ = app.emit("intents:pending", ());
        }
    }
    CString::new(reply).unwrap_or_default().into_raw()
}

/// # Safety
/// `reply` is null or came from `nib_intent`, and is freed only once.
#[no_mangle]
pub unsafe extern "C" fn nib_intent_free(reply: *mut c_char) {
    if !reply.is_null() {
        drop(CString::from_raw(reply));
    }
}
