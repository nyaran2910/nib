import type { Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { AppConfig, SessionRecord, SessionStoreData } from "../state/ipc";

export type Disposable = () => void;

export interface NibPluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  main: string;
}

export type NibKeymapPreset = "default" | "hybrid" | "vim" | "emacs";

/** One key sequence ("Mod-s", "Ctrl-x Ctrl-s", "g g") or several, for every preset or per preset. */
export type NibKeys = string | string[];
export type NibPresetKeys = NibKeys | Partial<Record<NibKeymapPreset, NibKeys>>;

export interface NibCommand {
  id: string;
  title: string;
  category?: string;
  /** Key used in every preset */
  defaultKeybinding?: string;
  /** Keys per preset, in addition to `defaultKeybinding` */
  keys?: NibPresetKeys;
  /** Where the keys apply, e.g. "editor", "!input" or "vim.normal || explorer" */
  when?: string;
  /** Set for actions of a container: they only run while that container has the focus */
  container?: string;
  /** Runs once however long the key is held */
  noRepeat?: boolean;
  /** Makes no sense on phones, e.g. splitting panes */
  desktopOnly?: boolean;
  run: (ctx: NibCommandContext) => void | Promise<void>;
}

export interface NibCommandContext {
  getEditorView: () => EditorView | null;
  getActiveFilePath: () => string | null;
}

export type NibSettingValue = boolean | number | string | string[];

interface NibSettingBase {
  key: string;
  label: string;
  /** Extra words that find the setting in search */
  keywords?: string;
  /** Show the setting on one platform only */
  platform?: "desktop" | "mobile";
}

/** A setting a container declares; Nib draws the control and stores the value in config.toml. */
export type NibContainerSetting =
  | (NibSettingBase & { type: "toggle"; default: boolean })
  | (NibSettingBase & {
      type: "select";
      default: string;
      options: Array<{ value: string; label: string }>;
    })
  | (NibSettingBase & { type: "number"; default: number; min?: number; max?: number; step?: number })
  | (NibSettingBase & { type: "text"; default: string; placeholder?: string })
  | (NibSettingBase & {
      type: "list";
      default: string[];
      placeholder?: string;
      /** Common values offered as chips */
      suggestions?: string[];
      /** Cleans up typed text; return "" to reject it */
      normalize?: (value: string) => string;
    })
  | (NibSettingBase & {
      /** Draws its own control */
      type: "custom";
      default: NibSettingValue;
      mount: (
        el: HTMLElement,
        field: { get: () => NibSettingValue; set: (value: NibSettingValue) => void },
      ) => void | Disposable;
    });

export interface NibContainerSettings {
  get: <T extends NibSettingValue>(key: string) => T;
  set: (key: string, value: NibSettingValue) => Promise<void>;
  onChange: (handler: () => void) => Disposable;
}

/** Something the user can do inside a container, with keys that can be changed in Settings. */
export interface NibContainerAction {
  id: string;
  title: string;
  keys?: NibPresetKeys;
  noRepeat?: boolean;
}

export interface NibContainerMountContext {
  containerId: string;
  paneId: string;
  api: NibPluginAPI;
  settings: NibContainerSettings;
  /** Connects the actions declared in the definition to this instance of the container */
  onAction: (handlers: Record<string, () => void>) => void;
}

export interface NibContainerDefinition {
  kind: string;
  title: string;
  description?: string;
  keywords?: string[];
  /** SVG markup, drawn at the size of the surrounding icons */
  icon?: string;
  singleton?: boolean;
  settings?: NibContainerSetting[];
  actions?: NibContainerAction[];
  mount: (el: HTMLElement, ctx: NibContainerMountContext) => void | Disposable;
}

export interface NibBlock {
  /** What is between the fences */
  text: string;
  path: string | null;
}

export interface NibBlockHandle {
  /** The text or the note's path has changed */
  update: (block: NibBlock) => void;
  destroy: () => void;
}

/** Draws the code blocks of one language in place of their text. */
export interface NibBlockRenderer {
  lang: string;
  mount: (
    el: HTMLElement,
    block: NibBlock & {
      /** Replaces what is between the fences */
      write: (text: string) => void;
      /** Something is drawn, so the block no longer has to keep the height it had last time */
      ready: () => void;
    },
  ) => NibBlockHandle;
}

export interface NibStatusBarItem {
  id: string;
  text: string;
  title?: string;
  align?: "left" | "right";
  onClick?: () => void;
}

export interface NibWorkspaceEventMap {
  "file:open": { path: string };
  "file:save": { path: string };
  /** Notes were saved, synced, created, moved or deleted */
  "notes:change": Record<string, never>;
  "editor:change": { path: string | null; content: string };
  "layout:change": { activePaneId: string; focusedPanel: string };
  "session:switch": { sessionId: string; name: string };
  "session:save": { sessionId: string; name: string };
  "config:change": { config: AppConfig };
}

export type NibWorkspaceEventName = keyof NibWorkspaceEventMap;

export interface NibWorkspaceLayoutSnapshot {
  rootDir: string | null;
  activePaneId: string;
  focusedPanel: string;
  activeFilePath: string | null;
  panes: Array<{ id: string; panel: string; activeContainerId: string | null }>;
  containers: Array<{ id: string; kind: string; paneId: string; title: string; path?: string | null }>;
}

export interface NibHostBridge {
  getEditorView: () => EditorView | null;
  getContent: () => string;
  setContent: (next: string) => void;
  getRootDir: () => string | null;
  getActiveFilePath: () => string | null;
  openFile: (path: string, line?: number) => Promise<void>;
  getLayout: () => NibWorkspaceLayoutSnapshot;
  togglePanel: (panel: "left" | "right" | "bottom") => Promise<void>;
  splitPane: (paneId?: string) => void;
  openContainer: (kind: string, paneId?: string) => void;
  listSessions: () => Promise<SessionStoreData>;
  getCurrentSession: () => SessionRecord;
  saveSessionSnapshot: (name?: string) => Promise<SessionRecord>;
  restoreSession: (sessionId: string) => Promise<void>;
  createNamedSession: (name: string, fromCurrent?: boolean) => Promise<SessionRecord>;
  deleteSession: (sessionId: string) => Promise<void>;
  showToast: (message: string) => void;
  getConfig: () => AppConfig;
  updateConfig: (next: AppConfig) => Promise<void>;
}

/**
 * Obsidian / VS Code inspired public Plugin API exposed to extensions (and `window.nib`).
 */
export interface NibPluginAPI {
  readonly version: string;
  /** Backwards-compatible shorthands */
  registerCommand: (command: NibCommand) => Disposable;
  registerEditorExtension: (id: string, extension: Extension) => Disposable;

  commands: {
    register: (command: NibCommand) => Disposable;
    execute: (id: string) => Promise<boolean>;
    list: () => NibCommand[];
  };

  containers: {
    register: (definition: NibContainerDefinition) => Disposable;
    list: () => Array<Pick<NibContainerDefinition, "kind" | "title" | "description" | "settings">>;
    settings: (kind: string) => NibContainerSettings;
  };

  editor: {
    registerExtension: (id: string, extension: Extension) => Disposable;
    getActiveView: () => EditorView | null;
    getContent: () => string;
    setContent: (content: string) => void;
  };

  workspace: {
    getRootDir: () => string | null;
    getActiveFilePath: () => string | null;
    openFile: (path: string, line?: number) => Promise<void>;
    getLayout: () => NibWorkspaceLayoutSnapshot;
    togglePanel: (panel: "left" | "right" | "bottom") => Promise<void>;
    splitPane: (paneId?: string) => void;
    openContainer: (kind: string, paneId?: string) => void;
    on: <K extends NibWorkspaceEventName>(
      event: K,
      handler: (payload: NibWorkspaceEventMap[K]) => void,
    ) => Disposable;
  };

  sessions: {
    list: () => Promise<SessionStoreData>;
    getCurrent: () => SessionRecord | null;
    saveSnapshot: (name?: string) => Promise<SessionRecord | null>;
    restore: (sessionId: string) => Promise<void>;
    createNamed: (name: string, fromCurrent?: boolean) => Promise<SessionRecord | null>;
    delete: (sessionId: string) => Promise<void>;
  };

  ui: {
    showToast: (message: string) => void;
    registerStatusBarItem: (item: NibStatusBarItem) => Disposable;
  };

  config: {
    get: () => AppConfig | null;
    update: (next: AppConfig) => Promise<void>;
  };
}

export interface NibPlugin {
  manifest: NibPluginManifest;
  activate: (api: NibPluginAPI) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

declare global {
  interface Window {
    nib?: {
      api: NibPluginAPI;
      registerPlugin: (plugin: NibPlugin) => Promise<void>;
      unregisterPlugin: (pluginId: string) => Promise<void>;
    };
  }
}
