//! The `nib` command line. The app's own executable runs it when it is started with arguments
//! (`nib vault list`, `nib note search …`, `nib mcp`); without arguments it starts the app.
//! Link it onto the PATH with `nib install` or the command palette's "Install Command Line Tool".
//!
//! Everything a person does to vaults, sync, notes, settings and keys in the app can be done
//! here. Window commands go to the running app over its control channel (`control.rs`).

pub mod mcp;

use crate::control::{control_file, ControlInfo};
use crate::core::config::{
    expand_tilde, global_config_file, load_effective_config, load_storage_credentials,
    save_global_config, save_storage_credentials, KeyOverride, VaultSyncState,
};
use crate::core::notes::NoteStore;
use crate::core::vault_ops::{self, SettingsPatch, SetupParams, REPO_HAS_FILES};
use crate::providers::storage::parse_r2_address;
use clap::{Args, Parser, Subcommand};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Parser)]
#[command(name = "nib", version, about = "Nib notes from the command line", long_about = None)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
    /// Folders or notes to open in Nib
    paths: Vec<PathBuf>,
}

#[derive(Subcommand)]
enum Command {
    /// Open folders or notes in Nib (a note opens in a window rooted at its folder)
    Open { paths: Vec<PathBuf> },
    /// Open a new window, optionally rooted at a folder
    #[command(alias = "window")]
    NewWindow { path: Option<PathBuf> },
    /// Run a command of the front window by its ID (see `nib commands`)
    Run { command: String },
    /// List the commands the app knows, with their keys
    Commands {
        #[arg(long)]
        json: bool,
    },
    /// Vaults: list, add, change, remove, open
    #[command(subcommand)]
    Vault(VaultCmd),
    /// Sync a vault now (default: the vault of this folder, else the current one)
    Sync {
        vault: Option<String>,
        #[arg(short, long)]
        message: Option<String>,
    },
    /// Whether another device changed an R2 vault since the last sync
    Check { vault: Option<String> },
    /// Save an R2 vault's history to its GitHub repository
    History {
        vault: Option<String>,
        /// Only when the periodic history is due
        #[arg(long)]
        if_due: bool,
        #[arg(short, long)]
        message: Option<String>,
    },
    /// Read, write, search and organise notes
    #[command(subcommand)]
    Note(NoteCmd),
    /// Serve MCP over stdio, or get connection details for the hosted server
    Mcp {
        /// Show the remote MCP URL for this vault
        #[arg(long, conflicts_with_all = ["dir", "local", "copy_key"])]
        url: bool,
        /// Copy the owner login key to the Mac clipboard without printing it
        #[arg(long, conflicts_with_all = ["dir", "local"])]
        copy_key: bool,
        #[command(flatten)]
        target: Target,
    },
    /// Print the folder containing custom theme JSON files
    ThemesDir,
    /// Browse, install and manage plugins for a folder.
    Plugin {
        #[command(subcommand)]
        action: PluginAction,
    },
    /// Settings in ~/.config/nib/config.toml
    #[command(subcommand)]
    Config(ConfigCmd),
    /// Keyboard shortcuts
    #[command(subcommand)]
    Keys(KeysCmd),
    /// Keys and tokens kept on this device
    #[command(subcommand)]
    Creds(CredsCmd),
    /// Make Nib the default app for Markdown files (macOS)
    DefaultApp,
    /// Put `nib` on the PATH (a link to this executable)
    Install {
        /// Folder to put the link in
        #[arg(long, default_value = "~/.local/bin")]
        dir: String,
    },
    /// Read an R2 S3 API URL into account ID, endpoint and bucket
    R2Url { url: String },
}

#[derive(Subcommand)]
enum PluginAction {
    Browse,
    /// Allow only the exact hash shown by plugin list
    Enable { id: String, #[arg(long)] hash: String, #[arg(long, default_value = ".")] dir: PathBuf },
    Disable { id: String, #[arg(long, default_value = ".")] dir: PathBuf },
    Install { id: String, #[arg(long, default_value = ".")] dir: PathBuf },
    List { #[arg(long, default_value = ".")] dir: PathBuf },
    Remove { id: String, #[arg(long, default_value = ".")] dir: PathBuf },
}

#[derive(Args, Clone, Default)]
struct Target {
    /// Vault by name, ID or folder (default: the vault of this folder, else the current vault)
    #[arg(long)]
    vault: Option<String>,
    /// A folder that is not a vault
    #[arg(long, conflicts_with = "vault")]
    dir: Option<PathBuf>,
    /// Use the vault's local folder even when it syncs with R2
    #[arg(long)]
    local: bool,
}

#[derive(Args, Default)]
struct SetupArgs {
    /// local | github | r2 | icloud
    #[arg(long)]
    mode: Option<String>,
    #[arg(long)]
    name: Option<String>,
    /// The vault's folder on this device
    #[arg(long)]
    path: Option<String>,
    /// GitHub vault: owner/repo or URL
    #[arg(long)]
    repo: Option<String>,
    #[arg(long)]
    branch: Option<String>,
    /// GitHub token (stored in credentials.json)
    #[arg(long)]
    token: Option<String>,
    /// R2 S3 API URL (https://<account>.r2.cloudflarestorage.com/<bucket>)
    #[arg(long)]
    r2_url: Option<String>,
    #[arg(long)]
    account_id: Option<String>,
    #[arg(long)]
    bucket: Option<String>,
    #[arg(long)]
    endpoint: Option<String>,
    #[arg(long)]
    prefix: Option<String>,
    #[arg(long)]
    access_key: Option<String>,
    #[arg(long)]
    secret_key: Option<String>,
    /// R2 history in GitHub: off | periodic | manual
    #[arg(long)]
    history: Option<String>,
    #[arg(long)]
    history_repo: Option<String>,
    #[arg(long)]
    history_branch: Option<String>,
    /// The history repository has notes: make them the vault's starting point
    #[arg(long)]
    start_from_history: bool,
    /// Minutes between full syncs while the vault is open
    #[arg(long)]
    interval: Option<u32>,
}

#[derive(Subcommand)]
enum VaultCmd {
    /// List vaults
    List {
        #[arg(long)]
        json: bool,
    },
    /// Show a vault's settings
    Show { vault: Option<String> },
    /// Add a vault
    Add(SetupArgs),
    /// Change a vault's connection (mode, repository, bucket, folder)
    Reconfigure {
        vault: String,
        #[command(flatten)]
        args: SetupArgs,
    },
    /// Change a vault's sync settings
    Set {
        vault: String,
        #[arg(long)]
        name: Option<String>,
        /// Minutes between full syncs (0: never on a timer)
        #[arg(long)]
        interval: Option<u32>,
        #[arg(long)]
        sync_on_startup: Option<bool>,
        #[arg(long)]
        commit_message: Option<String>,
        #[arg(long)]
        branch: Option<String>,
        #[arg(long)]
        token: Option<String>,
        /// R2: seconds between checks for other devices' changes
        #[arg(long)]
        poll: Option<u32>,
        /// R2: seconds after typing stops before an edit is sent
        #[arg(long)]
        push_delay: Option<u32>,
        /// merge | copy
        #[arg(long)]
        conflicts: Option<String>,
        /// off | periodic | manual
        #[arg(long)]
        history: Option<String>,
        /// Minutes between checks whether the history is due
        #[arg(long)]
        history_check: Option<u32>,
        /// Hours between history commits
        #[arg(long)]
        history_every: Option<u32>,
        #[arg(long)]
        history_message: Option<String>,
    },
    /// Remove a vault from Nib (its notes stay in the folder, R2 and GitHub)
    Remove { vault: String },
    /// Open a vault in a window
    Open { vault: String },
    /// Make a vault the current one
    Use { vault: String },
    /// Print a setup code that sets up the vault on another device (it contains the keys)
    Code { vault: String },
    /// Import a vault setup code from stdin (not a command-line argument)
    ImportCode {
        /// Override the vault name
        #[arg(long)]
        name: Option<String>,
        /// Local vault folder on this device
        #[arg(long)]
        path: Option<String>,
        /// If R2 is empty, allow replacing it and the local folder from GitHub history
        #[arg(long)]
        start_from_history: bool,
    },
}

#[derive(Subcommand)]
enum NoteCmd {
    /// List notes
    List {
        folder: Option<String>,
        #[command(flatten)]
        target: Target,
    },
    /// Print a note
    Read {
        path: String,
        #[command(flatten)]
        target: Target,
    },
    /// Replace a note's text (from TEXT or stdin)
    Write {
        path: String,
        text: Option<String>,
        #[command(flatten)]
        target: Target,
    },
    /// Add text at the end of a note
    Append {
        path: String,
        text: Option<String>,
        #[command(flatten)]
        target: Target,
    },
    /// Create a note (fails if it exists)
    Create {
        path: String,
        text: Option<String>,
        #[command(flatten)]
        target: Target,
    },
    /// Move or rename a note and update links to it
    Move {
        from: String,
        to: String,
        #[command(flatten)]
        target: Target,
    },
    /// Move a note to the vault's .trash
    Delete {
        path: String,
        #[command(flatten)]
        target: Target,
    },
    /// Search notes
    Search {
        query: String,
        #[arg(long, default_value = "all")]
        mode: String,
        #[command(flatten)]
        target: Target,
    },
    /// List tags
    Tags {
        #[command(flatten)]
        target: Target,
    },
    /// Set (`--set key=value`) or remove (`--remove key`) properties
    Props {
        path: String,
        #[arg(long = "set")]
        set: Vec<String>,
        #[arg(long = "remove")]
        remove: Vec<String>,
        #[command(flatten)]
        target: Target,
    },
}

#[derive(Subcommand)]
enum ConfigCmd {
    /// Where the settings file is
    Path,
    /// Print a setting (dotted, e.g. editor.vim_mode) or all settings
    Get { key: Option<String> },
    /// Change a setting as TOML (e.g. nib config set editor.list_indent_width 2.0)
    Set { key: String, value: String },
    /// Remove a setting so its default applies
    Unset { key: String },
}

#[derive(Subcommand)]
enum KeysCmd {
    /// Commands and their keys
    List {
        #[arg(long)]
        json: bool,
    },
    /// Bind keys to a command, e.g. `nib keys set nib:shortcuts Mod-/`
    Set {
        command: String,
        keys: Vec<String>,
        /// Only in a panel: center | left | right | bottom
        #[arg(long)]
        panel: Option<String>,
        /// Only in a container kind, e.g. editor or explorer
        #[arg(long)]
        container: Option<String>,
    },
    /// Remove a command's keys
    Unset {
        command: String,
        #[arg(long)]
        panel: Option<String>,
        #[arg(long)]
        container: Option<String>,
    },
    /// Give a command its default keys back
    Reset {
        command: String,
        #[arg(long)]
        panel: Option<String>,
        #[arg(long)]
        container: Option<String>,
    },
    /// Use a key preset: hybrid | vim | emacs
    Preset { name: String },
}

#[derive(Subcommand)]
enum CredsCmd {
    /// Which keys are stored
    Status {
        #[arg(long)]
        vault: Option<String>,
    },
    /// Store R2 keys (for one vault with --vault)
    R2 {
        #[arg(long)]
        access_key: String,
        #[arg(long)]
        secret_key: String,
        #[arg(long)]
        vault: Option<String>,
    },
    /// Store a GitHub token (for one vault with --vault)
    Github {
        token: String,
        #[arg(long)]
        vault: Option<String>,
    },
    /// Forget the shared R2 keys
    ClearR2,
    /// Forget GitHub tokens (of one vault with --vault)
    ClearGithub {
        #[arg(long)]
        vault: Option<String>,
    },
}

/// Runs the command line when the executable was started with arguments meant for it. `None`
/// means: start the app.
pub fn maybe_run() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    let first = args.get(1)?;
    if first == "--gui" || first.starts_with("-psn") || first.starts_with("-NS") || first.starts_with("-Apple") {
        return None;
    }
    let cli = Cli::parse();
    let code = match run(cli) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("nib: {e}");
            1
        }
    };
    Some(code)
}

fn rt() -> Result<tokio::runtime::Runtime, String> {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().map_err(|e| e.to_string())
}

fn print_json(v: &Value) {
    println!("{}", serde_json::to_string_pretty(v).unwrap_or_default());
}

// ---------------------------------------------------------------------------
// The running app
// ---------------------------------------------------------------------------

/// Sends a request to the running app. `Ok(None)` when it is not running.
fn ask_app(mut req: Value) -> Result<Option<Value>, String> {
    let Ok(raw) = std::fs::read(control_file()) else { return Ok(None) };
    let Ok(info) = serde_json::from_slice::<ControlInfo>(&raw) else { return Ok(None) };
    let addr = format!("127.0.0.1:{}", info.port);
    let Ok(mut stream) = TcpStream::connect_timeout(&addr.parse().map_err(|e| format!("{e}"))?, Duration::from_millis(800)) else {
        return Ok(None);
    };
    req["token"] = Value::String(info.token);
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    stream.write_all(format!("{req}\n").as_bytes()).map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).map_err(|e| e.to_string())?;
    let reply: Value = serde_json::from_str(&line).map_err(|e| format!("The app answered: {e}"))?;
    if reply.get("ok").and_then(Value::as_bool) == Some(false) {
        return Err(reply.get("error").and_then(Value::as_str).unwrap_or("The app refused").to_string());
    }
    Ok(Some(reply))
}

/// Tells a running app that vaults or settings changed (nothing to do when it is not running).
fn notify_app(op: &str) {
    let _ = ask_app(json!({ "op": op }));
}

/// Starts the app with `paths` to open.
fn launch_app(paths: &[PathBuf]) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    let bundle = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf);
    let mut cmd = if let (Some(bundle), true) = (bundle, cfg!(target_os = "macos")) {
        let mut c = std::process::Command::new("open");
        c.arg("-a").arg(bundle).arg("--args").arg("--gui");
        c
    } else {
        let mut c = std::process::Command::new(&exe);
        c.arg("--gui");
        c
    };
    cmd.args(paths);
    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    cmd.spawn().map_err(|e| format!("Failed to start Nib: {e}"))?;
    Ok(())
}

fn open_in_app(paths: Vec<PathBuf>) -> Result<(), String> {
    let abs: Vec<PathBuf> = paths
        .into_iter()
        .map(|p| {
            let p = expand_tilde(&p.to_string_lossy());
            std::path::absolute(&p).unwrap_or(p)
        })
        .collect();
    for p in &abs {
        if !p.exists() {
            return Err(format!("{} does not exist", p.display()));
        }
    }
    let strs: Vec<String> = abs.iter().map(|p| p.to_string_lossy().to_string()).collect();
    match ask_app(json!({ "op": "open", "paths": strs }))? {
        Some(_) => Ok(()),
        None => launch_app(&abs),
    }
}

// ---------------------------------------------------------------------------
// Vaults
// ---------------------------------------------------------------------------

/// The vault a command means: named, else the one rooted at (or containing) this folder, else
/// the current one.
fn resolve_vault(key: Option<&str>) -> Result<VaultSyncState, String> {
    let state = vault_ops::load_state();
    if let Some(k) = key {
        return vault_ops::find_vault(&state, k).ok_or_else(|| format!("No vault called “{k}”. See `nib vault list`."));
    }
    if let Ok(cwd) = std::env::current_dir() {
        if let Some(v) = state.vault_for_dir(&cwd) {
            return Ok(v.clone());
        }
        if let Some(v) = state.vaults.iter().find(|v| v.dir().is_some_and(|d| vault_ops::is_within(&cwd, &d))) {
            return Ok(v.clone());
        }
    }
    state.current().cloned().ok_or_else(|| "There is no vault yet. Add one with `nib vault add`.".to_string())
}

fn store_for(target: &Target) -> Result<NoteStore, String> {
    if let Some(dir) = &target.dir {
        let d = expand_tilde(&dir.to_string_lossy());
        let d = std::path::absolute(&d).unwrap_or(d);
        let vault = vault_ops::vault_for_root(&d.to_string_lossy());
        return Ok(NoteStore::local(d, vault));
    }
    let vault = resolve_vault(target.vault.as_deref())?;
    if vault.mode == "r2" && !target.local {
        return Ok(NoteStore::r2(vault_ops::r2_provider(&vault)?, vault));
    }
    let dir = vault.dir().ok_or("The vault has no folder.")?;
    Ok(NoteStore::local(dir, Some(vault)))
}

fn vault_summary(v: &VaultSyncState, current: Option<&str>) -> Value {
    json!({
        "id": v.id,
        "name": v.name,
        "current": current == Some(v.id.as_str()),
        "mode": v.mode,
        "path": v.vault_path,
        "github_repo": v.github_repo,
        "r2_bucket": v.r2_bucket,
        "r2_prefix": v.r2_prefix,
        "history": v.history_mode,
        "history_repo": v.r2_github_repo,
        "last_synced_at": v.last_synced_at,
        "history_last_at": v.history_last_at,
    })
}

fn setup_params(a: SetupArgs, vault_id: Option<String>, mode_default: Option<String>) -> Result<SetupParams, String> {
    let mut p = SetupParams {
        vault_id,
        name: a.name,
        mode: a.mode.or(mode_default).ok_or("--mode is required (local, github, r2 or icloud)")?,
        vault_path: a.path,
        github_repo: a.repo,
        github_branch: a.branch,
        github_token: a.token,
        r2_account_id: a.account_id,
        r2_bucket: a.bucket,
        r2_endpoint: a.endpoint,
        r2_prefix: a.prefix,
        r2_access_key_id: a.access_key,
        r2_secret_access_key: a.secret_key,
        history_mode: a.history,
        history_repo: a.history_repo,
        history_branch: a.history_branch,
        start_from_history: a.start_from_history,
        sync_interval_min: a.interval,
        ..Default::default()
    };
    if let Some(url) = a.r2_url {
        let parsed = parse_r2_address(&url).ok_or("--r2-url is not an R2 S3 API URL")?;
        p.r2_account_id = p.r2_account_id.or(parsed.account_id);
        p.r2_endpoint = p.r2_endpoint.or(parsed.endpoint);
        p.r2_bucket = p.r2_bucket.or(parsed.bucket);
    }
    Ok(p)
}

fn run_setup(p: SetupParams) -> Result<(), String> {
    let out = rt()?.block_on(vault_ops::setup_vault(p));
    notify_app("state-changed");
    match out {
        Ok(o) => {
            print_json(&json!({
                "vault": vault_summary(&o.vault, Some(o.vault.id.as_str())),
                "sync": o.sync_result.map(|r| r.message),
                "started_from_history_files": o.seeded_from_history,
            }));
            Ok(())
        }
        Err(e) if e == REPO_HAS_FILES => Err(
            "The history repository already has notes. Add --start-from-history to make them the vault's starting point: \
             the vault folder and R2 are replaced with them."
                .to_string(),
        ),
        Err(e) => Err(e),
    }
}

fn vault_cmd(cmd: VaultCmd) -> Result<(), String> {
    match cmd {
        VaultCmd::List { json: as_json } => {
            let state = vault_ops::load_state();
            if as_json {
                print_json(&Value::Array(state.vaults.iter().map(|v| vault_summary(v, state.current_vault.as_deref())).collect()));
            } else if state.vaults.is_empty() {
                println!("No vaults. Add one with `nib vault add --mode r2 …`.");
            } else {
                for v in &state.vaults {
                    let mark = if state.current_vault.as_deref() == Some(v.id.as_str()) { "*" } else { " " };
                    println!("{mark} {:<20} {:<7} {}  ({})", v.name, v.mode, v.vault_path.as_deref().unwrap_or(""), v.id);
                }
            }
            Ok(())
        }
        VaultCmd::Show { vault } => {
            let v = resolve_vault(vault.as_deref())?;
            let mut out = serde_json::to_value(&v).map_err(|e| e.to_string())?;
            if let Some(o) = out.as_object_mut() {
                o.remove("synced_blobs");
                let creds = crate::core::config::credentials_status(&vault_ops::vault_credentials(&v.id));
                o.insert("credentials".into(), serde_json::to_value(creds).unwrap_or_default());
            }
            print_json(&out);
            Ok(())
        }
        VaultCmd::Add(a) => run_setup(setup_params(a, None, None)?),
        VaultCmd::ImportCode { name, path, start_from_history } => {
            // Bounded input; do not print the key-bearing text or put it in shell history.
            let mut text = String::new();
            std::io::stdin().take(128 * 1024).read_to_string(&mut text)
                .map_err(|_| "Could not read setup code from stdin.")?;
            let c = crate::core::vault_setup_code::VaultSetupCode::decode(&text)?;
            run_setup(SetupParams {
                name: name.or(c.name),
                mode: c.mode,
                vault_path: path,
                github_repo: c.github_repo,
                github_branch: c.github_branch,
                r2_account_id: c.r2_account_id,
                r2_endpoint: c.r2_endpoint,
                r2_bucket: c.r2_bucket,
                r2_prefix: c.r2_prefix,
                history_mode: c.history_mode,
                history_repo: c.history_repo,
                history_branch: c.history_branch,
                history_every_hours: c.history_every_hours,
                r2_access_key_id: c.r2_access_key_id,
                r2_secret_access_key: c.r2_secret_access_key,
                github_token: c.github_token,
                start_from_history,
                ..Default::default()
            })
        }

        VaultCmd::Reconfigure { vault, args } => {
            let v = resolve_vault(Some(&vault))?;
            run_setup(setup_params(args, Some(v.id), Some(v.mode))?)
        }
        VaultCmd::Set {
            vault, name, interval, sync_on_startup, commit_message, branch, token, poll, push_delay,
            conflicts, history, history_check, history_every, history_message,
        } => {
            let v = resolve_vault(Some(&vault))?;
            let updated = vault_ops::update_settings(
                &v.id,
                SettingsPatch {
                    name,
                    sync_interval_min: interval,
                    sync_on_startup,
                    commit_message_template: commit_message,
                    github_branch: branch,
                    github_token: token,
                    r2_poll_sec: poll,
                    r2_push_delay_sec: push_delay,
                    conflict_mode: conflicts,
                    history_mode: history,
                    history_check_min: history_check,
                    history_every_hours: history_every,
                    history_commit_template: history_message,
                },
            )?;
            notify_app("state-changed");
            print_json(&vault_summary(&updated, None));
            Ok(())
        }
        VaultCmd::Remove { vault } => {
            let v = resolve_vault(Some(&vault))?;
            vault_ops::remove_vault(&v.id)?;
            notify_app("state-changed");
            println!("Removed “{}”. Its notes are still in {}.", v.name, v.vault_path.unwrap_or_default());
            Ok(())
        }
        VaultCmd::Open { vault } => {
            let v = resolve_vault(Some(&vault))?;
            vault_ops::set_current_vault(&v.id)?;
            open_in_app(vec![v.dir().ok_or("The vault has no folder.")?])
        }
        VaultCmd::Code { vault } => {
            let v = resolve_vault(Some(&vault))?;
            println!("{}", vault_ops::setup_code(&v.id)?);
            Ok(())
        }
        VaultCmd::Use { vault } => {
            let v = resolve_vault(Some(&vault))?;
            vault_ops::set_current_vault(&v.id)?;
            notify_app("state-changed");
            println!("Current vault: {}", v.name);
            Ok(())
        }
    }
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

fn read_text(text: Option<String>) -> Result<String, String> {
    match text {
        Some(t) => Ok(t),
        None => {
            let mut buf = String::new();
            std::io::stdin().read_to_string(&mut buf).map_err(|e| e.to_string())?;
            Ok(buf)
        }
    }
}

fn note_cmd(cmd: NoteCmd) -> Result<(), String> {
    let runtime = rt()?;
    let call = |target: &Target, tool: &str, args: Value| -> Result<Value, String> {
        let server = mcp::Server::new(store_for(target)?);
        runtime.block_on(server.call(tool, &args))
    };
    match cmd {
        NoteCmd::List { folder, target } => {
            let out = call(&target, "list_notes", json!({ "folder": folder, "limit": 100000 }))?;
            for n in out["notes"].as_array().into_iter().flatten() {
                println!("{}", n["path"].as_str().unwrap_or(""));
            }
        }
        NoteCmd::Read { path, target } => {
            let out = call(&target, "fetch", json!({ "path": path, "backlinks": false }))?;
            print!("{}", out["content"].as_str().unwrap_or(""));
        }
        NoteCmd::Write { path, text, target } => {
            let text = read_text(text)?;
            let store = store_for(&target)?;
            let rel = crate::core::notes::note_rel(&path)?;
            runtime.block_on(store.write(&rel, &text, None))?;
            println!("{rel}");
        }
        NoteCmd::Append { path, text, target } => {
            let text = read_text(text)?;
            let out = call(&target, "update_note", json!({ "path": path, "mode": "append", "content": text }))?;
            println!("{}", out["updated"].as_str().unwrap_or(""));
        }
        NoteCmd::Create { path, text, target } => {
            let text = text.unwrap_or_default();
            let out = call(&target, "create_note", json!({ "path": path, "content": text }))?;
            println!("{}", out["created"].as_str().unwrap_or(""));
        }
        NoteCmd::Move { from, to, target } => print_json(&call(&target, "move_note", json!({ "from": from, "to": to }))?),
        NoteCmd::Delete { path, target } => print_json(&call(&target, "delete_note", json!({ "path": path }))?),
        NoteCmd::Search { query, mode, target } => {
            let out = call(&target, "search", json!({ "query": query, "mode": mode, "limit": 50 }))?;
            for r in out["results"].as_array().into_iter().flatten() {
                println!("{}  —  {}", r["path"].as_str().unwrap_or(""), r["title"].as_str().unwrap_or(""));
                for m in r["matches"].as_array().into_iter().flatten() {
                    println!("    {}: {}", m["line"], m["text"].as_str().unwrap_or(""));
                }
            }
        }
        NoteCmd::Tags { target } => {
            let out = call(&target, "list_tags", json!({}))?;
            for t in out["tags"].as_array().into_iter().flatten() {
                println!("{:>4}  #{}", t["notes"], t["tag"].as_str().unwrap_or(""));
            }
        }
        NoteCmd::Props { path, set, remove, target } => {
            let mut map = serde_json::Map::new();
            for pair in set {
                let (k, v) = pair.split_once('=').ok_or(format!("--set takes key=value, not “{pair}”"))?;
                let value = serde_json::from_str::<Value>(v).unwrap_or(Value::String(v.to_string()));
                map.insert(k.trim().to_string(), value);
            }
            print_json(&call(&target, "update_properties", json!({ "path": path, "set": map, "remove": remove }))?);
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Settings and keys
// ---------------------------------------------------------------------------

fn config_cmd(cmd: ConfigCmd) -> Result<(), String> {
    let path = global_config_file();
    match cmd {
        ConfigCmd::Path => println!("{}", path.display()),
        ConfigCmd::Get { key } => {
            let cfg = load_effective_config(None)?;
            let all = serde_json::to_value(&cfg).map_err(|e| e.to_string())?;
            let value = match key.as_deref() {
                None => all,
                Some(k) => k
                    .split('.')
                    .try_fold(&all, |v, part| v.get(part))
                    .cloned()
                    .ok_or(format!("No setting “{k}”"))?,
            };
            match value {
                Value::String(s) => println!("{s}"),
                other => print_json(&other),
            }
        }
        ConfigCmd::Set { key, value } => {
            edit_config(&key, Some(&value))?;
            println!("{key} = {value}");
        }
        ConfigCmd::Unset { key } => {
            edit_config(&key, None)?;
            println!("{key} reset");
        }
    }
    Ok(())
}

/// Changes one setting in config.toml, keeping the rest of the file as written.
fn edit_config(key: &str, value: Option<&str>) -> Result<(), String> {
    let path = global_config_file();
    let raw = std::fs::read_to_string(&path).unwrap_or_default();
    let mut doc: toml_edit::DocumentMut = raw.parse().map_err(|e| format!("config.toml: {e}"))?;
    let parts: Vec<&str> = key.split('.').filter(|p| !p.is_empty()).collect();
    let (last, parents) = parts.split_last().ok_or("A setting name is required")?;
    let mut table = doc.as_table_mut();
    for p in parents {
        if !table.contains_key(p) {
            table.insert(p, toml_edit::Item::Table(toml_edit::Table::new()));
        }
        table = table[p].as_table_mut().ok_or(format!("{p} is not a group of settings"))?;
    }
    match value {
        Some(v) => {
            let parsed: toml_edit::Value = v.parse().unwrap_or_else(|_| toml_edit::Value::from(v));
            table.insert(last, toml_edit::Item::Value(parsed));
        }
        None => {
            table.remove(last);
        }
    }
    let text = doc.to_string();
    // Refuse what the app could not read
    toml::from_str::<crate::core::config::AppConfig>(&text).map_err(|e| format!("Not a valid setting: {e}"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    notify_app("config-changed");
    Ok(())
}

fn scope_bindings<'a>(
    cfg: &'a mut crate::core::config::AppConfig,
    panel: &Option<String>,
    container: &Option<String>,
) -> &'a mut std::collections::BTreeMap<String, KeyOverride> {
    if let Some(p) = panel {
        &mut cfg.keymap.panels.entry(p.clone()).or_default().bindings
    } else if let Some(c) = container {
        &mut cfg.keymap.containers.entry(c.clone()).or_default().bindings
    } else {
        &mut cfg.keymap.bindings
    }
}

fn keys_cmd(cmd: KeysCmd) -> Result<(), String> {
    let mut cfg = load_effective_config(None)?;
    match cmd {
        KeysCmd::List { json: as_json } => {
            let from_app = ask_app(json!({ "op": "commands" })).ok().flatten();
            let list = from_app.as_ref().and_then(|r| r.get("commands")).cloned().unwrap_or(Value::Array(Vec::new()));
            if as_json {
                print_json(&json!({ "commands": list, "overrides": cfg.keymap }));
                return Ok(());
            }
            if list.as_array().is_some_and(|a| !a.is_empty()) {
                for c in list.as_array().into_iter().flatten() {
                    let keys: Vec<&str> = c["keys"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    println!("{:<34} {:<28} {}", c["id"].as_str().unwrap_or(""), keys.join(", "), c["title"].as_str().unwrap_or(""));
                }
            } else {
                println!("(Open Nib to list every command with its default keys.) Changed keys:");
                for (id, o) in &cfg.keymap.bindings {
                    println!("{:<34} {}", id, o.keys.join(", "));
                }
            }
            return Ok(());
        }
        KeysCmd::Set { command, keys, panel, container } => {
            scope_bindings(&mut cfg, &panel, &container).insert(command.clone(), KeyOverride { keys: keys.clone() });
            println!("{command}: {}", keys.join(", "));
        }
        KeysCmd::Unset { command, panel, container } => {
            scope_bindings(&mut cfg, &panel, &container).insert(command.clone(), KeyOverride { keys: Vec::new() });
            println!("{command}: no keys");
        }
        KeysCmd::Reset { command, panel, container } => {
            scope_bindings(&mut cfg, &panel, &container).remove(&command);
            println!("{command}: default keys");
        }
        KeysCmd::Preset { name } => {
            if !matches!(name.as_str(), "hybrid" | "vim" | "emacs") {
                return Err("Presets are hybrid, vim and emacs".to_string());
            }
            cfg.keymap.preset = name.clone();
            println!("Preset: {name}");
        }
    }
    save_global_config(&cfg)?;
    notify_app("config-changed");
    Ok(())
}

fn creds_cmd(cmd: CredsCmd) -> Result<(), String> {
    match cmd {
        CredsCmd::Status { vault } => {
            let creds = match vault {
                Some(k) => vault_ops::vault_credentials(&resolve_vault(Some(&k))?.id),
                None => load_storage_credentials(),
            };
            print_json(&serde_json::to_value(crate::core::config::credentials_status(&creds)).unwrap_or_default());
        }
        CredsCmd::R2 { access_key, secret_key, vault } => match vault {
            Some(k) => vault_ops::save_vault_credentials(&resolve_vault(Some(&k))?.id, Some(&access_key), Some(&secret_key), None)?,
            None => {
                let mut c = load_storage_credentials();
                c.r2_access_key_id = Some(access_key);
                c.r2_secret_access_key = Some(secret_key);
                save_storage_credentials(&c)?;
            }
        },
        CredsCmd::Github { token, vault } => match vault {
            Some(k) => vault_ops::save_vault_credentials(&resolve_vault(Some(&k))?.id, None, None, Some(&token))?,
            None => {
                let mut c = load_storage_credentials();
                c.github_token = Some(token);
                save_storage_credentials(&c)?;
            }
        },
        CredsCmd::ClearR2 => {
            let mut c = load_storage_credentials();
            c.r2_access_key_id = None;
            c.r2_secret_access_key = None;
            save_storage_credentials(&c)?;
        }
        CredsCmd::ClearGithub { vault } => match vault {
            Some(k) => vault_ops::clear_vault_github_token(&resolve_vault(Some(&k))?.id)?,
            None => {
                let mut c = load_storage_credentials();
                c.github_token = None;
                for v in c.vaults.values_mut() {
                    v.github_token = None;
                }
                save_storage_credentials(&c)?;
            }
        },
    }
    notify_app("state-changed");
    Ok(())
}

/// Links `nib` in `dir` to this executable.
pub fn install_link(dir: &str) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe = exe.canonicalize().unwrap_or(exe);
    let dir = expand_tilde(dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create {}: {e}", dir.display()))?;
    let link = dir.join(if cfg!(windows) { "nib.exe" } else { "nib" });
    if link.exists() || link.symlink_metadata().is_ok() {
        std::fs::remove_file(&link).map_err(|e| format!("Failed to replace {}: {e}", link.display()))?;
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(&exe, &link).map_err(|e| format!("Failed to link {}: {e}", link.display()))?;
    #[cfg(windows)]
    std::fs::copy(&exe, &link).map_err(|e| format!("Failed to copy to {}: {e}", link.display()))?;
    Ok(link)
}

fn run(cli: Cli) -> Result<(), String> {
    let Some(cmd) = cli.command else {
        if cli.paths.is_empty() {
            return launch_app(&[]);
        }
        return open_in_app(cli.paths);
    };
    match cmd {
        Command::Open { paths } => open_in_app(if paths.is_empty() { vec![PathBuf::from(".")] } else { paths }),
        Command::NewWindow { path } => {
            let root = path.map(|p| {
                let p = expand_tilde(&p.to_string_lossy());
                std::path::absolute(&p).unwrap_or(p).to_string_lossy().to_string()
            });
            match ask_app(json!({ "op": "new-window", "path": root }))? {
                Some(_) => Ok(()),
                None => launch_app(&root.map(PathBuf::from).into_iter().collect::<Vec<_>>()),
            }
        }
        Command::Run { command } => {
            ask_app(json!({ "op": "run", "command": command }))?.ok_or("Nib is not running.")?;
            Ok(())
        }
        Command::Commands { json: as_json } => {
            let reply = ask_app(json!({ "op": "commands" }))?.ok_or("Nib is not running; open it to list its commands.")?;
            let list = reply["commands"].as_array().cloned().unwrap_or_default();
            if as_json {
                print_json(&Value::Array(list));
            } else {
                for c in list {
                    let keys: Vec<&str> = c["keys"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    println!("{:<34} {:<24} {}", c["id"].as_str().unwrap_or(""), keys.join(", "), c["title"].as_str().unwrap_or(""));
                }
            }
            Ok(())
        }
        Command::Vault(c) => vault_cmd(c),
        Command::Sync { vault, message } => {
            let v = resolve_vault(vault.as_deref())?;
            let res = rt()?.block_on(vault_ops::sync_vault(&v.id, message.as_deref()));
            notify_app("state-changed");
            let res = res?;
            println!("{}: {}", v.name, res.message);
            for c in &res.conflicts {
                println!("  conflict copy kept for {c}");
            }
            for m in &res.merged {
                println!("  merged {m}");
            }
            Ok(())
        }
        Command::Check { vault } => {
            let v = resolve_vault(vault.as_deref())?;
            let changed = rt()?.block_on(vault_ops::remote_has_changes(&v.id))?;
            println!("{}", if changed { "changed" } else { "unchanged" });
            Ok(())
        }
        Command::History { vault, if_due, message } => {
            let v = resolve_vault(vault.as_deref())?;
            let res = rt()?.block_on(vault_ops::save_history(&v.id, if_due, message.as_deref()));
            notify_app("state-changed");
            match res? {
                None => println!("Not due yet."),
                Some(h) if h.added_or_changed + h.deleted == 0 => println!("Nothing changed since the last history commit."),
                Some(h) => println!(
                    "Saved {} changed and {} deleted files as {}",
                    h.added_or_changed,
                    h.deleted,
                    h.sha.as_deref().unwrap_or("").chars().take(7).collect::<String>()
                ),
            }
            Ok(())
        }
        Command::Note(c) => note_cmd(c),
        Command::Mcp { target, url, copy_key } => {
            if url || copy_key {
                let v = resolve_vault(target.vault.as_deref())?;
                let endpoint = crate::core::remote_mcp::endpoint(&v, copy_key)?;
                if copy_key { println!("Key copied. Paste only on the Nib authorization page."); }
                else { println!("{endpoint}"); }
                Ok(())
            } else {
                mcp::serve(store_for(&target)?)
            }
        }
        Command::ThemesDir => {
            let dir = crate::core::config::global_config_dir().join("themes");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            println!("{}", dir.display());
            Ok(())
        }
        Command::Plugin { action } => {
            use crate::core::{community, plugins};
            let remove = matches!(&action, PluginAction::Remove { .. });
            let changed = !matches!(&action, PluginAction::List { .. } | PluginAction::Browse);
            match action {
                PluginAction::Browse => {
                    for entry in rt()?.block_on(community::catalog())? {
                        let m = entry.manifest;
                        println!("{} {} {} {:?}", m.id, m.version, m.name, m.permissions);
                    }
                }
                PluginAction::List { dir } => {
                    for p in plugins::list(&dir) {
                        println!("{} {} {:?}", p.id, p.hash, p.manifest.map(|m| m.permissions).unwrap_or_default());
                    }
                }
                PluginAction::Install { id, dir } => rt()?.block_on(community::install(&dir, &id, None))?,
                PluginAction::Enable { id, dir, hash } => {
                    plugins::load(&dir, &id, &hash)?;
                    let key = dir.canonicalize().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
                    vault_ops::mutate_state(|s| { s.allowed_plugins.entry(key).or_default().insert(id,hash); })?;
                }
                PluginAction::Disable { id, dir } | PluginAction::Remove { id, dir } => {
                    let key = dir.canonicalize().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
                    vault_ops::mutate_state(|s| { s.allowed_plugins.entry(key).or_default().remove(&id); })?;
                    if remove { plugins::remove(&dir, &id)?; }
                }
            }
            if changed { notify_app("plugins-changed"); }
            Ok(())
        }
        Command::Config(c) => config_cmd(c),
        Command::Keys(c) => keys_cmd(c),
        Command::Creds(c) => creds_cmd(c),
        Command::DefaultApp => {
            #[cfg(target_os = "macos")]
            {
                crate::default_app::make_default()?;
                println!("Nib now opens Markdown files.");
                Ok(())
            }
            #[cfg(not(target_os = "macos"))]
            Err("Set the default app for .md files in the system settings.".to_string())
        }
        Command::Install { dir } => {
            let link = install_link(&dir)?;
            println!("Linked {}", link.display());
            let on_path = std::env::var("PATH")
                .unwrap_or_default()
                .split(':')
                .any(|p| Path::new(p) == link.parent().unwrap_or(Path::new("")));
            if !on_path {
                println!("Add {} to PATH to run `nib` anywhere.", link.parent().map(|p| p.display().to_string()).unwrap_or_default());
            }
            Ok(())
        }
        Command::R2Url { url } => {
            print_json(&serde_json::to_value(parse_r2_address(&url).ok_or("Not an R2 S3 API URL")?).unwrap_or_default());
            Ok(())
        }
    }
}
