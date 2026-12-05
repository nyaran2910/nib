use tauri::AppHandle;

/// Opens a web address or another app's link. Files go through `open_in_default_app`.
#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let scheme = url.split_once(':').map(|(scheme, _)| scheme.to_ascii_lowercase());
    let allowed = scheme.is_some_and(|scheme| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b))
            && !matches!(scheme.as_str(), "file" | "javascript" | "data" | "about" | "tauri" | "asset" | "ipc")
    });
    if !allowed {
        return Err(format!("This link cannot be opened: {url}"));
    }
    open(&app, &url)
}

#[cfg(target_os = "ios")]
fn open(app: &AppHandle, url: &str) -> Result<(), String> {
    use block2::Block;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSDictionary, NSString, NSURL};

    let url = url.to_string();
    app.run_on_main_thread(move || unsafe {
        let Some(url) = NSURL::URLWithString(&NSString::from_str(&url)) else { return };
        let application: Retained<AnyObject> =
            msg_send![class!(UIApplication), sharedApplication];
        let options = NSDictionary::<NSString, AnyObject>::new();
        let done: Option<&Block<dyn Fn(Bool)>> = None;
        let _: () = msg_send![&*application, openURL: &*url, options: &*options, completionHandler: done];
    })
    .map_err(|e| format!("This link cannot be opened: {e}"))
}

#[cfg(target_os = "macos")]
fn open(_app: &AppHandle, url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("This link cannot be opened: {e}"))
}

#[cfg(not(any(target_os = "ios", target_os = "macos")))]
fn open(_app: &AppHandle, url: &str) -> Result<(), String> {
    Err(format!("This link cannot be opened: {url}"))
}
