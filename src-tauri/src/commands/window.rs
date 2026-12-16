use crate::core::config::expand_tilde;
use crate::core::window_state::WindowState;
use crate::state::{AppState, InheritedPanelLayout, WindowLaunchTarget};
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(desktop)]
pub(crate) fn resolve_window_theme_and_bg(
    app: &AppHandle,
    state: &AppState,
) -> (Option<tauri::Theme>, Option<tauri::window::Color>) {
    let pref = state
        .config
        .read()
        .ok()
        .map(|c| c.appearance.theme.clone())
        .unwrap_or_else(|| "system".to_string());
    match pref.as_str() {
        "dark" => (
            Some(tauri::Theme::Dark),
            Some(tauri::window::Color(0x1e, 0x1e, 0x20, 0xff)),
        ),
        "light" => (
            Some(tauri::Theme::Light),
            Some(tauri::window::Color(0xff, 0xff, 0xff, 0xff)),
        ),
        _ => {
            let detected = app
                .get_webview_window("main")
                .or_else(|| app.webview_windows().into_values().next())
                .and_then(|w| w.theme().ok());
            let bg = match detected {
                Some(tauri::Theme::Dark) => Some(tauri::window::Color(0x1e, 0x1e, 0x20, 0xff)),
                Some(tauri::Theme::Light) => Some(tauri::window::Color(0xff, 0xff, 0xff, 0xff)),
                _ => None,
            };
            (None, bg)
        }
    }
}

/// Opens a brand-new independent full Nib window (inheriting panel layout when provided).
/// Multiple windows share the same Rust `AppState` (watchers, search index, config).
#[tauri::command]
pub fn open_new_window(
    app: AppHandle,
    state: State<'_, AppState>,
    root_dir: Option<String>,
    file_path: Option<String>,
    draft_title: Option<String>,
    draft_content: Option<String>,
    inherited_layout: Option<InheritedPanelLayout>,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
) -> Result<String, String> {
    spawn_window_with_options(
        &app,
        &state,
        WindowLaunchTarget {
            root_dir,
            file_path,
            draft_title,
            draft_content,
            inherited_layout,
            from_command_line: false,
        },
        screen_x,
        screen_y,
    )
}

#[cfg_attr(mobile, allow(dead_code))]
pub fn spawn_window(
    app: &AppHandle,
    state: &AppState,
    root_dir: Option<String>,
    file_path: Option<String>,
) -> Result<String, String> {
    spawn_window_with_options(
        app,
        state,
        WindowLaunchTarget {
            root_dir,
            file_path,
            ..Default::default()
        },
        None,
        None,
    )
}

pub fn spawn_window_with_options(
    app: &AppHandle,
    state: &AppState,
    mut target: WindowLaunchTarget,
    #[allow(unused_variables)] screen_x: Option<f64>,
    #[allow(unused_variables)] screen_y: Option<f64>,
) -> Result<String, String> {
    let label = format!("nib-win-{}", uuid::Uuid::new_v4().simple());

    // If only a single .md file is given, derive its parent folder as the sidebar root
    target.root_dir = target.root_dir.or_else(|| {
        target
            .file_path
            .as_deref()
            .and_then(|fp| PathBuf::from(fp).parent().map(|p| p.to_string_lossy().to_string()))
    });

    if let Ok(mut targets) = state.window_targets.lock() {
        targets.insert(label.clone(), target);
    }

    #[cfg_attr(not(any(desktop, target_os = "macos")), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Nib")
        .inner_size(1120.0, 760.0)
        .min_inner_size(640.0, 420.0);

    #[cfg(desktop)]
    {
        let (theme, bg) = resolve_window_theme_and_bg(app, &state);
        builder = builder.theme(theme);
        if let Some(bg) = bg {
            builder = builder.background_color(bg);
        }
    }

    #[cfg(desktop)]
    if let (Some(sx), Some(sy)) = (screen_x, screen_y) {
        if sx.is_finite() && sy.is_finite() {
            builder = builder.position((sx - 180.0).max(20.0), (sy - 30.0).max(20.0));
        }
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    builder
        .build()
        .map_err(|e| format!("Failed to create window: {e}"))?;

    Ok(label)
}

#[tauri::command]
pub fn get_window_launch_target(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> WindowLaunchTarget {
    let label = window.label().to_string();
    if let Ok(targets) = state.window_targets.lock() {
        if let Some(target) = targets.get(&label) {
            return target.clone();
        }
    }

    // Fallback to device-local vault path first, then global default_directory from config.toml
    let vault_dir = state
        .local_state
        .read()
        .ok()
        .and_then(|s| s.vault.vault_path.clone())
        .filter(|s| !s.trim().is_empty())
        .map(|raw| expand_tilde(&raw).to_string_lossy().to_string());

    let default_dir = vault_dir.or_else(|| {
        state
            .config
            .read()
            .ok()
            .and_then(|c| c.default_directory.clone())
            .map(|raw| expand_tilde(&raw).to_string_lossy().to_string())
    });

    WindowLaunchTarget {
        root_dir: default_dir,
        file_path: None,
        ..Default::default()
    }
}

#[cfg_attr(mobile, allow(dead_code))]
pub fn emit_to_focused_window(app: &AppHandle, event: &str) {
    for (_label, win) in app.webview_windows() {
        if win.is_focused().unwrap_or(false) {
            let _ = win.emit(event, ());
            return;
        }
    }
    if let Some((_, win)) = app.webview_windows().into_iter().next() {
        let _ = win.emit(event, ());
    }
}

/// The window's current folder, panels and tabs, saved when it closes.
#[tauri::command]
pub fn update_window_state(
    window: WebviewWindow,
    state: State<'_, AppState>,
    window_state: WindowState,
) -> Result<(), String> {
    state
        .windows
        .lock()
        .map_err(|_| "Window state lock poisoned".to_string())?
        .update(window.label(), window_state);
    Ok(())
}

/// Close Window: the next new window opens with this one when Settings ask for it.
#[tauri::command]
pub fn keep_window_state(
    window: WebviewWindow,
    state: State<'_, AppState>,
    window_state: WindowState,
) -> Result<(), String> {
    state
        .windows
        .lock()
        .map_err(|_| "Window state lock poisoned".to_string())?
        .keep(window.label(), window_state)
}

/// The window a new window brings back, once: only one closed with Close Window, or the last closed.
#[tauri::command]
pub fn take_window_state(
    state: State<'_, AppState>,
    only_kept: bool,
) -> Result<Option<WindowState>, String> {
    state
        .windows
        .lock()
        .map_err(|_| "Window state lock poisoned".to_string())?
        .take(only_kept)
}
