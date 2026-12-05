mod commands;
mod core;
#[cfg(target_os = "ios")]
mod ios_chrome;
#[cfg(target_os = "ios")]
mod ios_keyboard;
#[cfg(desktop)]
mod menu;
mod providers;
mod state;

use state::{AppState, WindowLaunchTarget};
use std::path::PathBuf;
use tauri::Manager;

fn resolve_cli_launch_target() -> Option<WindowLaunchTarget> {
    let arg = std::env::args().nth(1)?;
    if arg.starts_with('-') {
        return None;
    }
    let path = PathBuf::from(&arg);
    let resolved = path.canonicalize().unwrap_or(path);
    if resolved.is_dir() {
        Some(WindowLaunchTarget {
            root_dir: Some(resolved.to_string_lossy().to_string()),
            file_path: None,
            ..Default::default()
        })
    } else if resolved.is_file() {
        let root_dir = resolved
            .parent()
            .map(|p| p.to_string_lossy().to_string());
        Some(WindowLaunchTarget {
            root_dir,
            file_path: Some(resolved.to_string_lossy().to_string()),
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
            if let Some(window) = app.get_webview_window("main") {
                ios_keyboard::install(&window)?;
                ios_chrome::install(&window)?;
            }

            #[cfg(desktop)]
            {
                // The window asks for its own language as soon as it knows it
                menu::set_menu(app.handle(), "en")?;
                app.on_menu_event(|app, event| menu::handle_event(app, event.id().as_ref()));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<AppState>();
                let label = window.label().to_string();
                let ring_size = state
                    .config
                    .read()
                    .map(|c| c.session.ring_buffer_size)
                    .unwrap_or(8);
                if let Ok(mut mgr) = state.sessions.lock() {
                    if let Some(rec) = mgr.remove_live_window(&label) {
                        if rec.kind == "named" {
                            let _ = mgr.save_named(rec);
                        } else {
                            let _ = mgr.save_ephemeral(rec, ring_size);
                        }
                    }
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
        })
        .invoke_handler(tauri::generate_handler![
            commands::link::open_url,
            commands::storage::encode_webp,
            commands::plugins::list_plugins,
            commands::plugins::list_included_plugins,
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
            commands::sessions::list_sessions,
            commands::sessions::get_last_session,
            commands::sessions::sync_live_session,
            commands::sessions::save_session_snapshot,
            commands::sessions::delete_session,
            commands::storage::get_storage_credentials_status,
            commands::storage::save_r2_credentials,
            commands::storage::clear_r2_credentials,
            commands::storage::upload_pasted_image,
            commands::storage::read_image_data_url,
            commands::storage::list_trashed_images,
            commands::storage::purge_expired_trash,
            commands::sync::get_vault_info,
            commands::sync::setup_vault,
            commands::sync::update_vault_sync_settings,
            commands::sync::clear_github_token,
            commands::sync::sync_vault_now,
            commands::sync::switch_branch,
            commands::git::git_status,
            commands::git::git_history,
            commands::git::git_commit_files,
            commands::git::git_compare,
            commands::git::git_discard,
            commands::git::git_branches,
            commands::window::open_new_window,
            commands::window::get_window_launch_target,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nib")
        .run(|app_handle, event| match event {
            tauri::RunEvent::Exit => {
                let state = app_handle.state::<AppState>();
                let ring_size = state
                    .config
                    .read()
                    .map(|c| c.session.ring_buffer_size)
                    .unwrap_or(8);
                if let Ok(mut mgr) = state.sessions.lock() {
                    mgr.flush_live_on_exit(ring_size);
                };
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
