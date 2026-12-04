use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    /// Default directory opened on launch when no CLI path is provided
    pub default_directory: Option<String>,
    /// "empty" (open blank tab) | "last_note" (re-open previous Markdown file)
    pub startup_behavior: String,
    pub editor: EditorConfig,
    pub appearance: AppearanceConfig,
    pub ui: UiVisibilityConfig,
    pub statusbar: StatusBarConfig,
    pub explorer: ExplorerConfig,
    pub properties: PropertiesConfig,
    pub session: SessionConfig,
    /// Maps command IDs (e.g. "nib:save", "nib:search-omni") to key sequences
    pub keybindings: HashMap<String, String>,
    pub storage: StorageConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct EditorConfig {
    pub vim_mode: bool,
    /// "rich" (Obsidian) | "minimal" (render-markdown minimal) | "raw" (source)
    pub render_mode: String,
    /// "relative" (Neovim hybrid) | "absolute" | "off"
    pub line_number_mode: String,
    /// "centered" (readable column) | "full" (Notion full-page)
    pub editor_width: String,
    pub font_family: String,
    pub mono_font_family: String,
    pub font_size: u16,
    pub line_height: f64,
    pub tab_size: u8,
    pub yank_highlight_ms: u64,
    /// Debounced auto-save interval in ms (0 disables auto-save)
    pub auto_save_ms: u64,
    /// Show raw YAML frontmatter (--- ... ---) in the editor body vs Properties container only
    pub show_frontmatter_in_editor: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppearanceConfig {
    /// "system" | "light" | "dark"
    pub theme: String,
    pub sidebar_width: u16,
    /// Pixel delta per panel resize step (e.g. 5px)
    pub panel_resize_step: u16,
    /// Enable UI transitions and animations across desktop & mobile
    pub animations: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct StatusBarItemConfig {
    pub id: String,
    pub visible: bool,
    /// "left" | "center" | "right"
    pub align: String,
}

impl Default for StatusBarItemConfig {
    fn default() -> Self {
        Self {
            id: String::new(),
            visible: true,
            align: "left".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct StatusBarConfig {
    /// "always" | "hover" | "command" | "hidden"
    pub visibility: String,
    pub items: Vec<StatusBarItemConfig>,
}

pub fn default_statusbar_items() -> Vec<StatusBarItemConfig> {
    let mk = |id: &str, align: &str| StatusBarItemConfig {
        id: id.to_string(),
        visible: true,
        align: align.to_string(),
    };
    vec![
        mk("session", "left"),
        mk("folder", "left"),
        mk("sync", "left"),
        mk("vim_mode", "left"),
        mk("cursor", "left"),
        mk("word_count", "right"),
        mk("search", "right"),
        mk("command_palette", "right"),
        mk("new_window", "right"),
        mk("render_mode", "right"),
        mk("vim_toggle", "right"),
        mk("shortcuts", "right"),
        mk("panel_left", "right"),
        mk("panel_bottom", "right"),
        mk("panel_right", "right"),
        mk("settings", "right"),
    ]
}

impl Default for StatusBarConfig {
    fn default() -> Self {
        Self {
            visibility: "always".to_string(),
            items: default_statusbar_items(),
        }
    }
}

/// Fine-grained visibility toggles for every UI chrome element.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct UiVisibilityConfig {
    pub show_topbar: bool,
    pub show_topbar_search: bool,
    pub show_topbar_render_toggle: bool,
    pub show_topbar_vim_toggle: bool,
    pub show_topbar_command_palette: bool,
    pub show_topbar_new_window: bool,
    pub show_topbar_settings: bool,
    pub show_statusbar: bool,
    pub show_sidebar_search: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ExplorerConfig {
    /// "vim" | "emacs" | "standard"
    pub keymap_mode: String,
    /// Show dotfiles (.config, .env, etc.) and manually hidden files/types (snacks.nvim `H`)
    pub show_hidden: bool,
    /// Show .gitignore-matched files & directories (snacks.nvim `I`)
    pub show_ignored: bool,
    /// File extensions hidden by default (lowercase without leading dot, e.g. ["png", "pdf"])
    pub hidden_extensions: Vec<String>,
    /// Specific file/folder paths (relative to vault root or absolute) hidden from Explorer
    pub hidden_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PropertiesConfig {
    /// "vim" (j/k/h/l + i/o/d/Esc) | "standard"
    pub keymap_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SessionConfig {
    /// Auto-save session snapshot interval in minutes (0 = manual + on close/quit only; e.g. 15)
    pub auto_save_interval_min: u32,
    /// Max number of auto-saved ephemeral ring-buffer snapshots kept
    pub ring_buffer_size: usize,
    /// Automatically restore the last saved session on startup
    pub restore_on_startup: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct StorageConfig {
    /// "local_folder" (relative `<note_dir>/images`) | "r2" (Cloudflare R2)
    pub provider: String,
    /// Subdirectory name inside the note's folder when provider == "local_folder"
    pub local_images_dir: String,
    /// Toggle automatic WebP compression on image paste/drop
    pub auto_convert_webp: bool,
    /// WebP quality (1-100) when auto_convert_webp is enabled
    pub webp_quality: u8,
    pub trash_retention_days: u32,
    /// Cloudflare R2 Account ID
    pub r2_account_id: Option<String>,
    pub r2_bucket: Option<String>,
    /// Optional custom S3 endpoint override
    pub r2_endpoint: Option<String>,
    /// Public CDN / r2.dev base URL for embedded Markdown links
    pub r2_public_base_url: Option<String>,
}

/// Sensitive API credentials stored strictly in device-local `~/.local/state/nib/credentials.json`
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct StorageCredentials {
    pub r2_access_key_id: Option<String>,
    pub r2_secret_access_key: Option<String>,
    pub github_token: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageCredentialsStatus {
    pub has_access_key_id: bool,
    pub access_key_id_preview: Option<String>,
    pub has_secret_access_key: bool,
    pub has_github_token: bool,
    pub github_token_preview: Option<String>,
}

/// Optional folder-level override stored at `<folder>/.nib/config.toml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FolderConfigOverride {
    pub editor: Option<EditorConfigOverride>,
    pub appearance: Option<AppearanceConfigOverride>,
    pub keybindings: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EditorConfigOverride {
    pub vim_mode: Option<bool>,
    pub render_mode: Option<String>,
    pub line_number_mode: Option<String>,
    pub editor_width: Option<String>,
    pub font_size: Option<u16>,
    pub line_height: Option<f64>,
    pub tab_size: Option<u8>,
    pub yank_highlight_ms: Option<u64>,
    pub auto_save_ms: Option<u64>,
    pub show_frontmatter_in_editor: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppearanceConfigOverride {
    pub theme: Option<String>,
    pub sidebar_width: Option<u16>,
}

/// Device-local Vault & Sync configuration stored strictly in `~/.local/state/nib/state.json`
/// (intentionally kept out of `~/.config/nib/config.toml`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultSyncState {
    /// Whether initial vault setup has been completed on this device (used by mobile onboarding)
    pub initialized: bool,
    /// "local" | "icloud" | "github"
    pub mode: String,
    /// Base vault folder path on this device
    pub vault_path: Option<String>,
    /// Normalized GitHub repository ("owner/repo") when mode == "github"
    pub github_repo: Option<String>,
    /// Branch used for Git sync (default: "main")
    pub github_branch: String,
    /// Auto-sync interval in minutes while app is open (default: 5; 0 disables timer)
    pub sync_interval_min: u32,
    /// Automatically sync on app launch / foreground return (default: true)
    pub sync_on_startup: bool,
    /// Commit message template supporting `{{date}}` and `{{device}}`
    pub commit_message_template: String,
    /// Last synced commit SHA (for status display & iOS GitHub API delta sync)
    pub last_sync_sha: Option<String>,
    /// Last synced RFC3339 timestamp
    pub last_synced_at: Option<String>,
    /// Last synced blob SHAs (relative path -> git blob sha1) for 3-way conflict detection
    pub synced_blobs: HashMap<String, String>,
}

impl Default for VaultSyncState {
    fn default() -> Self {
        Self {
            initialized: false,
            mode: "local".to_string(),
            vault_path: None,
            github_repo: None,
            github_branch: "main".to_string(),
            sync_interval_min: 5,
            sync_on_startup: true,
            commit_message_template: "sync: {{date}} ({{device}})".to_string(),
            last_sync_sha: None,
            last_synced_at: None,
            synced_blobs: HashMap::new(),
        }
    }
}

/// Device-local state stored strictly at `~/.local/state/nib/state.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LocalState {
    pub recent_paths: Vec<String>,
    pub sidebar_visible: bool,
    pub last_opened_file: Option<String>,
    pub vault: VaultSyncState,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigPathsInfo {
    pub global_config_file: String,
    pub local_state_file: String,
    pub folder_config_file: Option<String>,
}

impl Default for EditorConfig {
    fn default() -> Self {
        Self {
            vim_mode: true,
            render_mode: "rich".to_string(),
            line_number_mode: "relative".to_string(),
            editor_width: "centered".to_string(),
            font_family:
                "ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Segoe UI', Roboto, 'Inter', sans-serif"
                    .to_string(),
            mono_font_family:
                "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace"
                    .to_string(),
            font_size: 16,
            line_height: 1.7,
            tab_size: 2,
            yank_highlight_ms: 220,
            auto_save_ms: 1200,
            show_frontmatter_in_editor: false,
        }
    }
}

impl Default for AppearanceConfig {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            sidebar_width: 248,
            panel_resize_step: 5,
            animations: true,
        }
    }
}

impl Default for UiVisibilityConfig {
    fn default() -> Self {
        Self {
            show_topbar: true,
            show_topbar_search: true,
            show_topbar_render_toggle: true,
            show_topbar_vim_toggle: true,
            show_topbar_command_palette: true,
            show_topbar_new_window: true,
            show_topbar_settings: true,
            show_statusbar: true,
            show_sidebar_search: true,
        }
    }
}

impl Default for ExplorerConfig {
    fn default() -> Self {
        Self {
            keymap_mode: "vim".to_string(),
            show_hidden: false,
            show_ignored: false,
            hidden_extensions: Vec::new(),
            hidden_paths: Vec::new(),
        }
    }
}

impl Default for PropertiesConfig {
    fn default() -> Self {
        Self {
            keymap_mode: "vim".to_string(),
        }
    }
}

impl Default for SessionConfig {
    fn default() -> Self {
        Self {
            auto_save_interval_min: 0,
            ring_buffer_size: 8,
            restore_on_startup: true,
        }
    }
}

impl Default for StorageConfig {
    fn default() -> Self {
        Self {
            provider: "local_folder".to_string(),
            local_images_dir: "images".to_string(),
            auto_convert_webp: true,
            webp_quality: 82,
            trash_retention_days: 30,
            r2_account_id: None,
            r2_bucket: None,
            r2_endpoint: None,
            r2_public_base_url: None,
        }
    }
}

impl Default for AppConfig {
    fn default() -> Self {
        let mut keybindings = HashMap::new();
        keybindings.insert("nib:save".into(), "Mod-s".into());
        keybindings.insert("nib:new-note".into(), "Mod-n".into());
        keybindings.insert("nib:new-tab".into(), "Mod-t".into());
        keybindings.insert("nib:close-tab".into(), "Mod-w".into());
        keybindings.insert("nib:close-window-session".into(), "Mod-Shift-w".into());
        keybindings.insert("nib:sessions".into(), "Mod-Shift-l".into());
        keybindings.insert("nib:next-tab".into(), "Mod-Shift-]".into());
        keybindings.insert("nib:prev-tab".into(), "Mod-Shift-[".into());
        keybindings.insert("nib:split-pane".into(), "Mod-\\".into());
        keybindings.insert("nib:split-pane-vertical".into(), "Mod-Alt-\\".into());
        keybindings.insert("nib:close-pane".into(), "Mod-Shift-\\".into());
        keybindings.insert("nib:focus-next-pane".into(), "Mod-Alt-Right".into());
        keybindings.insert("nib:focus-prev-pane".into(), "Mod-Alt-Left".into());
        keybindings.insert("nib:new-window".into(), "Mod-Shift-n".into());
        keybindings.insert("nib:open-folder".into(), "Mod-o".into());
        keybindings.insert("nib:toggle-left-panel".into(), "Mod-Shift-s".into());
        keybindings.insert("nib:toggle-right-panel".into(), "Mod-Shift-.".into());
        keybindings.insert("nib:toggle-bottom-panel".into(), "Mod-Shift-b".into());
        keybindings.insert("nib:resize-panel-left".into(), "Ctrl-Alt-h".into());
        keybindings.insert("nib:resize-panel-right".into(), "Ctrl-Alt-l".into());
        keybindings.insert("nib:resize-panel-up".into(), "Ctrl-Alt-k".into());
        keybindings.insert("nib:resize-panel-down".into(), "Ctrl-Alt-j".into());
        keybindings.insert("nib:toggle-vim".into(), "Mod-Shift-v".into());
        keybindings.insert("nib:cycle-render-mode".into(), "Mod-Shift-m".into());
        keybindings.insert("nib:open-settings".into(), "Mod-,".into());
        keybindings.insert("nib:command-palette".into(), "Mod-Shift-p".into());
        keybindings.insert("nib:search-omni".into(), "Mod-k".into());
        keybindings.insert("nib:search-files".into(), "Mod-Shift-o".into());
        keybindings.insert("nib:search-content".into(), "Mod-Shift-f".into());
        keybindings.insert("nib:search-tags".into(), "Mod-Shift-t".into());
        keybindings.insert("nib:sync-now".into(), "Mod-Shift-g".into());
        keybindings.insert("nib:shortcuts".into(), "Mod-/".into());

        Self {
            default_directory: None,
            startup_behavior: "empty".to_string(),
            editor: EditorConfig::default(),
            appearance: AppearanceConfig::default(),
            ui: UiVisibilityConfig::default(),
            statusbar: StatusBarConfig::default(),
            explorer: ExplorerConfig::default(),
            properties: PropertiesConfig::default(),
            session: SessionConfig::default(),
            keybindings,
            storage: StorageConfig::default(),
        }
    }
}

impl Default for LocalState {
    fn default() -> Self {
        Self {
            recent_paths: Vec::new(),
            sidebar_visible: true,
            last_opened_file: None,
            vault: VaultSyncState::default(),
        }
    }
}

pub fn expand_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    }
    if let Some(rest) = trimmed.strip_prefix("~/") {
        return dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(rest);
    }
    PathBuf::from(trimmed)
}

pub fn global_config_dir() -> PathBuf {
    #[cfg(target_os = "ios")]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Library")
            .join("Application Support")
            .join("nib")
            .join("config")
    }
    #[cfg(not(target_os = "ios"))]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".config")
            .join("nib")
    }
}

pub fn global_config_file() -> PathBuf {
    global_config_dir().join("config.toml")
}

pub fn local_state_dir() -> PathBuf {
    #[cfg(target_os = "ios")]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Library")
            .join("Application Support")
            .join("nib")
            .join("state")
    }
    #[cfg(not(target_os = "ios"))]
    {
        dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".local")
            .join("state")
            .join("nib")
    }
}

pub fn local_state_file() -> PathBuf {
    local_state_dir().join("state.json")
}

pub fn credentials_file() -> PathBuf {
    local_state_dir().join("credentials.json")
}

pub fn folder_config_file(folder: &Path) -> PathBuf {
    folder.join(".nib").join("config.toml")
}

pub fn load_effective_config(folder: Option<&Path>) -> Result<AppConfig, String> {
    let global_path = global_config_file();
    let mut config = if global_path.exists() {
        let raw = fs::read_to_string(&global_path)
            .map_err(|e| format!("Failed to read global config: {e}"))?;
        toml::from_str::<AppConfig>(&raw)
            .map_err(|e| format!("Failed to parse global config TOML: {e}"))?
    } else {
        let defaults = AppConfig::default();
        let _ = save_global_config(&defaults);
        defaults
    };

    // Migrate old "local" provider string to "local_folder"
    if config.storage.provider == "local" {
        config.storage.provider = "local_folder".to_string();
    }

    let defaults = AppConfig::default();

    // Auto-upgrade legacy Nib font defaults to Obsidian's native system font stack
    if config.editor.font_family
        == "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif"
        || config.editor.font_family
            == "'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Segoe UI', sans-serif"
    {
        config.editor.font_family = defaults.editor.font_family.clone();
    }
    if config.editor.mono_font_family == "'SF Mono', ui-monospace, Menlo, Monaco, monospace"
        || config.editor.mono_font_family
            == "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
    {
        config.editor.mono_font_family = defaults.editor.mono_font_family.clone();
    }

    for (cmd_id, default_key) in defaults.keybindings {
        config.keybindings.entry(cmd_id).or_insert(default_key);
    }

    // Ensure statusbar visibility is valid & backfill any newly introduced built-in items
    if !matches!(
        config.statusbar.visibility.as_str(),
        "always" | "hover" | "command" | "hidden"
    ) {
        config.statusbar.visibility = if config.ui.show_statusbar {
            "always".to_string()
        } else {
            "hidden".to_string()
        };
    }
    if config.statusbar.items.is_empty() {
        config.statusbar.items = default_statusbar_items();
    } else {
        for item in default_statusbar_items() {
            if !config.statusbar.items.iter().any(|x| x.id == item.id) {
                config.statusbar.items.push(item);
            }
        }
    }

    if let Some(dir) = folder {
        let override_path = folder_config_file(dir);
        if override_path.exists() {
            let raw = fs::read_to_string(&override_path)
                .map_err(|e| format!("Failed to read folder config: {e}"))?;
            let ov: FolderConfigOverride = toml::from_str(&raw)
                .map_err(|e| format!("Failed to parse folder config TOML: {e}"))?;
            apply_override(&mut config, ov);
        }
    }

    Ok(config)
}

pub fn save_global_config(config: &AppConfig) -> Result<(), String> {
    let dir = global_config_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create config dir: {e}"))?;
    let serialized = toml::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize config TOML: {e}"))?;
    fs::write(global_config_file(), serialized)
        .map_err(|e| format!("Failed to write global config: {e}"))
}

#[cfg(any(target_os = "ios", test))]
const CONTAINER_MARKER: &str = "/Containers/Data/Application/";
#[cfg(any(target_os = "ios", test))]
const CONTAINER_ID_LEN: usize = 36;

#[cfg(any(target_os = "ios", test))]
fn container_id(after_marker: &str) -> Option<&str> {
    after_marker
        .get(..CONTAINER_ID_LEN)
        .filter(|id| id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

/// Replaces the container ID in every app-container path found in `raw` with the one in `home`.
#[cfg(any(target_os = "ios", test))]
fn rebase_container_paths(raw: &str, home: &str) -> String {
    let Some(current) = home
        .split_once(CONTAINER_MARKER)
        .and_then(|(_, rest)| container_id(rest))
    else {
        return raw.to_string();
    };
    let mut parts = raw.split(CONTAINER_MARKER);
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        out.push_str(CONTAINER_MARKER);
        if container_id(part).is_some() {
            out.push_str(current);
            out.push_str(&part[CONTAINER_ID_LEN..]);
        } else {
            out.push_str(part);
        }
    }
    out
}

/// iOS moves the app's data to a new container path on every reinstall, which would leave the
/// saved absolute paths (vault, recent notes, sessions) pointing nowhere. Run before reading them.
#[cfg(target_os = "ios")]
pub fn repair_container_paths() {
    let Some(home) = dirs::home_dir() else { return };
    let home = home.to_string_lossy();
    let state_dir = local_state_dir();
    for path in [
        global_config_file(),
        local_state_file(),
        state_dir.join("sessions.json"),
        state_dir.join("trash.json"),
    ] {
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        let fixed = rebase_container_paths(&raw, &home);
        if fixed != raw {
            let _ = fs::write(&path, fixed);
        }
    }
}

pub fn load_local_state() -> LocalState {
    let path = local_state_file();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(state) = serde_json::from_str::<LocalState>(&raw) {
            return state;
        }
    }
    LocalState::default()
}

pub fn save_local_state(state: &LocalState) -> Result<(), String> {
    let dir = local_state_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create local state dir: {e}"))?;
    let serialized = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Failed to serialize local state: {e}"))?;
    fs::write(local_state_file(), serialized)
        .map_err(|e| format!("Failed to write local state: {e}"))
}

pub fn load_storage_credentials() -> StorageCredentials {
    let path = credentials_file();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(creds) = serde_json::from_str::<StorageCredentials>(&raw) {
            return creds;
        }
    }
    StorageCredentials::default()
}

pub fn save_storage_credentials(creds: &StorageCredentials) -> Result<(), String> {
    let dir = local_state_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create local state dir: {e}"))?;
    let path = credentials_file();
    let serialized = serde_json::to_string_pretty(creds)
        .map_err(|e| format!("Failed to serialize credentials: {e}"))?;
    fs::write(&path, serialized).map_err(|e| format!("Failed to write credentials: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }

    Ok(())
}

fn mask_secret(raw: Option<&str>) -> Option<String> {
    raw.filter(|s| !s.trim().is_empty()).map(|k| {
        if k.len() <= 8 {
            "••••".to_string()
        } else {
            format!("{}••••{}", &k[..4], &k[k.len() - 4..])
        }
    })
}

pub fn credentials_status(creds: &StorageCredentials) -> StorageCredentialsStatus {
    StorageCredentialsStatus {
        has_access_key_id: creds
            .r2_access_key_id
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false),
        access_key_id_preview: mask_secret(creds.r2_access_key_id.as_deref()),
        has_secret_access_key: creds
            .r2_secret_access_key
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false),
        has_github_token: creds
            .github_token
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false),
        github_token_preview: mask_secret(creds.github_token.as_deref()),
    }
}

fn apply_override(base: &mut AppConfig, ov: FolderConfigOverride) {
    if let Some(ed) = ov.editor {
        if let Some(v) = ed.vim_mode {
            base.editor.vim_mode = v;
        }
        if let Some(v) = ed.render_mode {
            base.editor.render_mode = v;
        }
        if let Some(v) = ed.line_number_mode {
            base.editor.line_number_mode = v;
        }
        if let Some(v) = ed.editor_width {
            base.editor.editor_width = v;
        }
        if let Some(v) = ed.font_size {
            base.editor.font_size = v;
        }
        if let Some(v) = ed.line_height {
            base.editor.line_height = v;
        }
        if let Some(v) = ed.tab_size {
            base.editor.tab_size = v;
        }
        if let Some(v) = ed.yank_highlight_ms {
            base.editor.yank_highlight_ms = v;
        }
        if let Some(v) = ed.auto_save_ms {
            base.editor.auto_save_ms = v;
        }
        if let Some(v) = ed.show_frontmatter_in_editor {
            base.editor.show_frontmatter_in_editor = v;
        }
    }
    if let Some(ap) = ov.appearance {
        if let Some(v) = ap.theme {
            base.appearance.theme = v;
        }
        if let Some(v) = ap.sidebar_width {
            base.appearance.sidebar_width = v;
        }
    }
    if let Some(kb) = ov.keybindings {
        for (k, v) in kb {
            base.keybindings.insert(k, v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_toml_roundtrip_and_override() {
        let mut cfg = AppConfig::default();
        assert_eq!(cfg.storage.provider, "local_folder");
        assert_eq!(cfg.storage.local_images_dir, "images");
        assert!(cfg.storage.auto_convert_webp);
        assert_eq!(cfg.keybindings.get("nib:search-omni").map(String::as_str), Some("Mod-k"));
        assert_eq!(cfg.keybindings.get("nib:command-palette").map(String::as_str), Some("Mod-Shift-p"));
        assert_eq!(cfg.keybindings.get("nib:toggle-left-panel").map(String::as_str), Some("Mod-Shift-s"));
        assert_eq!(cfg.keybindings.get("nib:toggle-right-panel").map(String::as_str), Some("Mod-Shift-."));
        assert_eq!(cfg.keybindings.get("nib:toggle-bottom-panel").map(String::as_str), Some("Mod-Shift-b"));
        assert_eq!(cfg.editor.render_mode, "rich");
        assert_eq!(cfg.editor.line_number_mode, "relative");
        assert_eq!(cfg.editor.editor_width, "centered");

        let serialized = toml::to_string_pretty(&cfg).expect("serialize toml");
        let parsed: AppConfig = toml::from_str(&serialized).expect("parse toml");
        assert_eq!(parsed.explorer.keymap_mode, "vim");
        assert!(parsed.ui.show_statusbar);

        let ov = FolderConfigOverride {
            editor: Some(EditorConfigOverride {
                vim_mode: Some(false),
                font_size: Some(18),
                ..Default::default()
            }),
            ..Default::default()
        };
        apply_override(&mut cfg, ov);
        assert!(!cfg.editor.vim_mode);
        assert_eq!(cfg.editor.font_size, 18);
    }

    #[test]
    fn rebases_saved_paths_onto_the_current_ios_container() {
        let old = "/var/mobile/Containers/Data/Application/830B0A98-8F3F-4287-9EA6-4CC31E0AE062";
        let new = "/var/mobile/Containers/Data/Application/FD44B7F6-0476-492F-B5F8-6AA676E201BE";
        let raw = format!(r#"{{"vault_path":"{old}/Documents/Nib","recent_paths":["{old}"]}}"#);
        let fixed = rebase_container_paths(&raw, new);
        assert_eq!(fixed, raw.replace(old, new));
        assert_eq!(rebase_container_paths(&fixed, new), fixed);

        let unrelated = r#"{"a":"/Containers/Data/Application/日本語","b":"/Users/me/Notes"}"#;
        assert_eq!(rebase_container_paths(unrelated, new), unrelated);
        assert_eq!(rebase_container_paths(&raw, "/Users/me"), raw);
    }

    #[test]
    fn credentials_status_masks_access_key() {
        let creds = StorageCredentials {
            r2_access_key_id: Some("abcd12345678wxyz".into()),
            r2_secret_access_key: Some("super-secret".into()),
            github_token: Some("github_pat_1234567890abcd".into()),
        };
        let status = credentials_status(&creds);
        assert!(status.has_access_key_id);
        assert!(status.has_secret_access_key);
        assert!(status.has_github_token);
        assert_eq!(status.access_key_id_preview.as_deref(), Some("abcd••••wxyz"));
        assert_eq!(status.github_token_preview.as_deref(), Some("gith••••abcd"));
    }
}
