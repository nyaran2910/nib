//! iOS software keyboard bridge.
//!
//! Left alone, WKWebView reports the keyboard by shrinking `visualViewport` once its animation is
//! over and by scrolling the page to reveal the focused field, so the layout jumps after the fact.
//! Here the webview stops reacting to the keyboard and the frontend receives the final height and
//! duration when the animation starts (`nib:keyboard`, handled in `src/utils/keyboard.ts`).

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, Message};
use objc2_core_foundation::CGRect;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNumber, NSString, NSValue};
use objc2_ui_kit::{
    UIKeyboardAnimationDurationUserInfoKey, UIKeyboardDidChangeFrameNotification,
    UIKeyboardDidShowNotification, UIKeyboardFrameEndUserInfoKey,
    UIKeyboardWillChangeFrameNotification, UIKeyboardWillHideNotification,
    UIKeyboardWillShowNotification,
};
use std::ptr::NonNull;
use tauri::WebviewWindow;

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let target = window.clone();
    window.with_webview(move |platform| {
        let Some(webview) = (unsafe { platform.inner().cast::<AnyObject>().as_ref() }) else {
            return;
        };
        unsafe { observe(webview.retain(), target) };
    })
}

/// Must run on the main thread with a live `WKWebView`.
unsafe fn observe(webview: Retained<AnyObject>, window: WebviewWindow) {
    let center = NSNotificationCenter::defaultCenter();

    for name in [
        UIKeyboardWillShowNotification,
        UIKeyboardDidShowNotification,
        UIKeyboardWillHideNotification,
        UIKeyboardWillChangeFrameNotification,
        UIKeyboardDidChangeFrameNotification,
    ] {
        center.removeObserver_name_object(&webview, Some(name), None);
    }

    let on_change = RcBlock::new(move |note: NonNull<NSNotification>| {
        let note = note.as_ref();
        let hiding = note.name().isEqualToString(UIKeyboardWillHideNotification);
        let height = if hiding {
            0.0
        } else {
            match keyboard_frame(note) {
                Some(frame) => covered_height(&webview, frame),
                None => return,
            }
        };
        let duration_ms = animation_duration(note) * 1000.0;
        let _ = window.eval(format!(
            "window.dispatchEvent(new CustomEvent('nib:keyboard',{{detail:{{height:{height:.1},duration:{duration_ms:.0}}}}}))"
        ));
    });

    for name in [
        UIKeyboardWillChangeFrameNotification,
        UIKeyboardWillHideNotification,
    ] {
        // The app has a single webview for its whole lifetime, so the observer is never removed.
        let token = center.addObserverForName_object_queue_usingBlock(
            Some(name),
            None,
            None,
            &on_change,
        );
        std::mem::forget(token);
    }
}

unsafe fn user_info(note: &NSNotification, key: &NSString) -> Option<Retained<AnyObject>> {
    let info = note.userInfo()?;
    msg_send![&*info, objectForKey: key]
}

unsafe fn keyboard_frame(note: &NSNotification) -> Option<CGRect> {
    let value = user_info(note, UIKeyboardFrameEndUserInfoKey)?
        .downcast::<NSValue>()
        .ok()?;
    Some(msg_send![&*value, CGRectValue])
}

unsafe fn animation_duration(note: &NSNotification) -> f64 {
    user_info(note, UIKeyboardAnimationDurationUserInfoKey)
        .and_then(|value| value.downcast::<NSNumber>().ok())
        .map_or(0.25, |value| value.doubleValue())
}

/// Height of the webview covered by a docked keyboard; floating iPad keyboards cover nothing.
unsafe fn covered_height(webview: &AnyObject, screen_frame: CGRect) -> f64 {
    let bounds: CGRect = msg_send![webview, bounds];
    let no_view: *const AnyObject = std::ptr::null();
    let frame: CGRect = msg_send![webview, convertRect: screen_frame, fromView: no_view];
    let docked = frame.origin.y + frame.size.height >= bounds.size.height - 1.0;
    if docked {
        (bounds.size.height - frame.origin.y).clamp(0.0, bounds.size.height)
    } else {
        0.0
    }
}
