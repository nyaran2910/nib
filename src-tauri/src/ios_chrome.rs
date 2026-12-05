//! Turns off the blur iOS puts over the top of a scroll view. It is meant for pages scrolling under
//! a system bar; here it smeared the top of the side panels.

use objc2::msg_send;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool};
use objc2::sel;
use tauri::WebviewWindow;

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        let Some(webview) = platform.inner().cast::<AnyObject>().as_ref() else {
            return;
        };
        let scroll_view: Option<Retained<AnyObject>> = msg_send![webview, scrollView];
        let Some(scroll_view) = scroll_view else { return };
        // iOS 26 and later
        let known: Bool = msg_send![&*scroll_view, respondsToSelector: sel!(topEdgeEffect)];
        if known.as_bool() {
            for effect in [
                msg_send![&*scroll_view, topEdgeEffect],
                msg_send![&*scroll_view, bottomEdgeEffect],
            ] {
                let effect: Option<Retained<AnyObject>> = effect;
                if let Some(effect) = effect {
                    let _: () = msg_send![&*effect, setHidden: true];
                }
            }
        }
    })
}
