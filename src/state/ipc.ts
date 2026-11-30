import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { confirm, open } from "@tauri-apps/plugin-dialog";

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

export interface ExplorerConfig {
  keymap_mode: "vim" | "emacs" | "standard" | string;
  show_hidden: boolean;
  show_ignored: boolean;
  hidden_extensions: string[];
  hidden_paths: string[];
}

export interface PropertiesConfig {
  keymap_mode: "vim" | "standard" | string;
}

export interface SessionConfig {
  auto_save_interval_min: number;
  ring_buffer_size: number;
  restore_on_startup: boolean;
}

export interface SessionContainerState {
  id: string;
  kind: string;
  pane_id: string;
  title: string;
  path?: string | null;
  draft_content?: string | null;
  dirty: boolean;
}

export interface SessionPaneState {
  id: string;
  panel: string;
  active_container_id?: string | null;
  weight: number;
}

export interface SessionRecord {
  id: string;
  name: string;
  kind: "named" | "ephemeral" | string;
  root_dir?: string | null;
  panes: SessionPaneState[];
  containers: SessionContainerState[];
  active_pane_id: string;
  active_editor_id?: string | null;
  left_visible: boolean;
  right_visible: boolean;
  bottom_visible: boolean;
  left_width: number;
  right_width: number;
  bottom_height: number;
  center_layout?: unknown | null;
  created_at: string;
  updated_at: string;
}

export interface SessionStoreData {
  last_session_id?: string | null;
  named: SessionRecord[];
  history: SessionRecord[];
}

export interface StorageConfig {
  provider: "local_folder" | "r2" | string;
  local_images_dir: string;
  auto_convert_webp: boolean;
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

export type VaultMode = "local" | "icloud" | "github";

export interface VaultSyncState {
  initialized: boolean;
  mode: VaultMode | string;
  vault_path?: string | null;
  github_repo?: string | null;
  github_branch: string;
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

export interface AppConfig {
  default_directory?: string | null;
  startup_behavior: "empty" | "last_note" | string;
  editor: EditorConfig;
  appearance: AppearanceConfig;
  ui: UiVisibilityConfig;
  statusbar: StatusBarConfig;
  explorer: ExplorerConfig;
  properties: PropertiesConfig;
  session: SessionConfig;
  keybindings: Record<string, string>;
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
  children: FileNode[];
}

export interface InheritedPanelLayout {
  left_visible: boolean;
  right_visible: boolean;
  bottom_visible: boolean;
  left_width: number;
  right_width: number;
  bottom_height: number;
  panes: SessionPaneState[];
  containers: SessionContainerState[];
}

export interface WindowLaunchTarget {
  root_dir?: string | null;
  file_path?: string | null;
  draft_title?: string | null;
  draft_content?: string | null;
  inherited_layout?: InheritedPanelLayout | null;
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
  startup_behavior: "empty",
  editor: {
    vim_mode: true,
    render_mode: "rich",
    line_number_mode: "relative",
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
      { id: "session", visible: true, align: "left" },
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
  explorer: {
    keymap_mode: "vim",
    show_hidden: false,
    show_ignored: false,
    hidden_extensions: [],
    hidden_paths: [],
  },
  properties: {
    keymap_mode: "vim",
  },
  session: {
    auto_save_interval_min: 0,
    ring_buffer_size: 8,
    restore_on_startup: true,
  },
  keybindings: {
    "nib:save": "Mod-s",
    "nib:new-note": "Mod-n",
    "nib:new-tab": "Mod-t",
    "nib:close-tab": "Mod-w",
    "nib:close-window-session": "Mod-Shift-w",
    "nib:sessions": "Mod-Shift-l",
    "nib:next-tab": "Mod-Shift-]",
    "nib:prev-tab": "Mod-Shift-[",
    "nib:split-pane": "Mod-\\",
    "nib:split-pane-vertical": "Mod-Alt-\\",
    "nib:close-pane": "Mod-Shift-\\",
    "nib:focus-next-pane": "Mod-Alt-Right",
    "nib:focus-prev-pane": "Mod-Alt-Left",
    "nib:new-window": "Mod-Shift-n",
    "nib:open-folder": "Mod-o",
    "nib:toggle-left-panel": "Mod-Shift-s",
    "nib:toggle-right-panel": "Mod-Shift-.",
    "nib:toggle-bottom-panel": "Mod-Shift-b",
    "nib:resize-panel-left": "Ctrl-Alt-h",
    "nib:resize-panel-right": "Ctrl-Alt-l",
    "nib:resize-panel-up": "Ctrl-Alt-k",
    "nib:resize-panel-down": "Ctrl-Alt-j",
    "nib:toggle-vim": "Mod-Shift-v",
    "nib:cycle-render-mode": "Mod-Shift-m",
    "nib:open-settings": "Mod-,",
    "nib:command-palette": "Mod-Shift-p",
    "nib:search-omni": "Mod-k",
    "nib:search-files": "Mod-Shift-o",
    "nib:search-content": "Mod-Shift-f",
    "nib:search-tags": "Mod-Shift-t",
    "nib:sync-now": "Mod-Shift-g",
    "nib:shortcuts": "Mod-/",
  },
  storage: {
    provider: "local_folder",
    local_images_dir: "images",
    auto_convert_webp: true,
    webp_quality: 82,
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

export async function writeNote(path: string, content: string): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("write_note", { path, content });
}

export async function createNote(dirPath: string, fileName: string): Promise<string> {
  if (!isTauriRuntime()) return `${dirPath}/${fileName}`;
  return invoke<string>("create_note", { dirPath, fileName });
}

export async function createFolder(parentDir: string, folderName: string): Promise<string> {
  if (!isTauriRuntime()) return `${parentDir}/${folderName}`;
  return invoke<string>("create_folder", { parentDir, folderName });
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

export async function purgeExpiredTrash(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>("purge_expired_trash");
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

export async function confirmDialog(message: string, title = "Nib"): Promise<boolean> {
  if (!isTauriRuntime()) {
    return window.confirm(message);
  }
  try {
    return await confirm(message, { title, kind: "warning" });
  } catch {
    return false;
  }
}

export async function listenEvent<T>(event: string, handler: (payload: T) => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<T>(event, (e) => handler(e.payload));
}

export async function listSessions(): Promise<SessionStoreData> {
  if (!isTauriRuntime()) return { last_session_id: null, named: [], history: [] };
  return invoke<SessionStoreData>("list_sessions");
}

export async function getLastSession(): Promise<SessionRecord | null> {
  if (!isTauriRuntime()) return null;
  return invoke<SessionRecord | null>("get_last_session");
}

export async function syncLiveSession(record: SessionRecord): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("sync_live_session", { record });
}

export async function saveSessionSnapshot(
  record: SessionRecord,
  asNamed: boolean,
): Promise<SessionRecord> {
  if (!isTauriRuntime()) return record;
  return invoke<SessionRecord>("save_session_snapshot", { record, asNamed });
}

export async function deleteSessionRecord(sessionId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("delete_session", { sessionId });
}

export const DEFAULT_VAULT_INFO: VaultInfo = {
  state: {
    initialized: false,
    mode: "local",
    vault_path: null,
    github_repo: null,
    github_branch: "main",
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
    syncIntervalMin: payload.syncIntervalMin ?? null,
    syncOnStartup: payload.syncOnStartup ?? null,
    commitMessageTemplate: payload.commitMessageTemplate ?? null,
  });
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

export async function syncVaultNow(targetDir?: string | null): Promise<SyncResult> {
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
  return invoke<SyncResult>("sync_vault_now", { targetDir: targetDir ?? null });
}
