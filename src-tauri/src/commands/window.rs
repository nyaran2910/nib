use crate::core::config::expand_tilde;
use crate::core::window_state::WindowState;
use crate::state::{AppState, InheritedPanelLayout, WindowLaunchTarget};
use std::path::PathBuf;
#[cfg(all(desktop, not(target_os = "windows")))]
use tauri::Emitter;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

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
            // The page paints in the theme it will have: a new web view can report the light
            // scheme for a moment, and controls with transitions then fade from white
            let resolved = if bg.0 < 0x80 { "dark" } else { "light" };
            builder = builder.initialization_script(format!("window.__NIB_THEME__ = \"{resolved}\";"));
        }
    }

    #[cfg(desktop)]
    if let (Some(sx), Some(sy)) = (screen_x, screen_y) {
        if sx.is_finite() && sy.is_finite() {
            builder = builder.position((sx - 180.0).max(20.0), (sy - 30.0).max(20.0));
        }
    }

    #[cfg(target_os = "windows")]
    {
        builder = builder.decorations(false);
    }

    #[cfg(target_os = "macos")]
    {
        // AppKit orders a focused window to the front during construction. Do not
        // make it key twice: the explicit focus after build activates it on the
        // current Space once the new WebViewWindow exists.
        builder = builder
            .focused(false)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let window = builder
        .build()
        .map_err(|e| format!("Failed to create window: {e}"))?;
    // The window is made on the Space in front, so bringing it forward activates Nib there
    // instead of switching to a Space where another Nib window is
    #[cfg(desktop)]
    let _ = window.set_focus();
    #[cfg(mobile)]
    let _ = window;

    Ok(label)
}

#[tauri::command]
pub fn get_window_launch_target(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> WindowLaunchTarget {
    let label = window.label().to_string();
    if let Ok(mut taken) = state.main_target_taken.lock() {
        *taken = true;
    }
    if let Ok(targets) = state.window_targets.lock() {
        if let Some(target) = targets.get(&label) {
            return target.clone();
        }
    }

    // Fallback to the vault opened last, then global default_directory from config.toml
    let vault_dir = crate::core::vault_ops::load_state()
        .current()
        .and_then(|v| v.vault_path.clone())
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

#[cfg(all(desktop, not(target_os = "windows")))]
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

/// Opens files and folders from Finder, `open -a Nib`, or the `nib` command: a folder becomes a
/// window's root; a note opens in a window rooted at its folder. While the first window has not
/// started yet, the first path goes to it instead of a new window.
#[cfg(desktop)]
pub fn open_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    let state = app.state::<AppState>();
    for path in paths {
        let resolved = path.canonicalize().unwrap_or(path);
        let target = if resolved.is_dir() {
            WindowLaunchTarget {
                root_dir: Some(resolved.to_string_lossy().to_string()),
                from_command_line: true,
                ..Default::default()
            }
        } else {
            WindowLaunchTarget {
                root_dir: resolved.parent().map(|p| p.to_string_lossy().to_string()),
                file_path: Some(resolved.to_string_lossy().to_string()),
                from_command_line: true,
                ..Default::default()
            }
        };
        let main_waiting = state.main_target_taken.lock().map(|t| !*t).unwrap_or(false)
            && app.get_webview_window("main").is_some();
        if main_waiting {
            if let Ok(mut targets) = state.window_targets.lock() {
                if !targets.contains_key("main") {
                    targets.insert("main".to_string(), target);
                    continue;
                }
            }
        }
        let _ = spawn_window_with_options(app, &state, target, None, None);
    }
}

/// Links the `nib` command line into `~/.local/bin`. Returns the link.
#[tauri::command]
pub fn install_cli() -> Result<String, String> {
    #[cfg(desktop)]
    return crate::cli::install_link("~/.local/bin").map(|p| p.to_string_lossy().to_string());
    #[cfg(mobile)]
    Err("The command line is for the desktop app.".to_string())
}

/// Windows report the commands they know, for `nib commands`.
#[tauri::command]
pub fn report_commands(commands: Vec<serde_json::Value>) {
    #[cfg(desktop)]
    {
        let list: Vec<crate::control::CommandInfo> =
            commands.into_iter().filter_map(|c| serde_json::from_value(c).ok()).collect();
        if let Ok(mut all) = crate::control::COMMANDS.lock() {
            *all = list;
        }
    }
    #[cfg(mobile)]
    let _ = commands;
}

/// Whether Nib opens Markdown files, and which app does.
#[tauri::command]
pub fn markdown_default_app() -> (bool, Option<String>) {
    #[cfg(target_os = "macos")]
    return crate::default_app::markdown_default_app();
    #[cfg(not(target_os = "macos"))]
    (false, None)
}

#[tauri::command]
pub fn make_nib_default_for_markdown() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return crate::default_app::make_nib_default_for_markdown();
    #[cfg(not(target_os = "macos"))]
    Err("Set the default app for .md files in the system settings.".to_string())
}
