//! AppleScript on macOS: `tell application "Nib" to make new window`. The terms are in
//! `Nib.sdef`; Cocoa Scripting runs `make` through the class below, found by its name.

use crate::commands::window::spawn_window;
use crate::state::AppState;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, ClassType};
use objc2_foundation::NSScriptCommand;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

define_class!(
    // SAFETY: NSScriptCommand asks nothing of subclasses, and this one adds no state or Drop.
    #[unsafe(super(NSScriptCommand))]
    #[name = "NibMakeCommand"]
    struct MakeCommand;

    impl MakeCommand {
        /// Only windows can be made, so the class the script names is not looked at.
        #[unsafe(method_id(performDefaultImplementation))]
        fn perform(&self) -> Option<Retained<AnyObject>> {
            if let Some(app) = APP.get().cloned() {
                // Off the Apple Event, which arrives on the main thread the window is built on
                std::thread::spawn(move || {
                    let _ = spawn_window(&app, &app.state::<AppState>(), None, None);
                });
            }
            None
        }
    }
);

pub fn install(app: &AppHandle) {
    let _ = APP.set(app.clone());
    // Registers the class before any script asks for it
    let _ = MakeCommand::class();
}
