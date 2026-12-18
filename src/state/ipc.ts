import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { t, type LanguageSetting } from "../i18n";
import type { NibKeymapPreset, NibSettingValue } from "../plugins/types";

export type SearchMode = "omni" | "files" | "content" | "tags";

export type RenderMode = "rich" | "minimal" | "raw";
export type LineNumberMode = "relative" | "absolute" | "off";
export type EditorWidthMode = "centered" | "full";

export interface EditorConfig {
  vim_mode: boolean;
  render_mode: RenderMode | string;
  line_number_mode: LineNumberMode | string;
  editor_width: EditorWidthMode | string;
  font_family: string;
  mono_font_family: string;
  font_size: number;
  line_height: number;
  tab_size: number;
  yank_highlight_ms: number;
  auto_save_ms: number;
  show_frontmatter_in_editor: boolean;
}

export interface AppearanceConfig {
  light_theme: string;
  dark_theme: string;
  theme: "system" | "light" | "dark" | string;
  sidebar_width: number;
  panel_resize_step: number;
  animations: boolean;
}

export type StatusBarVisibility = "always" | "hover" | "command" | "hidden";
export type StatusBarAlign = "left" | "center" | "right";

export interface StatusBarItemConfig {
  id: string;
  visible: boolean;
  align: StatusBarAlign | string;
}

export interface StatusBarConfig {
  visibility: StatusBarVisibility | string;
  items: StatusBarItemConfig[];
}

export interface UiVisibilityConfig {
  show_topbar: boolean;
  show_topbar_search: boolean;
  show_topbar_render_toggle: boolean;
  show_topbar_vim_toggle: boolean;
  show_topbar_command_palette: boolean;
  show_topbar_new_window: boolean;
  show_topbar_settings: boolean;
  show_statusbar: boolean;
  show_sidebar_search: boolean;
}

export interface KeyOverride {
  keys: string[];
}

/** The keys of one panel or container */
export interface ScopeKeymap {
  /** A container's own preset; absent to use the global one */
  preset?: NibKeymapPreset | string;
  /** Whether global keys work here too (absent: they do) */
  follow_global?: boolean;
  /** Command ID -> its keys here */
  bindings?: Record<string, KeyOverride>;
}

/** Global keys, then the keys of each panel and container: see `src/keymap/resolve.ts` */
export interface KeymapConfig {
  preset: NibKeymapPreset | string;
  /** Global keys: command ID -> its keys instead of the preset's */
  bindings: Record<string, KeyOverride>;
  /** "center" | "left" | "right" | "bottom" */
  panels?: Record<string, ScopeKeymap>;
  /** Container kind -> its preset and keys */
  containers?: Record<string, ScopeKeymap>;
}

export interface ContainerState {
  id: string;
  kind: string;
  pane_id: string;
  title: string;
  path?: string | null;
  draft_content?: string | null;
  dirty: boolean;
}

export interface PaneState {
  id: string;
  panel: string;
  active_container_id?: string | null;
  weight: number;
}

/** Folder, panels, panes and tabs of one window */
export interface WindowState {
  root_dir?: string | null;
  panes: PaneState[];
  containers: ContainerState[];
  active_pane_id: string;
  active_editor_id?: string | null;
  left_visible: boolean;
  right_visible: boolean;
  bottom_visible: boolean;
  left_width: number;
  right_width: number;
  bottom_height: number;
  center_layout?: unknown | null;
}

export interface StorageConfig {
  provider: "local_folder" | "r2" | string;
  local_images_dir: string;
  auto_convert_webp: boolean;
  webp_mode: "lossy" | "lossless" | (string & {});
  /** For lossy, 1-100 */
  webp_quality: number;
  trash_retention_days: number;
  r2_account_id?: string | null;
  r2_bucket?: string | null;
  r2_endpoint?: string | null;
  r2_public_base_url?: string | null;
}

export interface StorageCredentialsStatus {
  has_access_key_id: boolean;
  access_key_id_preview?: string | null;
  has_secret_access_key: boolean;
  has_github_token?: boolean;
  github_token_preview?: string | null;
}

export type VaultMode = "local" | "icloud" | "github" | "r2";

export interface VaultSyncState {
  id: string;
  name: string;
  initialized: boolean;
  mode: VaultMode | string;
  vault_path?: string | null;
  github_repo?: string | null;
  github_branch: string;
  r2_account_id?: string | null;
  r2_bucket?: string | null;
  r2_endpoint?: string | null;
  r2_prefix: string;
  /** R2: seconds between cheap checks for other devices' changes (0: only on focus) */
  r2_poll_sec: number;
  /** R2: seconds of quiet after an edit before it is sent */
  r2_push_delay_sec: number;
  /** "merge" | "copy" */
  conflict_mode: string;
  /** R2 history in GitHub: "off" | "periodic" | "manual" */
  history_mode: string;
  r2_github_repo?: string | null;
  r2_github_branch: string;
  r2_github_initialized: boolean;
  history_check_min: number;
  history_every_hours: number;
  history_commit_template: string;
  history_last_at?: string | null;
  history_last_sha?: string | null;
  sync_interval_min: number;
  sync_on_startup: boolean;
  commit_message_template: string;
  last_sync_sha?: string | null;
  last_synced_at?: string | null;
}

export interface VaultInfo {
  /** The vault of this window (or the one asked for); `initialized` is false when there is none */
  state: VaultSyncState;
  vaults: VaultSyncState[];
  current_vault?: string | null;
  onboarding_done: boolean;
  platform: "desktop" | "mobile" | string;
  suggested_local_path: string;
  suggested_icloud_path?: string | null;
  icloud_available: boolean;
  has_github_token: boolean;
  github_token_preview?: string | null;
  has_r2_credentials: boolean;
  r2_access_key_id_preview?: string | null;
  has_r2_secret_key: boolean;
}

export interface HistoryResult {
  sha?: string | null;
  added_or_changed: number;
  deleted: number;
  warnings: string[];
}

export interface R2Address {
  account_id?: string | null;
  endpoint?: string | null;
  bucket?: string | null;
}

export interface PathSuggestion {
  path: string;
  full: string;
  is_dir: boolean;
}

export interface SyncResult {
  pulled: number;
  pushed: number;
  deleted_local: number;
  deleted_remote: number;
  conflicts: string[];
  merged?: string[];
  head_sha?: string | null;
  synced_at: string;
  message: string;
  warnings?: string[];
}

export interface LargeFileInfo {
  path: string;
  bytes: number;
}

export interface LocalImageSummary {
  image_count: number;
  note_count: number;
  total_bytes: number;
  large_files: LargeFileInfo[];
}

export interface R2MigrationResult {
  uploaded: number;
  notes_updated: number;
  local_removed: number;
  bytes_offloaded: number;
  skipped: number;
  errors: string[];
}

export interface SetupVaultResult {
  info: VaultInfo;
  sync_result?: SyncResult | null;
  seeded_from_history?: number | null;
}

export interface UploadedAsset {
  key: string;
  url: string;
  mime_type: string;
  bytes: number;
  synced: boolean;
}

/** Layout of the phone interface */
export interface MobileConfig {
  /** Container kinds in the panel swiped in from the left */
  left: string[];
  right: string[];
  right_panel: boolean;
  toolbar_enabled: boolean;
  /** Command IDs of the buttons above the keyboard */
  toolbar: string[];
}

export interface AppConfig {
  default_directory?: string | null;
  /** What a window opened without a note shows: a blank tab, the window closed last, or only a
   * window closed with Close Window */
  startup_behavior: "empty" | "restore" | "close_window" | string;
  /** What Close Tab does to a window's last tab: empties it and keeps the window, closes the
   * window when the tab is empty, or always closes the window */
  last_tab_close: "keep" | "empty" | "always" | string;
  language: LanguageSetting;
  /** How Open Note / Open Folder ask for a path: the prompt in the window, or the system dialog */
  open_picker?: "prompt" | "dialog" | string;
  /** Where the prompt starts: the home folder or the root of the disk */
  open_prompt_base?: "home" | "root" | string;
  editor: EditorConfig;
  appearance: AppearanceConfig;
  ui: UiVisibilityConfig;
  statusbar: StatusBarConfig;
  mobile: MobileConfig;
  /** Container kind -> its settings; the container declares them */
  containers: Record<string, Record<string, NibSettingValue>>;
  keymap: KeymapConfig;
  storage: StorageConfig;
}

export interface LocalState {
  recent_paths: string[];
  sidebar_visible: boolean;
  last_opened_file?: string | null;
}

export interface ConfigPathsInfo {
  global_config_file: string;
  local_state_file: string;
  folder_config_file?: string | null;
}

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  is_hidden?: boolean;
  is_ignored?: boolean;
  /** Last modification in Unix milliseconds */
  modified?: number;
  /** Carries the archive tag */
  is_archived?: boolean;
  children: FileNode[];
}

export interface InheritedPanelLayout {
  left_visible: boolean;
  right_visible: boolean;
  bottom_visible: boolean;
  left_width: number;
  right_width: number;
  bottom_height: number;
  panes: PaneState[];
  containers: ContainerState[];
}

export interface WindowLaunchTarget {
  root_dir?: string | null;
  file_path?: string | null;
  draft_title?: string | null;
  draft_content?: string | null;
  inherited_layout?: InheritedPanelLayout | null;
  /** Asked for with `nib <folder or note>` */
  from_command_line?: boolean;
}

export interface SearchHit {
  path: string;
  relative_path: string;
  title: string;
  snippet: string;
  line?: number | null;
  tags: string[];
  score: number;
  matched_by: string[];
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface TrashEntry {
  image_key: string;
  deleted_at: string;
  purge_after: string;
}

export const DEFAULT_CONFIG: AppConfig = {
  default_directory: null,
  startup_behavior: "close_window",
  last_tab_close: "always",
  language: "system",
  open_picker: "prompt",
  open_prompt_base: "home",
  editor: {
    vim_mode: true,
    render_mode: "rich",
    line_number_mode: "off",
    editor_width: "centered",
    font_family:
      "ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Segoe UI', Roboto, 'Inter', sans-serif",
    mono_font_family:
      "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
    font_size: 16,
    line_height: 1.7,
    tab_size: 2,
    yank_highlight_ms: 220,
    auto_save_ms: 1200,
    show_frontmatter_in_editor: false,
  },
  appearance: {
    theme: "system",
    light_theme: "default",
    dark_theme: "default",
    sidebar_width: 248,
    panel_resize_step: 5,
    animations: true,
  },
  ui: {
    show_topbar: true,
    show_topbar_search: true,
    show_topbar_render_toggle: true,
    show_topbar_vim_toggle: true,
    show_topbar_command_palette: true,
    show_topbar_new_window: true,
    show_topbar_settings: true,
    show_statusbar: true,
    show_sidebar_search: true,
  },
  statusbar: {
    visibility: "always",
    items: [
      { id: "folder", visible: true, align: "left" },
      { id: "sync", visible: true, align: "left" },
      { id: "vim_mode", visible: true, align: "left" },
      { id: "cursor", visible: true, align: "left" },
      { id: "word_count", visible: true, align: "right" },
      { id: "search", visible: true, align: "right" },
      { id: "command_palette", visible: true, align: "right" },
      { id: "new_window", visible: true, align: "right" },
      { id: "render_mode", visible: true, align: "right" },
      { id: "vim_toggle", visible: true, align: "right" },
      { id: "shortcuts", visible: true, align: "right" },
      { id: "panel_left", visible: true, align: "right" },
      { id: "panel_bottom", visible: true, align: "right" },
      { id: "panel_right", visible: true, align: "right" },
      { id: "settings", visible: true, align: "right" },
    ],
  },
  mobile: {
    left: ["explorer"],
    right: ["properties", "git"],
    right_panel: true,
    toolbar_enabled: true,
    toolbar: [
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
    ],
  },
  containers: {},
  keymap: { preset: "hybrid", bindings: {} },
  storage: {
    provider: "local_folder",
    local_images_dir: "images",
    auto_convert_webp: true,
    webp_mode: "lossy",
    webp_quality: 85,
    trash_retention_days: 30,
    r2_account_id: null,
    r2_bucket: null,
    r2_endpoint: null,
    r2_public_base_url: null,
  },
};

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function resolveImageSrc(
  rawSrc: string,
  activeFilePath: string | null,
  rootDir?: string | null,
): string {
  const trimmed = rawSrc.trim();
  if (/^(https?:|data:|blob:|asset:)/i.test(trimmed)) {
    return trimmed;
  }
  if (!isTauriRuntime()) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return convertFileSrc(trimmed);
  }
  const cleanRel = trimmed.replace(/^\.\//, "");
  const baseDir = activeFilePath
    ? activeFilePath.slice(0, activeFilePath.lastIndexOf("/"))
    : rootDir ?? null;
  if (baseDir) {
    return convertFileSrc(`${baseDir}/${cleanRel}`);
  }
  return trimmed;
}

export async function getWindowLaunchTarget(): Promise<WindowLaunchTarget> {
  if (!isTauriRuntime()) return {};
  return invoke<WindowLaunchTarget>("get_window_launch_target");
}

export async function getConfig(folderPath?: string | null): Promise<AppConfig> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_CONFIG);
  return invoke<AppConfig>("get_config", { folderPath: folderPath ?? null });
}

export async function saveGlobalConfig(config: AppConfig): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("save_global_config", { config });
}

export async function getConfigPaths(folderPath?: string | null): Promise<ConfigPathsInfo> {
  if (!isTauriRuntime()) {
    return {
      global_config_file: "~/.config/nib/config.toml",
      local_state_file: "~/.local/state/nib/state.json",
      folder_config_file: folderPath ? `${folderPath}/.nib/config.toml` : null,
    };
  }
  return invoke<ConfigPathsInfo>("get_config_paths", { folderPath: folderPath ?? null });
}

export async function getLocalState(): Promise<LocalState> {
  if (!isTauriRuntime()) {
    return { recent_paths: [], sidebar_visible: true, last_opened_file: null };
  }
  return invoke<LocalState>("get_local_state");
}

export async function saveLocalState(localState: LocalState): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("save_local_state", { localState });
}

export async function readDirectoryTree(rootPath: string): Promise<FileNode[]> {
  if (!isTauriRuntime()) return [];
  return invoke<FileNode[]>("read_directory_tree", { rootPath });
}

export async function refreshDirectoryTree(rootPath: string): Promise<FileNode[]> {
  if (!isTauriRuntime()) return [];
  return invoke<FileNode[]>("refresh_directory_tree", { rootPath });
}

export async function suggestDirectories(prefix: string): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("suggest_directories", { prefix });
}

export async function unwatchDirectory(rootPath: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("unwatch_directory", { rootPath });
}

export async function readNote(path: string): Promise<string> {
  if (!isTauriRuntime()) return "";
  return invoke<string>("read_note", { path });
}

export async function setMenuLanguage(language: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("set_menu_language", { language });
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  api: number;
  permissions: string[];
  /** Name and description in other languages, by language code */
  translations: Record<string, { name?: string; description?: string }>;
}

export interface PluginStatus {
  id: string;
  manifest: PluginManifest | null;
  /** Why it cannot run, when it cannot */
  error: string | null;
  hash: string;
  /** "changed": was allowed, but its code is no longer the same */
  status: "off" | "on" | "changed";
  /** Nib comes with a newer version of it */
  outdated: boolean;
}

export interface NoteInfo {
  /** Path in the vault */
  path: string;
  title: string;
  tags: string[];
  modified: number;
  frontmatter: string;
  tasks: Array<{ line: number; text: string; done: boolean }>;
}

export async function listPlugins(rootPath: string): Promise<PluginStatus[]> {
  if (!isTauriRuntime()) return [];
  return invoke<PluginStatus[]>("list_plugins", { rootPath });
}

export async function listIncludedPlugins(): Promise<PluginManifest[]> {
  if (!isTauriRuntime()) return [];
  return invoke<PluginManifest[]>("list_included_plugins");
}

/** Puts a plugin that comes with Nib into the vault, or updates it there. */
export async function addIncludedPlugin(rootPath: string, id: string): Promise<void> {
  return invoke("add_included_plugin", { rootPath, id });
}

export async function removePlugin(rootPath: string, id: string): Promise<void> {
  return invoke("remove_plugin", { rootPath, id });
}

/** Allows a plugin on this device by the hash the user was shown; null withdraws it. */
export async function allowPlugin(rootPath: string, id: string, hash: string | null): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("allow_plugin", { rootPath, id, hash });
}

export async function readPlugin(rootPath: string, id: string): Promise<string> {
  return invoke<string>("read_plugin", { rootPath, id });
}

export async function readPluginData(rootPath: string, id: string): Promise<string | null> {
  return invoke<string | null>("read_plugin_data", { rootPath, id });
}

export async function writePluginData(rootPath: string, id: string, data: string): Promise<void> {
  return invoke("write_plugin_data", { rootPath, id, data });
}

export async function listNotes(rootPath: string): Promise<NoteInfo[]> {
  if (!isTauriRuntime()) return [];
  return invoke<NoteInfo[]>("list_notes", { rootPath });
}

/** Returns the note's current content, or null when the file no longer exists. */
export async function rereadNote(path: string): Promise<string | null> {
  if (!isTauriRuntime()) return "";
  return invoke<string | null>("reread_note", { path });
}

/** Returns false when the file was deleted elsewhere; pass `create` to write it anyway. */
export async function writeNote(path: string, content: string, create = false): Promise<boolean> {
  if (!isTauriRuntime()) return true;
  return invoke<boolean>("write_note", { path, content, create });
}

export async function createNote(dirPath: string, fileName: string): Promise<string> {
  if (!isTauriRuntime()) return `${dirPath}/${fileName}`;
  return invoke<string>("create_note", { dirPath, fileName });
}

export async function createFolder(parentDir: string, folderName: string): Promise<string> {
  if (!isTauriRuntime()) return `${parentDir}/${folderName}`;
  return invoke<string>("create_folder", { parentDir, folderName });
}

/** Folders are archived with a mark in their own `.nib/config.toml`, which syncs with the vault */
export async function setFoldersArchived(paths: string[], archived: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_folders_archived", { paths, archived });
}

export async function renamePath(oldPath: string, newName: string): Promise<string> {
  if (!isTauriRuntime()) return oldPath;
  return invoke<string>("rename_path", { oldPath, newName });
}

export async function movePaths(sources: string[], targetDir: string): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("move_paths", { sources, targetDir });
}

export async function copyPaths(sources: string[], targetDir: string): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("copy_paths", { sources, targetDir });
}

export async function openInDefaultApp(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("open_in_default_app", { path });
}

/** PNG to WebP, both as base64. */
export async function encodeWebp(dataBase64: string, lossless: boolean, quality: number): Promise<string> {
  return invoke<string>("encode_webp", { dataBase64, lossless, quality });
}

export async function openUrl(url: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("open_url", { url });
}

export async function revealInFileManager(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("reveal_in_file_manager", { path });
}

export async function deleteNote(path: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("delete_note", { path });
}

export async function listTrashedImages(): Promise<TrashEntry[]> {
  if (!isTauriRuntime()) return [];
  return invoke<TrashEntry[]>("list_trashed_images");
}

export async function purgeExpiredTrash(rootDir?: string | null): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("purge_expired_trash", { rootDir: rootDir ?? null });
}

export async function testR2Connection(params: {
  rootDir?: string | null;
  accountId?: string | null;
  bucket?: string | null;
  endpoint?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
}): Promise<string> {
  if (!isTauriRuntime()) return "Connected";
  return invoke<string>("test_r2_connection", {
    rootDir: params.rootDir ?? null,
    accountId: params.accountId ?? null,
    bucket: params.bucket ?? null,
    endpoint: params.endpoint ?? null,
    accessKeyId: params.accessKeyId ?? null,
    secretAccessKey: params.secretAccessKey ?? null,
  });
}

export async function saveVaultStorageSettings(
  vaultDir: string,
  storage: StorageConfig,
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("save_vault_storage_settings", { vaultDir, storage });
}

export async function scanVaultLocalImages(vaultDir: string): Promise<LocalImageSummary> {
  if (!isTauriRuntime()) {
    return { image_count: 0, note_count: 0, total_bytes: 0, large_files: [] };
  }
  return invoke<LocalImageSummary>("scan_vault_local_images", { vaultDir });
}

export async function migrateLocalImagesToR2(
  vaultDir: string,
  removeLocal = true,
): Promise<R2MigrationResult> {
  if (!isTauriRuntime()) {
    return {
      uploaded: 0,
      notes_updated: 0,
      local_removed: 0,
      bytes_offloaded: 0,
      skipped: 0,
      errors: [],
    };
  }
  return invoke<R2MigrationResult>("migrate_local_images_to_r2", {
    vaultDir,
    removeLocal,
  });
}

export async function searchNotes(
  query: string,
  mode: SearchMode,
  tagFilter?: string | null,
  limit = 30,
  rootDir?: string | null,
): Promise<SearchHit[]> {
  if (!isTauriRuntime()) {
    return [];
  }
  return invoke<SearchHit[]>("search_notes", {
    query,
    mode,
    tagFilter: tagFilter ?? null,
    rootDir: rootDir ?? null,
    limit,
  });
}

export async function listTags(
  query?: string | null,
  rootDir?: string | null,
): Promise<TagCount[]> {
  if (!isTauriRuntime()) return [];
  return invoke<TagCount[]>("list_tags", {
    query: query ?? null,
    rootDir: rootDir ?? null,
  });
}

export async function getStorageCredentialsStatus(): Promise<StorageCredentialsStatus> {
  if (!isTauriRuntime()) {
    return { has_access_key_id: false, access_key_id_preview: null, has_secret_access_key: false };
  }
  return invoke<StorageCredentialsStatus>("get_storage_credentials_status");
}

export async function saveR2Credentials(
  accessKeyId?: string | null,
  secretAccessKey?: string | null,
): Promise<StorageCredentialsStatus> {
  if (!isTauriRuntime()) {
    return {
      has_access_key_id: Boolean(accessKeyId),
      access_key_id_preview: accessKeyId ? `${accessKeyId.slice(0, 4)}••••` : null,
      has_secret_access_key: Boolean(secretAccessKey),
    };
  }
  return invoke<StorageCredentialsStatus>("save_r2_credentials", {
    accessKeyId: accessKeyId ?? null,
    secretAccessKey: secretAccessKey ?? null,
  });
}

export async function clearR2Credentials(): Promise<StorageCredentialsStatus> {
  if (!isTauriRuntime()) {
    return { has_access_key_id: false, access_key_id_preview: null, has_secret_access_key: false };
  }
  return invoke<StorageCredentialsStatus>("clear_r2_credentials");
}

export async function uploadPastedImage(
  filenameHint: string,
  mimeType: string,
  dataBase64: string,
  activeFilePath?: string | null,
  rootDir?: string | null,
): Promise<UploadedAsset> {
  if (!isTauriRuntime()) {
    return {
      key: `preview-${Date.now()}`,
      url: `data:${mimeType};base64,${dataBase64}`,
      mime_type: mimeType,
      bytes: Math.floor((dataBase64.length * 3) / 4),
      synced: false,
    };
  }
  return invoke<UploadedAsset>("upload_pasted_image", {
    filenameHint,
    mimeType,
    dataBase64,
    activeFilePath: activeFilePath ?? null,
    rootDir: rootDir ?? null,
  });
}

export async function readImageDataUrl(path: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("Not in Tauri runtime");
  }
  return invoke<string>("read_image_data_url", { path });
}

export interface OpenNewWindowOptions {
  draftTitle?: string | null;
  draftContent?: string | null;
  inheritedLayout?: InheritedPanelLayout | null;
  screenX?: number | null;
  screenY?: number | null;
}

export async function openNewWindow(
  rootDir?: string | null,
  filePath?: string | null,
  options?: OpenNewWindowOptions,
): Promise<string> {
  if (!isTauriRuntime()) return "browser-preview";
  return invoke<string>("open_new_window", {
    rootDir: rootDir ?? null,
    filePath: filePath ?? null,
    draftTitle: options?.draftTitle ?? null,
    draftContent: options?.draftContent ?? null,
    inheritedLayout: options?.inheritedLayout ?? null,
    screenX: options?.screenX ?? null,
    screenY: options?.screenY ?? null,
  });
}

let folderDialogInFlight = false;

export async function pickFolderDialog(): Promise<string | null> {
  if (!isTauriRuntime() || folderDialogInFlight) return null;
  folderDialogInFlight = true;
  try {
    const result = await open({
      directory: true,
      multiple: false,
      title: "Open Folder in Nib",
    });
    return typeof result === "string" ? result : null;
  } catch (err) {
    console.error("Folder dialog failed:", err);
    return null;
  } finally {
    folderDialogInFlight = false;
  }
}

let fileDialogInFlight = false;
export async function pickNoteDialog(): Promise<string | null> {
  if (!isTauriRuntime() || fileDialogInFlight) return null;
  fileDialogInFlight = true;
  try {
    const result = await open({
      directory: false,
      multiple: false,
      title: "Open Note in Nib",
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    return typeof result === "string" ? result : null;
  } catch (err) {
    console.error("File dialog failed:", err);
    return null;
  } finally {
    fileDialogInFlight = false;
  }
}

/** Asks before doing something; `action` is what the confirming button says. */
export async function confirmDialog(message: string, action: string): Promise<boolean> {
  if (!isTauriRuntime()) {
    return window.confirm(message);
  }
  try {
    return await confirm(message, {
      title: "Nib",
      kind: "warning",
      okLabel: action,
      cancelLabel: t("Cancel"),
    });
  } catch {
    return false;
  }
}

export async function listenEvent<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<T>(event, (e) => handler(e.payload));
}

/** Keeps the window's state at hand for when it closes */
export async function updateWindowState(windowState: WindowState): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("update_window_state", { windowState });
}

/** Close Window: the next new window can open with this one */
export async function keepWindowState(windowState: WindowState): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("keep_window_state", { windowState });
}

/** What Shortcuts asked of the window (iOS; see `src-tauri/src/core/intents.rs`) */
export type IntentRequest =
  | { op: "open"; path: string; write: boolean }
  | { op: "search"; query: string }
  | { op: "memo" }
  | { op: "changed" };

export async function takeIntents(): Promise<IntentRequest[]> {
  if (!isTauriRuntime()) return [];
  return (await invoke<IntentRequest[] | null>("take_intents")) ?? [];
}

/** The window to bring back: only one closed with Close Window, or the one closed last */
export async function takeWindowState(onlyKept: boolean): Promise<WindowState | null> {
  if (!isTauriRuntime()) return null;
  return invoke<WindowState | null>("take_window_state", { onlyKept });
}

export const DEFAULT_VAULT_STATE: VaultSyncState = {
  id: "",
  name: "",
  initialized: false,
  mode: "local",
  vault_path: null,
  github_repo: null,
  github_branch: "main",
  r2_account_id: null,
  r2_bucket: null,
  r2_endpoint: null,
  r2_prefix: "vault",
  r2_poll_sec: 3,
  r2_push_delay_sec: 1,
  conflict_mode: "merge",
  history_mode: "off",
  r2_github_repo: null,
  r2_github_branch: "main",
  r2_github_initialized: false,
  history_check_min: 5,
  history_every_hours: 24,
  history_commit_template: "history: {{date}} ({{device}})",
  history_last_at: null,
  history_last_sha: null,
  sync_interval_min: 5,
  sync_on_startup: true,
  commit_message_template: "sync: {{date}} ({{device}})",
  last_sync_sha: null,
  last_synced_at: null,
};

export const DEFAULT_VAULT_INFO: VaultInfo = {
  state: DEFAULT_VAULT_STATE,
  vaults: [],
  current_vault: null,
  onboarding_done: true,
  platform: "desktop",
  suggested_local_path: "~/Documents/Nib",
  suggested_icloud_path: null,
  icloud_available: false,
  has_github_token: false,
  github_token_preview: null,
  has_r2_credentials: false,
  r2_access_key_id_preview: null,
  has_r2_secret_key: false,
};

/** The vault rooted at `rootDir` (or `vaultId`), with the list of every vault. */
export async function getVaultInfo(rootDir?: string | null, vaultId?: string | null): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("get_vault_info", { rootDir: rootDir ?? null, vaultId: vaultId ?? null });
}

export interface SetupVaultPayload {
  /** Set to change an existing vault */
  vaultId?: string | null;
  name?: string | null;
  mode: VaultMode;
  vaultPath?: string | null;
  githubRepo?: string | null;
  githubBranch?: string | null;
  githubToken?: string | null;
  r2AccountId?: string | null;
  r2Bucket?: string | null;
  r2Endpoint?: string | null;
  r2Prefix?: string | null;
  r2AccessKeyId?: string | null;
  r2SecretAccessKey?: string | null;
  /** R2: "off" | "periodic" | "manual" */
  historyMode?: string | null;
  historyRepo?: string | null;
  historyBranch?: string | null;
  /** The history repository has notes and they become the starting point */
  startFromHistory?: boolean;
  syncIntervalMin?: number;
  syncOnStartup?: boolean;
  commitMessageTemplate?: string;
}

/** Thrown by setupVault when the history repository has notes and startFromHistory was not set. */
export const HISTORY_REPO_HAS_FILES = "HISTORY_REPO_HAS_FILES";

export async function setupVault(payload: SetupVaultPayload): Promise<SetupVaultResult> {
  if (!isTauriRuntime()) {
    return { info: structuredClone(DEFAULT_VAULT_INFO), sync_result: null };
  }
  return invoke<SetupVaultResult>("setup_vault", { params: payload });
}

export interface VaultSettingsPatch {
  name?: string;
  syncIntervalMin?: number;
  syncOnStartup?: boolean;
  commitMessageTemplate?: string;
  githubBranch?: string;
  githubToken?: string;
  r2PollSec?: number;
  r2PushDelaySec?: number;
  conflictMode?: string;
  historyMode?: string;
  historyCheckMin?: number;
  historyEveryHours?: number;
  historyCommitTemplate?: string;
}

export async function updateVaultSettings(vaultId: string, patch: VaultSettingsPatch): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("update_vault_settings", { vaultId, patch });
}

export async function removeVault(vaultId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("remove_vault", { vaultId });
}

export async function setCurrentVault(vaultId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_current_vault", { vaultId });
}

export async function setOnboardingDone(done: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("set_onboarding_done", { done });
}

export async function clearGithubToken(vaultId: string): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("clear_github_token", { vaultId });
}

/** R2: syncs only when another device changed the vault; `null` when nothing changed. */
export async function pollVault(targetDir: string | null): Promise<SyncResult | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SyncResult | null>("poll_vault", { targetDir });
}

/** Saves an R2 vault's history to GitHub (with onlyIfDue: only when the periodic history is due). */
export async function saveVaultHistory(
  targetDir: string | null,
  onlyIfDue: boolean,
  message?: string | null,
): Promise<HistoryResult | null> {
  if (!isTauriRuntime()) return null;
  return invoke<HistoryResult | null>("save_vault_history", { targetDir, onlyIfDue, message: message ?? null });
}

export async function parseR2Url(text: string): Promise<R2Address | null> {
  if (!isTauriRuntime()) return null;
  return invoke<R2Address | null>("parse_r2_url", { text });
}

export async function listR2Buckets(params: {
  vaultId?: string | null;
  accountId?: string | null;
  endpoint?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
}): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  return invoke<string[]>("list_r2_buckets", {
    vaultId: params.vaultId ?? null,
    accountId: params.accountId ?? null,
    endpoint: params.endpoint ?? null,
    accessKeyId: params.accessKeyId ?? null,
    secretAccessKey: params.secretAccessKey ?? null,
  });
}

export async function testVaultR2(params: {
  vaultId?: string | null;
  accountId?: string | null;
  endpoint?: string | null;
  bucket?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
}): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("test_vault_r2", {
    vaultId: params.vaultId ?? null,
    accountId: params.accountId ?? null,
    endpoint: params.endpoint ?? null,
    bucket: params.bucket ?? null,
    accessKeyId: params.accessKeyId ?? null,
    secretAccessKey: params.secretAccessKey ?? null,
  });
}

/** Paths for the Open prompt: folders, and for kind "file" Markdown notes. */
export async function suggestPaths(prefix: string, kind: "file" | "folder", base: string): Promise<PathSuggestion[]> {
  if (!isTauriRuntime()) return [];
  return invoke<PathSuggestion[]>("suggest_paths", { prefix, kind, base });
}

/** Sets up the same vault on another device; contains the vault's keys. */
export async function vaultSetupCode(vaultId: string): Promise<string> {
  return invoke<string>("vault_setup_code", { vaultId });
}

export interface VaultSetupCode {
  name?: string;
  mode?: string;
  github_repo?: string | null;
  github_branch?: string | null;
  r2_account_id?: string | null;
  r2_endpoint?: string | null;
  r2_bucket?: string | null;
  r2_prefix?: string | null;
  history_mode?: string | null;
  history_repo?: string | null;
  history_branch?: string | null;
  history_every_hours?: number | null;
  r2_access_key_id?: string | null;
  r2_secret_access_key?: string | null;
  github_token?: string | null;
}

/** Reads a code made by vaultSetupCode; `null` when the text is not one. */
export function parseVaultSetupCode(text: string): VaultSetupCode | null {
  const m = text.trim().match(/^nib-vault:([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as VaultSetupCode;
  } catch {
    return null;
  }
}

export async function installCli(): Promise<string> {
  return invoke<string>("install_cli");
}

export async function reportCommands(
  commands: { id: string; title: string; category: string; keys: string[] }[],
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("report_commands", { commands });
}

export async function markdownDefaultApp(): Promise<[boolean, string | null]> {
  if (!isTauriRuntime()) return [false, null];
  return invoke<[boolean, string | null]>("markdown_default_app");
}

export async function makeNibDefaultForMarkdown(): Promise<void> {
  await invoke("make_nib_default_for_markdown");
}

export interface FileChange {
  path: string;
  kind: "added" | "modified" | "deleted";
}

export interface RepoStatus {
  branch: string;
  /** Edits since the last commit */
  changes: FileChange[];
}

export interface GitCommit {
  id: string;
  parent: string | null;
  message: string;
  author: string;
  /** Seconds since 1970 */
  time: number;
  pushed: boolean;
}

export interface CommitRange {
  from: string | null;
  to: string;
}

/** `null` where the file does not exist; its text is `null` when it is not text. */
export interface FileVersions {
  before: { text: string | null } | null;
  after: { text: string | null } | null;
}

export const gitStatus = (targetDir: string | null): Promise<RepoStatus> =>
  invoke("git_status", { targetDir });

export const gitHistory = (
  targetDir: string | null,
  path: string | null,
  skip: number,
): Promise<GitCommit[]> => invoke("git_history", { targetDir, path, skip });

export const gitCommitFiles = (
  targetDir: string | null,
  range: CommitRange,
): Promise<FileChange[]> => invoke("git_commit_files", { targetDir, range });

/** A file before and after a commit, or without one the last commit and now. */
export const gitCompare = (
  targetDir: string | null,
  path: string,
  range: CommitRange | null,
): Promise<FileVersions> => invoke("git_compare", { targetDir, path, range });

export const gitDiscard = (targetDir: string | null, path: string): Promise<void> =>
  invoke("git_discard", { targetDir, path });

/** `refresh` asks GitHub first. */
export const gitBranches = (targetDir: string | null, refresh: boolean): Promise<string[]> =>
  invoke("git_branches", { targetDir, refresh });

/** Commits what is there, changes to another branch and syncs that. */
export const switchBranch = (
  targetDir: string | null,
  name: string,
  create: boolean,
): Promise<SyncResult> => invoke("switch_branch", { targetDir, name, create });

export async function syncVaultNow(
  targetDir?: string | null,
  message?: string,
): Promise<SyncResult> {
  if (!isTauriRuntime()) {
    return {
      pulled: 0,
      pushed: 0,
      deleted_local: 0,
      deleted_remote: 0,
      conflicts: [],
      head_sha: null,
      synced_at: new Date().toISOString(),
      message: "Up to date",
    };
  }
  return invoke<SyncResult>("sync_vault_now", { targetDir: targetDir ?? null, message: message ?? null });
}
