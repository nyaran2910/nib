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
  initialized: boolean;
  mode: VaultMode | string;
  vault_path?: string | null;
  github_repo?: string | null;
  github_branch: string;
  r2_account_id?: string | null;
  r2_bucket?: string | null;
  r2_endpoint?: string | null;
  r2_prefix: string;
  r2_github_backup_enabled: boolean;
  r2_github_repo?: string | null;
  r2_github_branch: string;
  r2_backup_frequency: "daily" | "weekly" | "monthly" | string;
  r2_backup_hour: number;
  r2_backup_weekday: number;
  r2_backup_day: number;
  r2_backup_tz_offset_min: number;
  r2_github_initialized: boolean;
  r2_github_secrets_configured: boolean;
  sync_interval_min: number;
  sync_on_startup: boolean;
  commit_message_template: string;
  last_sync_sha?: string | null;
  last_synced_at?: string | null;
}

export interface VaultInfo {
  state: VaultSyncState;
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

export interface GitHubBackupInitResult {
  deleted_r2_objects: number;
  seeded_r2_objects: number;
  repo_was_empty: boolean;
  workflow_committed: boolean;
  secrets_uploaded: boolean;
  secrets_warning?: string | null;
}

export interface InitR2GithubBackupResult {
  info: VaultInfo;
  result: GitHubBackupInitResult;
}

export interface UpdateR2BackupResult {
  info: VaultInfo;
  secrets_uploaded: boolean;
  secrets_warning?: string | null;
}

export interface SyncResult {
  pulled: number;
  pushed: number;
  deleted_local: number;
  deleted_remote: number;
  conflicts: string[];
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

export const DEFAULT_VAULT_INFO: VaultInfo = {
  state: {
    initialized: false,
    mode: "local",
    vault_path: null,
    github_repo: null,
    github_branch: "main",
    r2_account_id: null,
    r2_bucket: null,
    r2_endpoint: null,
    r2_prefix: "vault",
    r2_github_backup_enabled: false,
    r2_github_repo: null,
    r2_github_branch: "main",
    r2_backup_frequency: "daily",
    r2_backup_hour: 3,
    r2_backup_weekday: 0,
    r2_backup_day: 1,
    r2_backup_tz_offset_min: 540,
    r2_github_initialized: false,
    r2_github_secrets_configured: false,
    sync_interval_min: 5,
    sync_on_startup: true,
    commit_message_template: "sync: {{date}} ({{device}})",
    last_sync_sha: null,
    last_synced_at: null,
  },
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

export async function getVaultInfo(): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("get_vault_info");
}

export interface SetupVaultPayload {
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
  syncIntervalMin?: number;
  syncOnStartup?: boolean;
  commitMessageTemplate?: string;
}

export async function setupVault(payload: SetupVaultPayload): Promise<SetupVaultResult> {
  if (!isTauriRuntime()) {
    return {
      info: {
        ...structuredClone(DEFAULT_VAULT_INFO),
        state: {
          ...DEFAULT_VAULT_INFO.state,
          initialized: true,
          mode: payload.mode,
          vault_path: payload.vaultPath ?? "~/Documents/Nib",
          github_repo: payload.githubRepo ?? null,
          github_branch: payload.githubBranch ?? "main",
          r2_account_id: payload.r2AccountId ?? null,
          r2_bucket: payload.r2Bucket ?? null,
          r2_endpoint: payload.r2Endpoint ?? null,
          r2_prefix: payload.r2Prefix ?? "vault",
          sync_interval_min: payload.syncIntervalMin ?? 5,
          sync_on_startup: payload.syncOnStartup ?? true,
          commit_message_template: payload.commitMessageTemplate ?? "sync: {{date}} ({{device}})",
        },
      },
      sync_result: null,
    };
  }
  return invoke<SetupVaultResult>("setup_vault", {
    mode: payload.mode,
    vaultPath: payload.vaultPath ?? null,
    githubRepo: payload.githubRepo ?? null,
    githubBranch: payload.githubBranch ?? null,
    githubToken: payload.githubToken ?? null,
    r2AccountId: payload.r2AccountId ?? null,
    r2Bucket: payload.r2Bucket ?? null,
    r2Endpoint: payload.r2Endpoint ?? null,
    r2Prefix: payload.r2Prefix ?? null,
    r2AccessKeyId: payload.r2AccessKeyId ?? null,
    r2SecretAccessKey: payload.r2SecretAccessKey ?? null,
    syncIntervalMin: payload.syncIntervalMin ?? null,
    syncOnStartup: payload.syncOnStartup ?? null,
    commitMessageTemplate: payload.commitMessageTemplate ?? null,
  });
}

export interface InitR2GithubBackupPayload {
  githubRepo: string;
  githubBranch?: string | null;
  githubToken?: string | null;
  frequency: "daily" | "weekly" | "monthly" | string;
  hour: number;
  weekday: number;
  day: number;
  tzOffsetMin: number;
  confirmedWipe: boolean;
}

export async function initR2GithubBackup(
  payload: InitR2GithubBackupPayload,
): Promise<InitR2GithubBackupResult> {
  if (!isTauriRuntime()) {
    return {
      info: structuredClone(DEFAULT_VAULT_INFO),
      result: {
        deleted_r2_objects: 0,
        seeded_r2_objects: 0,
        repo_was_empty: true,
        workflow_committed: true,
        secrets_uploaded: true,
        secrets_warning: null,
      },
    };
  }
  return invoke<InitR2GithubBackupResult>("init_r2_github_backup", {
    githubRepo: payload.githubRepo,
    githubBranch: payload.githubBranch ?? null,
    githubToken: payload.githubToken ?? null,
    frequency: payload.frequency,
    hour: payload.hour,
    weekday: payload.weekday,
    day: payload.day,
    tzOffsetMin: payload.tzOffsetMin,
    confirmedWipe: payload.confirmedWipe,
  });
}

export async function updateR2GithubBackupSchedule(payload: {
  frequency: "daily" | "weekly" | "monthly" | string;
  hour: number;
  weekday: number;
  day: number;
  tzOffsetMin: number;
  githubToken?: string | null;
}): Promise<UpdateR2BackupResult> {
  if (!isTauriRuntime()) {
    return {
      info: structuredClone(DEFAULT_VAULT_INFO),
      secrets_uploaded: true,
      secrets_warning: null,
    };
  }
  return invoke<UpdateR2BackupResult>("update_r2_github_backup_schedule", {
    frequency: payload.frequency,
    hour: payload.hour,
    weekday: payload.weekday,
    day: payload.day,
    tzOffsetMin: payload.tzOffsetMin,
    githubToken: payload.githubToken ?? null,
  });
}

export async function disableR2GithubBackup(): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("disable_r2_github_backup");
}

export async function triggerR2GithubBackupNow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("trigger_r2_github_backup_now");
}

export async function updateVaultSyncSettings(payload: {
  syncIntervalMin: number;
  syncOnStartup: boolean;
  commitMessageTemplate: string;
  githubBranch?: string | null;
  githubToken?: string | null;
}): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("update_vault_sync_settings", {
    syncIntervalMin: payload.syncIntervalMin,
    syncOnStartup: payload.syncOnStartup,
    commitMessageTemplate: payload.commitMessageTemplate,
    githubBranch: payload.githubBranch ?? null,
    githubToken: payload.githubToken ?? null,
  });
}

export async function clearGithubToken(): Promise<VaultInfo> {
  if (!isTauriRuntime()) return structuredClone(DEFAULT_VAULT_INFO);
  return invoke<VaultInfo>("clear_github_token");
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
