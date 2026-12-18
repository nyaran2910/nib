//! The macOS menu bar, in the language chosen in Settings.

use crate::commands::window::{emit_to_focused_window, spawn_window};
use crate::state::AppState;
use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Manager, Wry};

/// Item ID, English, Japanese. The IDs are forwarded to the window in front as `menu:<id>`.
const ITEMS: &[(&str, &str, &str)] = &[
    ("new-note", "New Note", "新規ノート"),
    ("new-window", "New Window", "新規ウィンドウ"),
    ("open-note", "Open Note…", "ノートを開く…"),
    ("open-folder", "Open Folder…", "フォルダを開く…"),
    ("open-vault", "Open Vault…", "保管庫を開く…"),
    ("shortcuts", "Keyboard Shortcuts", "キーボードショートカット"),
    ("save", "Save", "保存"),
    ("settings", "Settings…", "設定…"),
    ("command-palette", "Command Palette…", "コマンドパレット…"),
    ("search-omni", "Search…", "検索…"),
    ("search-files", "Find File…", "ファイルを検索…"),
    ("search-content", "Search in Notes…", "本文を検索…"),
    ("search-tags", "Search by Tag…", "タグを検索…"),
    ("toggle-sidebar", "Toggle Left Side Panel", "左パネルの表示/非表示"),
    ("toggle-vim", "Toggle Vim Mode", "Vimモードの切り替え"),
    ("toggle-render", "Cycle Render Mode", "表示モードの切り替え"),
];

/// Sets the menu bar. Keys are left out on purpose: they are configurable and handled in the
/// window, so a menu shortcut would run the same command twice.
pub fn set_menu(app: &AppHandle, language: &str) -> tauri::Result<()> {
    app.set_menu(build(app, language == "ja")?)?;
    Ok(())
}

fn build(app: &AppHandle, ja: bool) -> tauri::Result<Menu<Wry>> {
    let text = |en: &'static str, japanese: &'static str| if ja { japanese } else { en };
    let item = |id: &str| -> tauri::Result<MenuItem<Wry>> {
        let (id, en, japanese) = ITEMS
            .iter()
            .find(|(known, ..)| *known == id)
            .expect("menu item is listed in ITEMS");
        MenuItemBuilder::with_id(*id, text(en, japanese)).build(app)
    };

    let app_menu = SubmenuBuilder::new(app, "Nib")
        .item(&PredefinedMenuItem::about(app, Some(text("About Nib", "Nibについて")), None)?)
        .separator()
        .item(&item("settings")?)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some(text("Services", "サービス")))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some(text("Hide Nib", "Nibを隠す")))?)
        .item(&PredefinedMenuItem::hide_others(app, Some(text("Hide Others", "ほかを隠す")))?)
        .item(&PredefinedMenuItem::show_all(app, Some(text("Show All", "すべてを表示")))?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some(text("Quit Nib", "Nibを終了")))?)
        .build()?;

    let file_menu = SubmenuBuilder::new(app, text("File", "ファイル"))
        .item(&item("new-note")?)
        .item(&item("new-window")?)
        .separator()
        .item(&item("open-note")?)
        .item(&item("open-folder")?)
        .item(&item("open-vault")?)
        .separator()
        .item(&item("save")?)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, text("Edit", "編集"))
        .item(&PredefinedMenuItem::undo(app, Some(text("Undo", "取り消す")))?)
        .item(&PredefinedMenuItem::redo(app, Some(text("Redo", "やり直す")))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(text("Cut", "カット")))?)
        .item(&PredefinedMenuItem::copy(app, Some(text("Copy", "コピー")))?)
        .item(&PredefinedMenuItem::paste(app, Some(text("Paste", "ペースト")))?)
        .item(&PredefinedMenuItem::select_all(app, Some(text("Select All", "すべてを選択")))?)
        .build()?;

    let search_menu = SubmenuBuilder::new(app, text("Search", "検索"))
        .item(&item("search-omni")?)
        .item(&item("search-files")?)
        .item(&item("search-content")?)
        .item(&item("search-tags")?)
        .separator()
        .item(&item("command-palette")?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, text("View", "表示"))
        .item(&item("toggle-sidebar")?)
        .item(&item("toggle-vim")?)
        .item(&item("toggle-render")?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(
            app,
            Some(text("Enter Full Screen", "フルスクリーンにする")),
        )?)
        .build()?;

    let window_menu = SubmenuBuilder::new(app, text("Window", "ウィンドウ"))
        .item(&PredefinedMenuItem::minimize(app, Some(text("Minimize", "しまう")))?)
        .item(&PredefinedMenuItem::maximize(app, Some(text("Zoom", "拡大/縮小")))?)
        .build()?;

    let help_menu = SubmenuBuilder::new(app, text("Help", "ヘルプ"))
        .item(&item("shortcuts")?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[&app_menu, &file_menu, &edit_menu, &search_menu, &view_menu, &window_menu, &help_menu])
        .build()
}

pub fn handle_event(app: &AppHandle, id: &str) {
    if id == "new-window" {
        let _ = spawn_window(app, &app.state::<AppState>(), None, None);
    } else if ITEMS.iter().any(|(known, ..)| *known == id) {
        emit_to_focused_window(app, &format!("menu:{id}"));
    }
}
