use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};

/// Keyboard setup in three layers: global keys, then the keys of each panel and of each container.
/// Where the focus is, the container's keys come first, then its panel's, then the global ones.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct KeymapConfig {
    /// "hybrid" | "vim" | "emacs"; empty in configs older than presets
    pub preset: String,
    /// Global keys: command ID (e.g. "nib:save") -> its keys instead of the preset's
    pub bindings: BTreeMap<String, KeyOverride>,
    /// "center" | "left" | "right" | "bottom" -> keys that apply while the focus is in that panel
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub panels: BTreeMap<String, ScopeKeymap>,
    /// Container kind (e.g. "explorer", "editor") -> its preset and keys
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub containers: BTreeMap<String, ScopeKeymap>,
}

/// The keys of one panel or container.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ScopeKeymap {
    /// A container's own preset; empty to use the global one
    #[serde(skip_serializing_if = "String::is_empty")]
    pub preset: String,
    /// Whether global keys work here too, after this scope's own
    #[serde(skip_serializing_if = "is_true")]
    pub follow_global: bool,
    /// Command ID -> its keys here: a container's own actions, or any global command bound locally
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub bindings: BTreeMap<String, KeyOverride>,
}

impl Default for ScopeKeymap {
    fn default() -> Self {
        Self {
            preset: String::new(),
            follow_global: true,
            bindings: BTreeMap::new(),
        }
    }
}

fn is_true(value: &bool) -> bool {
    *value
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct KeyOverride {
    /// Key sequences such as "Mod-s", "Ctrl-x Ctrl-s" or "g g"; empty unbinds the command
    pub keys: Vec<String>,
}

impl KeyOverride {
    fn from_legacy(keys: &str) -> Self {
        Self {
            keys: Some(keys.trim())
                .filter(|k| !k.is_empty())
                .map(String::from)
                .into_iter()
                .collect(),
        }
    }
}

/// Layout of the phone interface. Desktop windows keep theirs in `windows.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MobileConfig {
    /// Container kinds in the panel swiped in from the left
    pub left: Vec<String>,
    /// Container kinds in the panel swiped in from the right
    pub right: Vec<String>,
    pub right_panel: bool,
    /// Editing toolbar above the keyboard
    pub toolbar_enabled: bool,
    /// Command IDs of its buttons
    pub toolbar: Vec<String>,
}

impl Default for MobileConfig {
    fn default() -> Self {
        let ids = |list: &[&str]| list.iter().map(|id| id.to_string()).collect();
        Self {
            left: ids(&["explorer"]),
            right: ids(&["properties", "git"]),
            right_panel: true,
            toolbar_enabled: true,
            toolbar: ids(&[
                "nib:undo",
                "nib:redo",
                "nib:outdent",
                "nib:indent",
                "nib:cycle-heading",
                "nib:toggle-task",
                "nib:toggle-bullet-list",
                "nib:toggle-numbered-list",
                "nib:toggle-bold",
                "nib:toggle-italic",
                "nib:toggle-strikethrough",
                "nib:toggle-code",
                "nib:toggle-quote",
                "nib:insert-link",
                "nib:insert-tag",
                "nib:insert-image",
                "nib:insert-code-block",
                "nib:line-up",
                "nib:line-down",
            ]),
        }
    }
}

/// Setting key -> value of one container, as declared by the container itself in the frontend.
pub type ContainerSettings = BTreeMap<String, serde_json::Value>;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    /// Default directory opened on launch when no CLI path is provided
    pub default_directory: Option<String>,
    /// What a window opened without a note shows: "empty" (a blank tab), "restore" (the window
    /// closed last) or "close_window" (only a window closed with Close Window, `nib:close-window`)
    pub startup_behavior: String,
    /// What Close Tab does to a window's last tab: "keep" (it empties, and the window stays until
    /// Close Window), "empty" (an empty tab closes the window) or "always" (it closes the window)
    pub last_tab_close: String,
    /// UI language: "system" | "en" | "ja"
    pub language: String,
    /// How Open Note / Open Folder ask for a path: "prompt" (the input in the middle of the
    /// window, with suggestions and Tab completion) or "dialog" (the system file dialog)
    pub open_picker: String,
    /// Where the prompt starts: "home" (`~/`) or "root" (`/`)
    pub open_prompt_base: String,
    pub editor: EditorConfig,
    pub appearance: AppearanceConfig,
    pub ui: UiVisibilityConfig,
    pub statusbar: StatusBarConfig,
    pub mobile: MobileConfig,
    /// Container kind (e.g. "explorer") -> its settings
    pub containers: BTreeMap<String, ContainerSettings>,
    /// `[explorer]` / `[properties]` of older configs, moved into `containers` on load
    #[serde(skip_serializing)]
    explorer: Option<ContainerSettings>,
    #[serde(skip_serializing)]
    properties: Option<ContainerSettings>,
    /// `[session]` of configs from before sessions were removed
    #[serde(skip_serializing)]
    session: Option<toml::Value>,
    pub keymap: KeymapConfig,
    /// `[keybindings]` of older configs, moved into `keymap` on load
    #[serde(skip_serializing)]
    keybindings: Option<HashMap<String, String>>,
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
    /// Visual multiplier for Markdown list indentation; never changes inserted spaces.
    #[serde(deserialize_with = "deserialize_list_indent_width")]
    pub list_indent_width: f64,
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
    pub light_theme: String,
    pub dark_theme: String,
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
pub struct StorageConfig {
    /// "local_folder" (relative `<note_dir>/images`) | "r2" (Cloudflare R2)
    pub provider: String,
    /// Subdirectory name inside the note's folder when provider == "local_folder"
    pub local_images_dir: String,
    /// Toggle automatic WebP compression on image paste/drop
    pub auto_convert_webp: bool,
    /// "lossy" | "lossless"
    #[serde(default)]
    pub webp_mode: String,
    /// Quality (1-100) of lossy WebP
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
    /// Keys of one vault (by vault ID), used before the shared ones above
    pub vaults: BTreeMap<String, VaultCredentials>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VaultCredentials {
    pub r2_access_key_id: Option<String>,
    pub r2_secret_access_key: Option<String>,
    pub github_token: Option<String>,
}

fn non_empty(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

impl StorageCredentials {
    /// The keys a vault uses: its own, else the shared ones.
    pub fn for_vault(&self, vault_id: &str) -> StorageCredentials {
        let own = self.vaults.get(vault_id).cloned().unwrap_or_default();
        StorageCredentials {
            r2_access_key_id: non_empty(&own.r2_access_key_id).or_else(|| non_empty(&self.r2_access_key_id)),
            r2_secret_access_key: non_empty(&own.r2_secret_access_key)
                .or_else(|| non_empty(&self.r2_secret_access_key)),
            github_token: non_empty(&own.github_token).or_else(|| non_empty(&self.github_token)),
            vaults: BTreeMap::new(),
        }
    }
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
    /// The folder is archived: hidden like archived notes, on every device that syncs it
    pub archived: Option<bool>,
    pub editor: Option<EditorConfigOverride>,
    pub appearance: Option<AppearanceConfigOverride>,
    pub storage: Option<StorageConfigOverride>,
    pub keybindings: Option<HashMap<String, String>>,
}

/// Portable, non-secret image storage settings stored in `<folder>/.nib/config.toml`.
/// Credentials (Access Key / Secret Key) remain strictly device-local in `credentials.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StorageConfigOverride {
    pub provider: Option<String>,
    pub local_images_dir: Option<String>,
    pub auto_convert_webp: Option<bool>,
    pub webp_mode: Option<String>,
    pub webp_quality: Option<u8>,
    pub r2_account_id: Option<String>,
    pub r2_bucket: Option<String>,
    pub r2_endpoint: Option<String>,
    pub r2_public_base_url: Option<String>,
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
    #[serde(default, deserialize_with = "deserialize_optional_list_indent_width")]
    pub list_indent_width: Option<f64>,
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
    /// Stable identifier of this vault on this device
    pub id: String,
    /// Display name (defaults to the folder name)
    pub name: String,
    /// Whether the vault has been set up (a vault in the list always is)
    pub initialized: bool,
    /// "local" | "icloud" | "github" | "r2"
    pub mode: String,
    /// The vault's root folder on this device. Sync runs only for windows opened exactly here.
    pub vault_path: Option<String>,
    /// Normalized GitHub repository ("owner/repo") when mode == "github"
    pub github_repo: Option<String>,
    /// Branch used for Git sync (default: "main")
    pub github_branch: String,
    /// Cloudflare R2 Account ID when mode == "r2"
    pub r2_account_id: Option<String>,
    /// Cloudflare R2 bucket name when mode == "r2"
    pub r2_bucket: Option<String>,
    /// Optional custom Cloudflare R2 S3 endpoint (jurisdiction endpoints) when mode == "r2"
    pub r2_endpoint: Option<String>,
    /// Key prefix inside the R2 bucket for vault notes (default: "vault")
    pub r2_prefix: String,
    /// Seconds between cheap checks for changes made elsewhere (R2 only, 0 = only on focus)
    pub r2_poll_sec: u32,
    #[serde(default)]
    pub r2_timing_migrated: bool,
    /// Seconds of quiet after an edit before it is sent (R2 only)
    pub r2_push_delay_sec: u32,
    /// What happens when the same note changed on two devices: "merge" | "copy"
    pub conflict_mode: String,
    /// ETag of the remote change marker (`<prefix>/.nib-sync/head.json`) last seen
    pub r2_head_etag: Option<String>,
    /// R2 vaults: keep a history in GitHub. "off" | "periodic" | "manual"
    pub history_mode: String,
    /// GitHub repository ("owner/repo") that keeps the history of an R2 vault
    pub r2_github_repo: Option<String>,
    /// Branch in the history repository (default: "main")
    pub r2_github_branch: String,
    /// Whether R2 was set up from the history repository's files
    pub r2_github_initialized: bool,
    /// Minutes between checks whether the history is due (periodic mode)
    pub history_check_min: u32,
    /// Hours since the last history commit before the next one is made (periodic mode)
    pub history_every_hours: u32,
    /// Commit message for history commits, with `{{date}}` and `{{device}}`
    pub history_commit_template: String,
    /// When the history was last saved (RFC 3339)
    pub history_last_at: Option<String>,
    /// The last history commit
    pub history_last_sha: Option<String>,
    /// Full sync interval in minutes while a window has the vault open (0 = never on a timer)
    pub sync_interval_min: u32,
    /// Sync when the vault is opened and when the app comes back to the front
    pub sync_on_startup: bool,
    /// Commit message template supporting `{{date}}` and `{{device}}` (GitHub mode)
    pub commit_message_template: String,
    /// Last synced commit SHA (for status display & iOS GitHub API delta sync)
    pub last_sync_sha: Option<String>,
    /// Cached ETag for `GET /git/ref/heads/<branch>` so unchanged syncs return 304 without cost
    pub last_ref_etag: Option<String>,
    /// Last synced RFC3339 timestamp
    pub last_synced_at: Option<String>,
    /// Last synced blob hashes (git sha1 for GitHub, md5 hex for R2) for 3-way conflict detection
    pub synced_blobs: HashMap<String, String>,
}

impl Default for VaultSyncState {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            initialized: false,
            mode: "local".to_string(),
            vault_path: None,
            github_repo: None,
            github_branch: "main".to_string(),
            r2_account_id: None,
            r2_bucket: None,
            r2_endpoint: None,
            r2_prefix: "vault".to_string(),
            r2_poll_sec: 3,
            r2_timing_migrated: true,
            r2_push_delay_sec: 1,
            conflict_mode: "merge".to_string(),
            r2_head_etag: None,
            history_mode: "off".to_string(),
            r2_github_repo: None,
            r2_github_branch: "main".to_string(),
            r2_github_initialized: false,
            history_check_min: 5,
            history_every_hours: 24,
            history_commit_template: "history: {{date}} ({{device}})".to_string(),
            history_last_at: None,
            history_last_sha: None,
            sync_interval_min: 5,
            sync_on_startup: true,
            commit_message_template: "sync: {{date}} ({{device}})".to_string(),
            last_sync_sha: None,
            last_ref_etag: None,
            last_synced_at: None,
            synced_blobs: HashMap::new(),
        }
    }
}

impl VaultSyncState {
    pub fn is_remote(&self) -> bool {
        self.mode == "github" || self.mode == "r2"
    }

    pub fn dir(&self) -> Option<PathBuf> {
        self.vault_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(expand_tilde)
    }
}

/// Device-local state stored strictly at `~/.local/state/nib/state.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LocalState {
    pub recent_paths: Vec<String>,
    pub sidebar_visible: bool,
    pub last_opened_file: Option<String>,
    /// Every vault on this device. A vault is a folder with sync settings; opening that folder
    /// as a window's root syncs it, opening one of its subfolders does not.
    pub vaults: Vec<VaultSyncState>,
    /// The vault opened last (the phone shows this one; new desktop windows start in it)
    pub current_vault: Option<String>,
    /// The desktop welcome guide was finished or skipped
    pub onboarding_done: bool,
    /// Single-vault state from before vaults were a list; moved into `vaults` on load
    #[serde(skip_serializing)]
    pub vault: Option<VaultSyncState>,
    /// Vault path -> plugin ID -> hash of the code allowed to run on this device
    pub allowed_plugins: BTreeMap<String, BTreeMap<String, String>>,
}

impl LocalState {
    pub fn vault_by_id(&self, id: &str) -> Option<&VaultSyncState> {
        self.vaults.iter().find(|v| v.id == id)
    }

    pub fn vault_by_id_mut(&mut self, id: &str) -> Option<&mut VaultSyncState> {
        self.vaults.iter_mut().find(|v| v.id == id)
    }

    /// The vault whose root is exactly `dir` (a subfolder of a vault is not that vault).
    pub fn vault_for_dir(&self, dir: &Path) -> Option<&VaultSyncState> {
        let want = normalize_dir(dir);
        self.vaults
            .iter()
            .find(|v| v.dir().map(|d| normalize_dir(&d)) == Some(want.clone()))
    }

    /// The current vault, else the first one.
    pub fn current(&self) -> Option<&VaultSyncState> {
        self.current_vault
            .as_deref()
            .and_then(|id| self.vault_by_id(id))
            .or_else(|| self.vaults.first())
    }

    /// Moves the old single vault into the list.
    pub fn migrate(&mut self) {
        if let Some(mut legacy) = self.vault.take() {
            let has_path = legacy.vault_path.as_deref().is_some_and(|p| !p.trim().is_empty());
            if legacy.initialized && has_path && self.vaults.is_empty() {
                if legacy.id.is_empty() {
                    legacy.id = new_vault_id();
                }
                if legacy.name.trim().is_empty() {
                    legacy.name = default_vault_name(legacy.vault_path.as_deref().unwrap_or(""));
                }
                self.current_vault = Some(legacy.id.clone());
                self.vaults.push(legacy);
            }
        }
        for v in &mut self.vaults {
            if !v.r2_timing_migrated {
                if v.mode == "r2" && (v.r2_poll_sec, v.r2_push_delay_sec) == (30, 3) {
                    v.r2_poll_sec = 3;
                    v.r2_push_delay_sec = 1;
                }
                v.r2_timing_migrated = true;
            }
            if v.id.is_empty() {
                v.id = new_vault_id();
            }
            if v.name.trim().is_empty() {
                v.name = default_vault_name(v.vault_path.as_deref().unwrap_or(""));
            }
            v.initialized = true;
        }
    }
}

pub fn new_vault_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

pub fn default_vault_name(path: &str) -> String {
    let p = expand_tilde(path);
    p.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "Vault".to_string())
}

/// A folder path compared as written by the user: `~` expanded, symlinks resolved when the folder
/// exists, no trailing slash.
pub fn normalize_dir(dir: &Path) -> PathBuf {
    let raw = dir.to_string_lossy();
    let expanded = expand_tilde(&raw);
    let resolved = expanded.canonicalize().unwrap_or(expanded);
    let text = resolved.to_string_lossy().to_string();
    let trimmed = text.trim_end_matches('/');
    PathBuf::from(if trimmed.is_empty() { "/" } else { trimmed })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigPathsInfo {
    pub global_config_file: String,
    pub local_state_file: String,
    pub folder_config_file: Option<String>,
}

fn validate_list_indent_width<E: serde::de::Error>(width: f64) -> Result<f64, E> {
    if (0.5..=4.0).contains(&width) {
        Ok(width)
    } else {
        Err(E::custom("List indentation width must be between 0.5 and 4.0"))
    }
}

fn deserialize_list_indent_width<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<f64, D::Error> {
    validate_list_indent_width(f64::deserialize(d)?)
}

fn deserialize_optional_list_indent_width<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<f64>, D::Error> {
    Option::<f64>::deserialize(d)?.map(validate_list_indent_width).transpose()
}

impl Default for EditorConfig {
    fn default() -> Self {
        Self {
            // The default hybrid preset edits notes the Vim way; phones never do
            vim_mode: true,
            render_mode: "rich".to_string(),
            line_number_mode: "off".to_string(),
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
            list_indent_width: 2.0,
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
            light_theme: "default".into(),
            dark_theme: "default".into(),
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

impl Default for StorageConfig {
    fn default() -> Self {
        Self {
            provider: "local_folder".to_string(),
            local_images_dir: "images".to_string(),
            auto_convert_webp: true,
            webp_mode: "lossy".to_string(),
            webp_quality: 85,
            trash_retention_days: 30,
            r2_account_id: None,
            r2_bucket: None,
            r2_endpoint: None,
            r2_public_base_url: None,
        }
    }
}

/// The only keybindings that existed before presets. Configs from then list every one of them, so
/// anything that differs is a change the user made.
const KEYMAP_PRESETS: &[&str] = &["hybrid", "vim", "emacs"];

const LEGACY_KEYBINDINGS: &[(&str, &str)] = &[
    ("nib:save", "Mod-s"),
    ("nib:new-note", "Mod-n"),
    ("nib:new-tab", "Mod-t"),
    ("nib:close-tab", "Mod-w"),
    ("nib:close-window-session", "Mod-Shift-w"),
    ("nib:sessions", "Mod-Shift-l"),
    ("nib:next-tab", "Mod-Shift-]"),
    ("nib:prev-tab", "Mod-Shift-["),
    ("nib:split-pane", "Mod-\\"),
    ("nib:split-pane-vertical", "Mod-Alt-\\"),
    ("nib:close-pane", "Mod-Shift-\\"),
    ("nib:focus-next-pane", "Mod-Alt-Right"),
    ("nib:focus-prev-pane", "Mod-Alt-Left"),
    ("nib:new-window", "Mod-Shift-n"),
    ("nib:open-folder", "Mod-o"),
    ("nib:toggle-left-panel", "Mod-Shift-s"),
    ("nib:toggle-right-panel", "Mod-Shift-."),
    ("nib:toggle-bottom-panel", "Mod-Shift-b"),
    ("nib:resize-panel-left", "Ctrl-Alt-h"),
    ("nib:resize-panel-right", "Ctrl-Alt-l"),
    ("nib:resize-panel-up", "Ctrl-Alt-k"),
    ("nib:resize-panel-down", "Ctrl-Alt-j"),
    ("nib:toggle-vim", "Mod-Shift-v"),
    ("nib:cycle-render-mode", "Mod-Shift-m"),
    ("nib:open-settings", "Mod-,"),
    ("nib:command-palette", "Mod-Shift-p"),
    ("nib:search-omni", "Mod-k"),
    ("nib:search-files", "Mod-Shift-o"),
    ("nib:search-content", "Mod-Shift-f"),
    ("nib:search-tags", "Mod-Shift-t"),
    ("nib:sync-now", "Mod-Shift-g"),
    ("nib:shortcuts", "Mod-/"),
];

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            default_directory: None,
            startup_behavior: "close_window".to_string(),
            last_tab_close: "always".to_string(),
            language: "system".to_string(),
            open_picker: "prompt".to_string(),
            open_prompt_base: "home".to_string(),
            editor: EditorConfig::default(),
            appearance: AppearanceConfig::default(),
            ui: UiVisibilityConfig::default(),
            statusbar: StatusBarConfig::default(),
            mobile: MobileConfig::default(),
            containers: BTreeMap::new(),
            explorer: None,
            properties: None,
            session: None,
            keymap: KeymapConfig::default(),
            keybindings: None,
            storage: StorageConfig::default(),
        }
    }
}

impl AppConfig {
    /// Before presets there was one keymap: Vim with Emacs-style Ctrl keys, now called "hybrid".
    /// Containers then kept their preset as `keymap` among their settings, next to `keys_first`.
    fn migrate_keymap(&mut self) {
        for (id, keys) in self.keybindings.take().unwrap_or_default() {
            let unchanged = LEGACY_KEYBINDINGS
                .iter()
                .any(|(known, default)| *known == id && *default == keys);
            if !unchanged {
                self.keymap
                    .bindings
                    .entry(id)
                    .or_insert_with(|| KeyOverride::from_legacy(&keys));
            }
        }
        let legacy = self.keymap.preset.is_empty();
        for (kind, settings) in self.containers.iter_mut() {
            let preset = match settings.remove("keymap_mode") {
                Some(mode) if legacy && mode == "emacs" => Some("emacs".to_string()),
                _ => settings
                    .remove("keymap")
                    .and_then(|v| v.as_str().map(String::from)),
            };
            settings.remove("keys_first");
            if let Some(preset) = preset.filter(|p| KEYMAP_PRESETS.contains(&p.as_str())) {
                let scope = self.keymap.containers.entry(kind.clone()).or_default();
                if scope.preset.is_empty() {
                    scope.preset = preset;
                }
            }
        }
        self.containers.retain(|_, settings| !settings.is_empty());
        // "default" (mouse and Cmd keys only) went away; the default is now the hybrid preset
        if !KEYMAP_PRESETS.contains(&self.keymap.preset.as_str()) {
            self.keymap.preset = "hybrid".to_string();
        }
    }

    /// Sessions restored the last window on startup unless turned off, whatever
    /// `startup_behavior` said; "last_note" wanted the last note back.
    fn migrate_startup(&mut self) {
        if let Some(session) = self.session.take() {
            let restored = session
                .get("restore_on_startup")
                .and_then(toml::Value::as_bool)
                .unwrap_or(true);
            self.startup_behavior = match (restored, self.startup_behavior.as_str()) {
                (_, "last_note") => "restore",
                (true, _) => "close_window",
                (false, _) => "empty",
            }
            .to_string();
        }
        if !matches!(self.startup_behavior.as_str(), "empty" | "restore" | "close_window") {
            self.startup_behavior = AppConfig::default().startup_behavior;
        }
        if !matches!(self.last_tab_close.as_str(), "keep" | "empty" | "always") {
            self.last_tab_close = AppConfig::default().last_tab_close;
        }
    }

    /// Close Window kept its ID with "-session" until sessions were removed with their commands.
    fn migrate_commands(&mut self) {
        let bindings = &mut self.keymap.bindings;
        if let Some(keys) = bindings.remove("nib:close-window-session") {
            bindings.entry("nib:close-window".to_string()).or_insert(keys);
        }
        for gone in ["nib:sessions", "nib:session-save", "nib:session-restore-last"] {
            bindings.remove(gone);
        }
    }

    /// Until there was a choice, 82 was written to every config as the default.
    fn migrate_webp(&mut self) {
        if self.storage.webp_mode.is_empty() {
            let defaults = StorageConfig::default();
            self.storage.webp_mode = defaults.webp_mode;
            if self.storage.webp_quality == 82 {
                self.storage.webp_quality = defaults.webp_quality;
            }
        }
    }

    fn migrate_container_settings(&mut self) {
        for (kind, legacy) in [
            ("explorer", self.explorer.take()),
            ("properties", self.properties.take()),
        ] {
            let Some(legacy) = legacy else { continue };
            let current = self.containers.entry(kind.to_string()).or_default();
            for (key, value) in legacy {
                current.entry(key).or_insert(value);
            }
        }
    }
}

impl Default for LocalState {
    fn default() -> Self {
        Self {
            recent_paths: Vec::new(),
            sidebar_visible: true,
            last_opened_file: None,
            vaults: Vec::new(),
            current_vault: None,
            onboarding_done: false,
            vault: None,
            allowed_plugins: BTreeMap::new(),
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
        let mut fresh = AppConfig::default();
        fresh.keymap.preset = "hybrid".to_string();
        let _ = save_global_config(&fresh);
        fresh
    };

    config.migrate_container_settings();
    config.migrate_keymap();
    config.migrate_commands();
    config.migrate_startup();
    config.migrate_webp();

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
    config.statusbar.items.retain(|item| item.id != "session");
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
/// saved absolute paths (vault, recent notes) pointing nowhere. Run before reading them.
#[cfg(target_os = "ios")]
pub fn repair_container_paths() {
    let Some(home) = dirs::home_dir() else { return };
    let home = home.to_string_lossy();
    let state_dir = local_state_dir();
    for path in [
        global_config_file(),
        local_state_file(),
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
        if let Ok(mut state) = serde_json::from_str::<LocalState>(&raw) {
            let before = serde_json::to_string(&state.vaults).unwrap_or_default();
            let had_legacy = state.vault.is_some();
            state.migrate();
            // IDs given while moving into the list must stay the same from now on
            if had_legacy || serde_json::to_string(&state.vaults).unwrap_or_default() != before {
                let _ = save_local_state(&state);
            }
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
        if let Some(v) = ed.list_indent_width {
            base.editor.list_indent_width = v;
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
    if let Some(st) = ov.storage {
        if let Some(v) = st.provider {
            base.storage.provider = if v == "local" { "local_folder".into() } else { v };
        }
        if let Some(v) = st.local_images_dir {
            base.storage.local_images_dir = v;
        }
        if let Some(v) = st.auto_convert_webp {
            base.storage.auto_convert_webp = v;
        }
        if let Some(v) = st.webp_mode {
            base.storage.webp_mode = v;
        }
        if let Some(v) = st.webp_quality {
            base.storage.webp_quality = v;
        }
        if let Some(v) = st.r2_account_id {
            base.storage.r2_account_id = (!v.trim().is_empty()).then_some(v);
        }
        if let Some(v) = st.r2_bucket {
            base.storage.r2_bucket = (!v.trim().is_empty()).then_some(v);
        }
        if let Some(v) = st.r2_endpoint {
            base.storage.r2_endpoint = (!v.trim().is_empty()).then_some(v);
        }
        if let Some(v) = st.r2_public_base_url {
            base.storage.r2_public_base_url = (!v.trim().is_empty()).then_some(v);
        }
    }
    if let Some(kb) = ov.keybindings {
        for (k, v) in kb {
            base.keymap.bindings.insert(k, KeyOverride::from_legacy(&v));
        }
    }
}

/// Saves non-secret `[storage]` settings into `<vault_dir>/.nib/config.toml`, preserving
/// existing comments and keys (such as `archived = true`). Never writes API keys or tokens.
pub fn save_vault_storage_config(vault_dir: &Path, storage: &StorageConfig) -> Result<(), String> {
    if !vault_dir.is_dir() {
        return Err(format!("Not a folder: {}", vault_dir.display()));
    }
    let file = folder_config_file(vault_dir);
    let raw = match fs::read_to_string(&file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let mut doc = raw
        .parse::<toml_edit::DocumentMut>()
        .map_err(|e| format!("Failed to parse {}: {e}", file.display()))?;

    let storage_item = doc
        .entry("storage")
        .or_insert_with(|| toml_edit::Item::Table(toml_edit::Table::new()));
    let table = storage_item
        .as_table_mut()
        .ok_or_else(|| "Invalid [storage] section in .nib/config.toml".to_string())?;

    table.insert("provider", toml_edit::value(storage.provider.as_str()));
    table.insert(
        "local_images_dir",
        toml_edit::value(storage.local_images_dir.as_str()),
    );
    table.insert("auto_convert_webp", toml_edit::value(storage.auto_convert_webp));
    table.insert("webp_mode", toml_edit::value(storage.webp_mode.as_str()));
    table.insert("webp_quality", toml_edit::value(storage.webp_quality as i64));

    for (key, val) in [
        ("r2_account_id", &storage.r2_account_id),
        ("r2_bucket", &storage.r2_bucket),
        ("r2_endpoint", &storage.r2_endpoint),
        ("r2_public_base_url", &storage.r2_public_base_url),
    ] {
        match val.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(v) => {
                table.insert(key, toml_edit::value(v));
            }
            None => {
                table.remove(key);
            }
        }
    }

    if let Some(nib) = file.parent() {
        fs::create_dir_all(nib).map_err(|e| format!("Failed to create .nib folder: {e}"))?;
    }
    fs::write(&file, doc.to_string())
        .map_err(|e| format!("Failed to write {}: {e}", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_only_the_old_r2_timing_pair_once() {
        let mut state: LocalState = serde_json::from_str(r#"{"vaults":[{"mode":"r2","r2_poll_sec":30,"r2_push_delay_sec":3},{"mode":"r2","r2_poll_sec":0,"r2_push_delay_sec":3}]}"#).unwrap();
        state.migrate();
        assert_eq!(state.vaults[0].r2_poll_sec, 3);
        assert_eq!(state.vaults[1].r2_poll_sec, 0);
        state.vaults[0].r2_poll_sec = 30;
        state.vaults[0].r2_push_delay_sec = 3;
        state.migrate();
        assert_eq!(state.vaults[0].r2_poll_sec, 30);
    }

    #[test]
    fn old_webp_default_is_raised_but_a_chosen_quality_stays() {
        let load = |raw: &str| {
            let mut cfg: AppConfig = toml::from_str(raw).unwrap();
            cfg.migrate_webp();
            (cfg.storage.webp_mode, cfg.storage.webp_quality)
        };
        assert_eq!(load("[storage]\nwebp_quality = 82"), ("lossy".to_string(), 85));
        assert_eq!(load("[storage]\nwebp_quality = 60"), ("lossy".to_string(), 60));
        let chosen = "[storage]\nwebp_mode = \"lossless\"\nwebp_quality = 82";
        assert_eq!(load(chosen), ("lossless".to_string(), 82));
        assert_eq!(load(""), ("lossy".to_string(), 85));
    }

    #[test]
    fn list_indent_width_defaults_validates_and_roundtrips() {
        let legacy: AppConfig = toml::from_str("[editor]\ntab_size = 2").unwrap();
        assert_eq!(legacy.editor.list_indent_width, 2.0);
        assert_eq!(legacy.editor.tab_size, 2);
        let integral: AppConfig = toml::from_str("[editor]\nlist_indent_width = 2").unwrap();
        assert_eq!(integral.editor.list_indent_width, 2.0);

        let mut chosen: AppConfig =
            toml::from_str("[editor]\nlist_indent_width = 1.5\ntab_size = 3").unwrap();
        assert_eq!(chosen.editor.list_indent_width, 1.5);
        let roundtrip: AppConfig = toml::from_str(&toml::to_string_pretty(&chosen).unwrap()).unwrap();
        assert_eq!(roundtrip.editor.list_indent_width, 1.5);

        let override_config: FolderConfigOverride =
            toml::from_str("[editor]\nlist_indent_width = 3.0").unwrap();
        apply_override(&mut chosen, override_config);
        assert_eq!(chosen.editor.list_indent_width, 3.0);
        assert_eq!(chosen.editor.tab_size, 3);

        for invalid in ["0.0", "4.5", "nan", "inf", "-1.0"] {
            let input = format!("[editor]\nlist_indent_width = {invalid}");
            assert!(toml::from_str::<AppConfig>(&input).is_err());
            assert!(toml::from_str::<FolderConfigOverride>(&input).is_err());
        }
    }

    #[test]
    fn default_config_toml_roundtrip_and_override() {
        let mut cfg = AppConfig::default();
        assert_eq!(cfg.storage.provider, "local_folder");
        assert_eq!(cfg.storage.local_images_dir, "images");
        assert!(cfg.storage.auto_convert_webp);
        assert_eq!(cfg.editor.render_mode, "rich");
        assert_eq!(cfg.editor.line_number_mode, "off");
        assert_eq!(cfg.editor.editor_width, "centered");

        let serialized = toml::to_string_pretty(&cfg).expect("serialize toml");
        let parsed: AppConfig = toml::from_str(&serialized).expect("parse toml");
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
    fn container_settings_keep_any_shape_and_absorb_the_old_sections() {
        let mut cfg: AppConfig = toml::from_str(
            r#"
            [explorer]
            keymap_mode = "emacs"
            hidden_paths = ["memory", "日本語/メモ.md"]

            [properties]
            keymap_mode = "standard"

            [containers.explorer]
            keymap_mode = "vim"

            [containers."my-plugin:view"]
            depth = 3
            ratio = 0.5
            enabled = true
            "#,
        )
        .expect("parse");
        cfg.migrate_container_settings();
        cfg.migrate_keymap();

        let saved = toml::to_string_pretty(&cfg).expect("serialize");
        let cfg: AppConfig = toml::from_str(&saved).expect("reparse");
        assert!(cfg.explorer.is_none() && cfg.properties.is_none());
        let explorer = &cfg.containers["explorer"];
        assert!(!explorer.contains_key("keymap_mode") && !explorer.contains_key("keymap"));
        assert_eq!(explorer["hidden_paths"][1], "日本語/メモ.md");
        // The old "vim" and "standard" modes follow the app's preset
        assert!(cfg.keymap.containers.is_empty());
        assert!(!cfg.containers.contains_key("properties"));
        assert!(!cfg.keymap.containers.contains_key("properties"));
        let plugin = &cfg.containers["my-plugin:view"];
        assert_eq!(plugin["depth"], 3);
        assert_eq!(plugin["ratio"], 0.5);
        assert_eq!(plugin["enabled"], true);
    }

    #[test]
    fn old_keybindings_become_the_hybrid_preset_plus_real_changes() {
        let mut cfg: AppConfig = toml::from_str(
            r#"
            [keybindings]
            "nib:save" = "Mod-s"
            "nib:search-omni" = "Mod-p"
            "nib:sync-now" = ""
            "#,
        )
        .expect("parse");
        cfg.migrate_keymap();
        assert_eq!(cfg.keymap.preset, "hybrid");
        assert!(!cfg.keymap.bindings.contains_key("nib:save"));
        assert_eq!(cfg.keymap.bindings["nib:search-omni"].keys, ["Mod-p"]);
        assert!(cfg.keymap.bindings["nib:sync-now"].keys.is_empty());

        let saved = toml::to_string_pretty(&cfg).expect("serialize");
        let mut again: AppConfig = toml::from_str(&saved).expect("reparse");
        again.migrate_keymap();
        assert_eq!(again.keymap.bindings, cfg.keymap.bindings);
        assert_eq!(again.keymap.preset, "hybrid");
    }

    #[test]
    fn container_keys_move_into_the_keymap() {
        let mut cfg: AppConfig = toml::from_str(
            r#"
            [keymap]
            preset = "default"

            [keymap.bindings."nib:save"]
            keys = ["Mod-s"]
            when = "editor"

            [containers.explorer]
            keymap = "vim"
            keys_first = false
            sort = "name"

            [containers.git]
            keymap = "default"
            "#,
        )
        .expect("parse");
        cfg.migrate_keymap();
        assert_eq!(cfg.keymap.preset, "hybrid");
        assert_eq!(cfg.keymap.containers["explorer"].preset, "vim");
        assert!(cfg.keymap.containers["explorer"].follow_global);
        assert!(!cfg.keymap.containers.contains_key("git"));
        assert_eq!(cfg.containers["explorer"].len(), 1);
        assert!(!cfg.containers.contains_key("git"));

        let saved = toml::to_string_pretty(&cfg).expect("serialize");
        assert!(!saved.contains("when") && !saved.contains("follow_global"));
        let mut again: AppConfig = toml::from_str(&saved).expect("reparse");
        again.migrate_keymap();
        assert_eq!(again.keymap.containers, cfg.keymap.containers);
        assert_eq!(again.keymap.bindings["nib:save"].keys, ["Mod-s"]);

        let scoped: AppConfig = toml::from_str(
            r#"
            [keymap.panels.bottom]
            follow_global = false

            [keymap.panels.bottom.bindings."nib:toggle-bottom-panel"]
            keys = ["q"]
            "#,
        )
        .expect("parse");
        let bottom = &scoped.keymap.panels["bottom"];
        assert!(!bottom.follow_global && bottom.preset.is_empty());
        assert_eq!(bottom.bindings["nib:toggle-bottom-panel"].keys, ["q"]);
        let saved = toml::to_string_pretty(&scoped).expect("serialize");
        assert!(saved.contains("follow_global = false"), "{saved}");
    }

    #[test]
    fn session_settings_become_a_startup_choice() {
        let migrated = |raw: &str| {
            let mut cfg: AppConfig = toml::from_str(raw).expect("parse");
            cfg.migrate_keymap();
            cfg.migrate_commands();
            cfg.migrate_startup();
            cfg
        };
        let restoring = "startup_behavior = \"empty\"\n[session]\nrestore_on_startup = true\n";
        assert_eq!(migrated(restoring).startup_behavior, "close_window");
        let off = "startup_behavior = \"empty\"\n[session]\nrestore_on_startup = false\n";
        assert_eq!(migrated(off).startup_behavior, "empty");
        let last_note = "startup_behavior = \"last_note\"\n[session]\nring_buffer_size = 8\n";
        assert_eq!(migrated(last_note).startup_behavior, "restore");
        // Chosen after sessions were removed
        assert_eq!(migrated("startup_behavior = \"empty\"").startup_behavior, "empty");
        assert_eq!(migrated("").startup_behavior, "close_window");

        let cfg = migrated(
            r#"
            [keybindings]
            "nib:close-window-session" = "Mod-q"
            "nib:sessions" = "Mod-Shift-x"
            "#,
        );
        assert_eq!(cfg.keymap.bindings["nib:close-window"].keys, ["Mod-q"]);
        assert!(!cfg.keymap.bindings.contains_key("nib:close-window-session"));
        assert!(!cfg.keymap.bindings.contains_key("nib:sessions"));
        let saved = toml::to_string_pretty(&cfg).expect("serialize");
        assert!(!saved.contains("session"));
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
            ..Default::default()
        };
        let status = credentials_status(&creds);
        assert!(status.has_access_key_id);
        assert!(status.has_secret_access_key);
        assert!(status.has_github_token);
        assert_eq!(status.access_key_id_preview.as_deref(), Some("abcd••••wxyz"));
        assert_eq!(status.github_token_preview.as_deref(), Some("gith••••abcd"));
    }

    #[test]
    fn vault_storage_override_roundtrips_without_secrets_and_keeps_comments() {
        let dir = std::env::temp_dir().join(format!("nib-vault-cfg-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join(".nib")).unwrap();
        fs::write(
            dir.join(".nib/config.toml"),
            "# Shared vault settings\narchived = true\n",
        )
        .unwrap();

        let mut storage = StorageConfig::default();
        storage.provider = "r2".into();
        storage.r2_account_id = Some("acct123".into());
        storage.r2_bucket = Some("nib-imgs".into());
        storage.r2_public_base_url = Some("https://img.example.com".into());

        save_vault_storage_config(&dir, &storage).unwrap();
        let saved = fs::read_to_string(dir.join(".nib/config.toml")).unwrap();
        assert!(saved.contains("# Shared vault settings"));
        assert!(saved.contains("archived = true"));
        assert!(!saved.contains("access_key"));
        assert!(!saved.contains("secret"));
        assert!(!saved.contains("token"));

        let ov: FolderConfigOverride = toml::from_str(&saved).unwrap();
        let mut base = AppConfig::default();
        apply_override(&mut base, ov);
        assert_eq!(base.storage.provider, "r2");
        assert_eq!(base.storage.r2_account_id.as_deref(), Some("acct123"));
        assert_eq!(base.storage.r2_bucket.as_deref(), Some("nib-imgs"));
        assert_eq!(
            base.storage.r2_public_base_url.as_deref(),
            Some("https://img.example.com")
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
