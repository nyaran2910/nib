#[cfg(desktop)]
pub mod cli;
mod commands;
#[cfg(desktop)]
mod control;
mod core;
#[cfg(target_os = "macos")]
mod default_app;
#[cfg(desktop)]
mod remote_watch;
#[cfg(target_os = "ios")]
mod ios_chrome;
#[cfg(target_os = "ios")]
mod ios_intents;
#[cfg(target_os = "ios")]
mod ios_keyboard;
#[cfg(all(desktop, not(target_os = "windows")))]
mod menu;
mod providers;
#[cfg(target_os = "macos")]
mod scripting;
mod state;

use state::{AppState, WindowLaunchTarget};
use std::path::PathBuf;
use tauri::Manager;

fn resolve_cli_launch_target() -> Option<WindowLaunchTarget> {
    // `nib` starts the app as `--gui <path>` (see cli::launch_app)
    let arg = std::env::args().skip(1).find(|a| !a.starts_with('-'))?;
    let path = PathBuf::from(&arg);
    let resolved = path.canonicalize().unwrap_or(path);
    if resolved.is_dir() {
        Some(WindowLaunchTarget {
            root_dir: Some(resolved.to_string_lossy().to_string()),
            file_path: None,
            from_command_line: true,
            ..Default::default()
        })
    } else if resolved.is_file() {
        let root_dir = resolved
            .parent()
            .map(|p| p.to_string_lossy().to_string());
        Some(WindowLaunchTarget {
            root_dir,
            file_path: Some(resolved.to_string_lossy().to_string()),
            from_command_line: true,
            ..Default::default()
        })
    } else {
        None
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .setup(|app| {
            // Seed main window launch target from CLI argument (`nib <dir_or_file>`)
            if let Some(target) = resolve_cli_launch_target() {
                let state = app.state::<AppState>();
                if let Ok(mut targets) = state.window_targets.lock() {
                    targets.insert("main".to_string(), target);
                };
            }

            #[cfg(target_os = "ios")]
            ios_intents::install(app.handle());
            #[cfg(target_os = "ios")]
            if let Some(window) = app.get_webview_window("main") {
                ios_keyboard::install(&window)?;
                ios_chrome::install(&window)?;
            }

            #[cfg(desktop)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    let state = app.state::<AppState>();
                    let (theme, bg) = commands::window::resolve_window_theme_and_bg(app.handle(), &state);
                    let _ = window.set_theme(theme);
                    let _ = window.set_background_color(bg);
                }
            }
            #[cfg(all(desktop, not(target_os = "windows")))]
            {
                // The window asks for its own language as soon as it knows it.
                // On Windows a native menu takes up an extra row in every window.
                // Nib's commands and configurable shortcuts live in the webview.
                menu::set_menu(app.handle(), "en")?;
                app.on_menu_event(|app, event| menu::handle_event(app, event.id().as_ref()));
            }
            #[cfg(target_os = "macos")]
            scripting::install(app.handle());
            #[cfg(desktop)]
            control::start(app.handle());
            #[cfg(desktop)]
            remote_watch::start(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Focused(true) => {
                if let Ok(mut windows) = window.state::<AppState>().windows.lock() {
                    windows.focused(window.label());
                }
            }
            tauri::WindowEvent::Destroyed => {
                let state = window.state::<AppState>();
                let label = window.label().to_string();
                if let Ok(mut windows) = state.windows.lock() {
                    let _ = windows.closed(&label);
                };
                let removed = state
                    .window_targets
                    .lock()
                    .ok()
                    .and_then(|mut map| map.remove(&label));
                if let Some(target) = removed {
                    if let Some(dir) = target.root_dir {
                        if let Ok(mut watchers) = state.watchers.lock() {
                            watchers.unwatch(std::path::Path::new(&dir));
                        }
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::link::open_url,
            commands::storage::encode_webp,
            commands::plugins::list_plugins,
            commands::plugins::list_included_plugins,
            commands::plugins::community_plugins,
            commands::plugins::install_community_plugin,
            commands::config::custom_themes,
            commands::plugins::add_included_plugin,
            commands::plugins::remove_plugin,
            commands::plugins::allow_plugin,
            commands::plugins::read_plugin,
            commands::plugins::read_plugin_data,
            commands::plugins::write_plugin_data,
            commands::plugins::list_notes,
            commands::fs::read_directory_tree,
            commands::fs::refresh_directory_tree,
            commands::fs::suggest_directories,
            commands::fs::unwatch_directory,
            commands::fs::read_note,
            commands::fs::write_note,
            commands::fs::reread_note,
            commands::fs::create_note,
            commands::fs::create_folder,
            commands::fs::set_folders_archived,
            commands::fs::rename_path,
            commands::fs::move_paths,
            commands::fs::copy_paths,
            commands::fs::open_in_default_app,
            commands::fs::reveal_in_file_manager,
            commands::fs::delete_note,
            commands::fs::search_notes,
            commands::fs::list_tags,
            commands::config::get_config,
            commands::config::set_menu_language,
            commands::config::save_global_config,
            commands::config::get_config_paths,
            commands::config::get_local_state,
            commands::config::save_local_state,
            commands::storage::get_storage_credentials_status,
            commands::storage::save_r2_credentials,
            commands::storage::clear_r2_credentials,
            commands::storage::upload_pasted_image,
            commands::storage::read_image_data_url,
            commands::storage::list_trashed_images,
            commands::storage::purge_expired_trash,
            commands::storage::test_r2_connection,
            commands::storage::save_vault_storage_settings,
            commands::storage::scan_vault_local_images,
            commands::storage::migrate_local_images_to_r2,
            commands::sync::get_vault_info,
            commands::sync::setup_vault,
            commands::sync::update_vault_settings,
            commands::sync::remove_vault,
            commands::sync::set_current_vault,
            commands::sync::set_onboarding_done,
            commands::sync::clear_github_token,
            commands::sync::sync_vault_now,
            commands::sync::poll_vault,
            commands::sync::save_vault_history,
            commands::sync::switch_branch,
            commands::sync::parse_r2_url,
            commands::sync::list_r2_buckets,
            commands::sync::test_vault_r2,
            commands::sync::vault_setup_code,
            commands::sync::parse_vault_setup_code,
            commands::sync::remote_mcp_endpoint,
            commands::fs::suggest_paths,
            commands::window::install_cli,
            commands::window::report_commands,
            commands::window::markdown_default_app,
            commands::window::make_nib_default_for_markdown,
            commands::git::git_status,
            commands::git::git_history,
            commands::git::git_commit_files,
            commands::git::git_compare,
            commands::git::git_discard,
            commands::git::git_branches,
            commands::window::open_new_window,
            commands::window::get_window_launch_target,
            commands::window::update_window_state,
            commands::window::keep_window_state,
            commands::window::take_window_state,
            commands::intents::take_intents,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nib")
        .run(|app_handle, event| match event {
            // Quitting saves the window in front, not whichever is torn down last
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                if let Ok(mut windows) = app_handle.state::<AppState>().windows.lock() {
                    let _ = windows.quit();
                };
                #[cfg(desktop)]
                control::stop();
            }
            // Finder, `open note.md` and file associations
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                let paths: Vec<PathBuf> = urls.into_iter().filter_map(|u| u.to_file_path().ok()).collect();
                if !paths.is_empty() {
                    let app = app_handle.clone();
                    std::thread::spawn(move || commands::window::open_paths(&app, paths));
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    let state = app_handle.state::<AppState>();
                    let _ = commands::window::spawn_window(app_handle, &state, None, None);
                }
            }
            _ => {}
        });
}
