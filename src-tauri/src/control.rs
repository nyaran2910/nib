//! A local channel through which the `nib` command line asks the running app to open windows,
//! run commands and pick up changed settings.
//!
//! The app listens on 127.0.0.1 at a random port and writes the port with a random token to
//! `<state>/control.json` (readable only by the user). Each connection sends one JSON line with
//! the token and gets one JSON line back.

use crate::commands::window::{open_paths, spawn_window};
use crate::core::config::local_state_dir;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ControlInfo {
    pub port: u16,
    pub token: String,
    pub pid: u32,
}

pub fn control_file() -> PathBuf {
    local_state_dir().join("control.json")
}

/// A command the windows know, as reported by them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandInfo {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub keys: Vec<String>,
}

pub static COMMANDS: Mutex<Vec<CommandInfo>> = Mutex::new(Vec::new());


pub fn start(app: &AppHandle) {
    let Ok(listener) = TcpListener::bind("127.0.0.1:0") else { return };
    let Ok(addr) = listener.local_addr() else { return };
    let token = uuid::Uuid::new_v4().simple().to_string();
    let info = ControlInfo { port: addr.port(), token: token.clone(), pid: std::process::id() };
    let path = control_file();
    let _ = std::fs::create_dir_all(local_state_dir());
    if std::fs::write(&path, serde_json::to_vec(&info).unwrap_or_default()).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            let token = token.clone();
            std::thread::spawn(move || {
                let _ = serve(&app, &token, stream);
            });
        }
    });
}

/// Removes the control file when the app quits, if it is still ours.
pub fn stop() {
    let path = control_file();
    let ours = std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<ControlInfo>(&b).ok())
        .is_some_and(|i| i.pid == std::process::id());
    if ours {
        let _ = std::fs::remove_file(path);
    }
}

fn serve(app: &AppHandle, token: &str, stream: TcpStream) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let reply = match serde_json::from_str::<Value>(&line) {
        Ok(req) if req.get("token").and_then(Value::as_str) == Some(token) => handle(app, &req),
        Ok(_) => json!({ "ok": false, "error": "Wrong token" }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    };
    let mut out = stream;
    out.write_all(reply.to_string().as_bytes())?;
    out.write_all(b"\n")
}

fn front_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let windows = app.webview_windows();
    let focused_label = app
        .state::<AppState>()
        .windows
        .lock()
        .ok()
        .and_then(|w| w.focused_label());
    focused_label
        .and_then(|l| windows.get(&l).cloned())
        .or_else(|| windows.values().find(|w| w.is_focused().unwrap_or(false)).cloned())
        .or_else(|| windows.values().next().cloned())
}

fn handle(app: &AppHandle, req: &Value) -> Value {
    let op = req.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "ping" => json!({ "ok": true, "version": env!("CARGO_PKG_VERSION"), "pid": std::process::id() }),
        "new-window" => {
            let root = req.get("path").and_then(Value::as_str).map(str::to_string);
            let app2 = app.clone();
            std::thread::spawn(move || {
                let state = app2.state::<AppState>();
                let _ = spawn_window(&app2, &state, root, None);
            });
            json!({ "ok": true })
        }
        "open" => {
            let paths: Vec<PathBuf> = req
                .get("paths")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(PathBuf::from).collect())
                .unwrap_or_default();
            let app2 = app.clone();
            std::thread::spawn(move || open_paths(&app2, paths));
            json!({ "ok": true })
        }
        "run" => {
            let Some(command) = req.get("command").and_then(Value::as_str) else {
                return json!({ "ok": false, "error": "No command given" });
            };
            let known = COMMANDS.lock().map(|c| c.is_empty() || c.iter().any(|x| x.id == command)).unwrap_or(true);
            if !known {
                return json!({ "ok": false, "error": format!("Unknown command: {command}. See `nib commands`.") });
            }
            match front_window(app) {
                Some(w) => {
                    let _ = w.set_focus();
                    let _ = w.emit("control:run", json!({ "command": command }));
                    json!({ "ok": true, "window": w.label() })
                }
                None => json!({ "ok": false, "error": "No Nib window is open" }),
            }
        }
        "commands" => {
            let list = COMMANDS.lock().map(|c| c.clone()).unwrap_or_default();
            json!({ "ok": true, "commands": list })
        }
        "windows" => {
            let targets = app.state::<AppState>().window_targets.lock().map(|t| t.clone()).unwrap_or_default();
            let list: Vec<Value> = app
                .webview_windows()
                .keys()
                .map(|label| json!({ "label": label, "root": targets.get(label).and_then(|t| t.root_dir.clone()) }))
                .collect();
            json!({ "ok": true, "windows": list })
        }
        "plugins-changed" => {
            crate::commands::sync::announce(app, &app.state::<AppState>());
            let _ = app.emit("plugins:updated", ());
            json!({ "ok": true })
        }
        "state-changed" => {
            crate::commands::sync::announce(app, &app.state::<AppState>());
            json!({ "ok": true })
        }
        "config-changed" => {
            if let Ok(cfg) = crate::core::config::load_effective_config(None) {
                if let Ok(mut guard) = app.state::<AppState>().config.write() {
                    *guard = cfg.clone();
                }
                let _ = app.emit("config:updated", cfg);
            }
            json!({ "ok": true })
        }
        other => json!({ "ok": false, "error": format!("Unknown request: {other}") }),
    }
}
