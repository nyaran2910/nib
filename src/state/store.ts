import { applyPalettes } from "./themes";
import { indentLess, indentMore, moveLineDown, moveLineUp, redo, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { createMemo, createSignal } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ContextMenuItem, ContextMenuState } from "../components/ContextMenu";
import type { CursorMetrics } from "../editor/createEditor";
import type { VimModeLabel } from "../editor/vimExtension";
import { ContainerIcon } from "../containers/ContainerIcon";
import { containerCatalog, containerDefinition } from "../containers/catalog";
import { readContainerSetting, withContainerSetting } from "../containers/settings";
import * as md from "../editor/markdownCommands";
import { RENDER_MODE_LABELS } from "../editor/renderModes";
import { setLanguageSetting, t } from "../i18n";
import { describeSync, translateError } from "../i18n/messages";
import { createKeymap } from "../keymap";
import { drawerOf, placeInDrawer, type DrawerSide } from "../mobile/layout";
import { linkAt } from "../editor/links";
import { pluginRegistry } from "../plugins/registry";
import type { NibCommand, NibSettingValue } from "../plugins/types";
import { isMobileUI } from "../utils/longPress";
import {
  DEFAULT_CONFIG,
  DEFAULT_VAULT_INFO,
  clearGithubToken,
  clearR2Credentials,
  confirmDialog,
  copyPaths,
  createFolder,
  createNote,
  deleteNote,
  getConfig,
  getConfigPaths,
  getLocalState,
  getStorageCredentialsStatus,
  getVaultInfo,
  getWindowLaunchTarget,
  HISTORY_REPO_HAS_FILES,
  installCli,
  makeNibDefaultForMarkdown,
  isTauriRuntime,
  keepWindowState,
  listTrashedImages,
  migrateLocalImagesToR2,
  movePaths,
  openInDefaultApp,
  openNewWindow,
  pickFolderDialog,
  pickNoteDialog,
  pollVault,
  removeVault,
  reportCommands,
  saveVaultHistory,
  setCurrentVault,
  setOnboardingDone,
  purgeExpiredTrash,
  readDirectoryTree,
  readNote,
  rereadNote,
  refreshDirectoryTree,
  renamePath,
  revealInFileManager,
  saveGlobalConfig,
  saveLocalState,
  saveR2Credentials,
  setupVault,
  switchBranch,
  syncVaultNow,
  takeIntents,
  takeWindowState,
  unwatchDirectory,
  updateVaultSettings,
  updateWindowState,
  writeNote,
  type AppConfig,
  type ConfigPathsInfo,
  type FileNode,
  type InheritedPanelLayout,
  type LineNumberMode,
  type R2MigrationResult,
  type RenderMode,
  type SearchMode,
  type SetupVaultPayload,
  type StorageCredentialsStatus,
  type SyncResult,
  type VaultInfo,
  type VaultSettingsPatch,
  type WindowState,
} from "./ipc";
import { createNoteCommands, type QuickPickRequest } from "./noteCommands";
import { createNoteHistory } from "./noteHistory";
import { openNoteLink } from "./openLink";

/**
 * Official Nib UI Hierarchy:
 *   Window -> Panel ("left" | "center" | "right" | "bottom")
 *          -> Pane (tmux-style split regions inside a Panel; starts with 1, splittable to N)
 *          -> Container (tabs inside a Pane: "editor" | "explorer" | "properties" | plugin containers)
 */
export type PanelId = "left" | "center" | "right" | "bottom";
export type ContainerKind = "editor" | "explorer" | "properties" | (string & {});

export interface PaneNode {
  id: string;
  panel: PanelId;
  activeContainerId: string | null;
}

export interface ContainerTab {
  id: string;
  kind: ContainerKind;
  paneId: string;
  title: string;
  path?: string | null;
  content?: string;
  dirty?: boolean;
  isBlank?: boolean;
  contentRev?: number;
  /** The file was deleted elsewhere; the text is kept here, read-only, until restored or closed */
  missing?: boolean;
}

export type PaneDropPosition = "center" | "left" | "right" | "top" | "bottom";
export type SplitDirection = "horizontal" | "vertical";

export type CenterLayoutNode =
  | { type: "leaf"; paneId: string }
  | { type: "split"; id: string; direction: SplitDirection; children: CenterLayoutNode[] };

export interface ContainerDragState {
  containerId: string;
  title: string;
  kind: ContainerKind;
  x: number;
  y: number;
  hoverPaneId: string | null;
  hoverPanel: PanelId | null;
  dropPosition: PaneDropPosition | null;
  outsideWindow: boolean;
}

/** What the rest of the app can do with a note's editor */
export interface EditorHandle {
  view: EditorView;
  focus: () => void;
  insertImages: (files: File[]) => void;
  /** Puts the cursor in the title with the whole name selected */
  editTitle: () => void;
}

/** Where the settings window opens */
export interface SettingsTarget {
  section?: string;
  /** A container kind: opens its group of settings */
  container?: string;
}

export type PanelResizeDirection = "grow" | "shrink" | "left" | "right" | "up" | "down";

let idSequence = 0;
const nextUid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${++idSequence}`;

function splitCenterLayout(
  node: CenterLayoutNode,
  targetPaneId: string,
  newPaneId: string,
  direction: SplitDirection,
  position: "before" | "after",
): CenterLayoutNode {
  if (node.type === "leaf") {
    if (node.paneId !== targetPaneId) return node;
    const newLeaf: CenterLayoutNode = { type: "leaf", paneId: newPaneId };
    return {
      type: "split",
      id: nextUid("split"),
      direction,
      children: position === "before" ? [newLeaf, node] : [node, newLeaf],
    };
  }
  const directIdx = node.children.findIndex(
    (c) => c.type === "leaf" && c.paneId === targetPaneId,
  );
  if (directIdx >= 0 && node.direction === direction) {
    const newLeaf: CenterLayoutNode = { type: "leaf", paneId: newPaneId };
    const at = position === "before" ? directIdx : directIdx + 1;
    return {
      ...node,
      children: [...node.children.slice(0, at), newLeaf, ...node.children.slice(at)],
    };
  }
  let changed = false;
  const nextChildren = node.children.map((child) => {
    const updated = splitCenterLayout(child, targetPaneId, newPaneId, direction, position);
    if (updated !== child) changed = true;
    return updated;
  });
  return changed ? { ...node, children: nextChildren } : node;
}

function removeCenterLayoutLeaf(
  node: CenterLayoutNode,
  paneId: string,
): CenterLayoutNode | null {
  if (node.type === "leaf") {
    return node.paneId === paneId ? null : node;
  }
  const nextChildren: CenterLayoutNode[] = [];
  for (const child of node.children) {
    const pruned = removeCenterLayoutLeaf(child, paneId);
    if (pruned) nextChildren.push(pruned);
  }
  if (nextChildren.length === 0) return null;
  if (nextChildren.length === 1) return nextChildren[0];
  return { ...node, children: nextChildren };
}

function collectCenterLayoutLeaves(node: CenterLayoutNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return node.children.flatMap((c) => collectCenterLayoutLeaves(c));
}

function buildCenterLayoutFromPanes(centerPaneIds: string[]): CenterLayoutNode {
  if (centerPaneIds.length <= 1) {
    return { type: "leaf", paneId: centerPaneIds[0] ?? "pane-main-1" };
  }
  return {
    type: "split",
    id: nextUid("split"),
    direction: "horizontal",
    children: centerPaneIds.map((paneId) => ({ type: "leaf", paneId })),
  };
}

function validateCenterLayout(raw: unknown, validPaneIds: Set<string>): CenterLayoutNode | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.type === "leaf" && typeof obj.paneId === "string") {
    return validPaneIds.has(obj.paneId) ? { type: "leaf", paneId: obj.paneId } : null;
  }
  if (
    obj.type === "split" &&
    (obj.direction === "horizontal" || obj.direction === "vertical") &&
    Array.isArray(obj.children)
  ) {
    const children: CenterLayoutNode[] = [];
    for (const c of obj.children) {
      const parsed = validateCenterLayout(c, validPaneIds);
      if (parsed) children.push(parsed);
    }
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return {
      type: "split",
      id: typeof obj.id === "string" ? obj.id : nextUid("split"),
      direction: obj.direction,
      children,
    };
  }
  return null;
}

function makeEmptyEditorContainer(paneId: string): ContainerTab {
  return {
    id: nextUid("container-editor"),
    kind: "editor",
    paneId,
    path: null,
    title: "New tab",
    content: "",
    dirty: false,
    isBlank: true,
  };
}

const twoDigits = (n: number): string => String(n).padStart(2, "0");
const localDate = (now = new Date()): string =>
  `${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}`;
const localTime = (now = new Date()): string =>
  `${twoDigits(now.getHours())}:${twoDigits(now.getMinutes())}`;

function titleFromPath(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.(md|markdown)$/i, "");
}

const PANEL_TITLES: Record<PanelId, string> = {
  left: "Left Panel",
  center: "Main Panel",
  right: "Right Panel",
  bottom: "Bottom Panel",
};

/** The window's folder is the root of a vault that syncs with GitHub or R2. */
const isRemoteVault = (info: VaultInfo): boolean =>
  info.state.initialized && (info.state.mode === "github" || info.state.mode === "r2");

const DESKTOP_CATEGORIES = new Set(["Pane", "Panel", "Window"]);
const DESKTOP_COMMANDS = new Set([
  "nib:move-container-next-pane",
  "nib:remove-container",
  "nib:reveal-note",
  "nib:open-note-external",
  "nib:open-note-window",
  "nib:open-folder",
  "nib:open-note",
  "nib:install-cli",
  "nib:default-markdown-app",
  "nib:welcome",
  "nib:toggle-topbar",
  "nib:toggle-statusbar",
  "nib:toggle-vim",
  "nib:cycle-line-numbers",
  "nib:explorer-change-dir",
  "nib:shortcuts",
]);
const isDesktopCommand = ({ id, category }: NibCommand): boolean =>
  DESKTOP_CATEGORIES.has(category ?? "") || DESKTOP_COMMANDS.has(id);

export function createWindowStore() {
  const [config, setConfig] = createSignal<AppConfig>(structuredClone(DEFAULT_CONFIG));
  const [configPaths, setConfigPaths] = createSignal<ConfigPathsInfo>({
    global_config_file: "~/.config/nib/config.toml",
    local_state_file: "~/.local/state/nib/state.json",
    folder_config_file: null,
  });
  const [r2CredsStatus, setR2CredsStatus] = createSignal<StorageCredentialsStatus>({
    has_access_key_id: false,
    access_key_id_preview: null,
    has_secret_access_key: false,
    has_github_token: false,
    github_token_preview: null,
  });
  const [vaultInfo, setVaultInfo] = createSignal<VaultInfo>(structuredClone(DEFAULT_VAULT_INFO));
  const [vaultSetupOpen, setVaultSetupOpen] = createSignal<boolean>(false);
  /** The vault the setup screen changes; `null` adds a new one */
  const [vaultSetupTarget, setVaultSetupTarget] = createSignal<string | null>(null);
  /** The Open prompt in the middle of the window: a note, or a folder */
  const [pathPrompt, setPathPrompt] = createSignal<"file" | "folder" | null>(null);
  /** Desktop welcome guide in the top-left corner */
  const [onboardingOpen, setOnboardingOpen] = createSignal<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = createSignal<boolean>(false);
  const [changeDirModalOpen, setChangeDirModalOpen] = createSignal<boolean>(false);
  const [contextMenu, setContextMenu] = createSignal<ContextMenuState | null>(null);
  const openContextMenu = (
    x: number,
    y: number,
    items: ContextMenuItem[],
    side?: ContextMenuState["side"],
  ) => {
    setContextMenu({ x, y, items, side });
  };
  const closeContextMenu = () => setContextMenu(null);
  const [syncStatus, setSyncStatus] = createSignal<"idle" | "syncing" | "ok" | "error">("idle");
  const [syncMessage, setSyncMessage] = createSignal<string | null>(null);
  const [rootDir, setRootDir] = createSignal<string | null>(null);
  const [fileTree, setFileTree] = createSignal<FileNode[]>([]);
  const [explorerRootDir, setExplorerRootDir] = createSignal<string | null>(null);
  const [explorerCustomTree, setExplorerCustomTree] = createSignal<FileNode[]>([]);

  const explorerDir = () => explorerRootDir() ?? rootDir();
  const explorerTree = () => (explorerRootDir() ? explorerCustomTree() : fileTree());

  // Initial Panel -> Pane -> Container tree
  const initialEditor = makeEmptyEditorContainer("pane-main-1");
  const initialPanes: PaneNode[] = [
    { id: "pane-left-1", panel: "left", activeContainerId: "container-explorer" },
    { id: "pane-main-1", panel: "center", activeContainerId: initialEditor.id },
    { id: "pane-right-1", panel: "right", activeContainerId: null },
    { id: "pane-bottom-1", panel: "bottom", activeContainerId: null },
  ];
  const initialContainers: ContainerTab[] = [
    { id: "container-explorer", kind: "explorer", paneId: "pane-left-1", title: "Explorer" },
    { id: "container-properties", kind: "properties", paneId: "pane-left-1", title: "Properties" },
    initialEditor,
  ];

  const [panes, setPanes] = createSignal<PaneNode[]>(initialPanes);
  const [centerLayout, setCenterLayout] = createSignal<CenterLayoutNode>({
    type: "leaf",
    paneId: "pane-main-1",
  });
  const [containers, setContainers] = createSignal<ContainerTab[]>(initialContainers);
  const [activePaneId, setActivePaneId] = createSignal<string>("pane-main-1");
  const [lastPaneByPanel, setLastPaneByPanel] = createSignal<Record<PanelId, string>>({
    left: "pane-left-1",
    center: "pane-main-1",
    right: "pane-right-1",
    bottom: "pane-bottom-1",
  });
  const [activeEditorId, setActiveEditorId] = createSignal<string>(initialEditor.id);
  const [dragState, setDragState] = createSignal<ContainerDragState | null>(null);
  const [fileLoadVersion, setFileLoadVersion] = createSignal<number>(0);

  const [isMobile, setIsMobile] = createSignal<boolean>(isMobileUI());
  const [leftVisible, setLeftVisible] = createSignal<boolean>(!isMobileUI());
  const [rightVisible, setRightVisible] = createSignal<boolean>(false);
  const [bottomVisible, setBottomVisible] = createSignal<boolean>(false);
  const [leftPanelWidth, setLeftPanelWidth] = createSignal<number>(DEFAULT_CONFIG.appearance.sidebar_width);
  const [rightPanelWidth, setRightPanelWidth] = createSignal<number>(DEFAULT_CONFIG.appearance.sidebar_width);
  const [bottomPanelHeight, setBottomPanelHeight] = createSignal<number>(220);
  const [paneWeights, setPaneWeights] = createSignal<Record<string, number>>({});
  const [mobileTabsOpen, setMobileTabsOpen] = createSignal<boolean>(false);

  const paneWeight = (paneId: string): number => paneWeights()[paneId] ?? 1;
  let lastDragFinishedAt = 0;
  const wasJustDragged = () => Date.now() - lastDragFinishedAt < 180;

  // Derived helpers
  const panesInPanel = (panel: PanelId) => panes().filter((p) => p.panel === panel);
  const containersInPane = (paneId: string) => containers().filter((c) => c.paneId === paneId);
  const getPane = (paneId: string) => panes().find((p) => p.id === paneId);
  const panelOfPane = (paneId: string): PanelId => getPane(paneId)?.panel ?? "center";
  const focusedPanel = (): PanelId => panelOfPane(activePaneId());

  const activeContainerInPane = (paneId: string): ContainerTab | undefined => {
    const pane = getPane(paneId);
    const list = containersInPane(paneId);
    if (!pane) return list[0];
    return list.find((c) => c.id === pane.activeContainerId) ?? list[0];
  };

  const editorContainers = createMemo(() => containers().filter((c) => c.kind === "editor"));
  const activeEditorContainer = createMemo<ContainerTab | undefined>(() => {
    const eds = editorContainers();
    return eds.find((c) => c.id === activeEditorId()) ?? eds[0];
  });

  const activeFilePath = () => activeEditorContainer()?.path ?? null;
  const content = () => activeEditorContainer()?.content ?? "";
  const dirty = () => activeEditorContainer()?.dirty ?? false;

  const updateContainer = (id: string, patch: Partial<ContainerTab>) => {
    setContainers((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const updatePane = (id: string, patch: Partial<PaneNode>) => {
    setPanes((prev) => {
      const cur = prev.find((p) => p.id === id);
      if (!cur) return prev;
      if (
        (patch.panel === undefined || patch.panel === cur.panel) &&
        (patch.activeContainerId === undefined || patch.activeContainerId === cur.activeContainerId)
      ) {
        return prev;
      }
      return prev.map((p) => (p.id === id ? { ...p, ...patch } : p));
    });
  };

  const setContent = (next: string) => {
    const ed = activeEditorContainer();
    if (ed) updateContainer(ed.id, { content: next });
  };

  const setDirty = (next: boolean) => {
    const ed = activeEditorContainer();
    if (ed) updateContainer(ed.id, { dirty: next });
  };

  // Phones have one panel per side, each showing one of its containers
  const [drawerKind, setDrawerKind] = createSignal<Record<DrawerSide, string | null>>({
    left: null,
    right: null,
  });
  const closeDrawers = () => {
    setLeftVisible(false);
    setRightVisible(false);
  };
  const selectInDrawer = (kind: string) => {
    const side = drawerOf(config(), kind);
    if (side) setDrawerKind((prev) => ({ ...prev, [side]: kind }));
  };
  const openInDrawer = (kind: string) => {
    if (!drawerOf(config(), kind)) void updateConfig(placeInDrawer(config(), kind, "left"));
    selectInDrawer(kind);
    const side = drawerOf(config(), kind);
    setLeftVisible(side === "left");
    setRightVisible(side === "right");
  };
  const addToDrawer = (side: DrawerSide) =>
    setQuickPick({
      placeholder: t("Add to {panel}…", { panel: t(PANEL_TITLES[side]) }),
      items: containerCatalog()
        .filter((c) => c.kind !== "editor" && drawerOf(config(), c.kind) !== side)
        .map((c) => ({
          id: c.kind,
          label: t(c.title),
          detail: t(c.description ?? ""),
          keywords: (c.keywords ?? []).join(" "),
          icon: () => ContainerIcon({ kind: c.kind, size: 18 }),
        })),
      onPick: (kind) => {
        void updateConfig(placeInDrawer(config(), kind, side));
        openInDrawer(kind);
      },
    });

  const keymap = createKeymap(config);
  const containerSetting = <T extends NibSettingValue>(kind: string, key: string): T =>
    readContainerSetting<T>(config(), containerDefinition(kind), key);
  const setContainerSetting = (kind: string, key: string, value: NibSettingValue) =>
    updateConfig(withContainerSetting(config(), kind, key, value));

  // Focus bridges for Editor, Explorer, Properties, and empty Panes
  const editorHandles = new Map<string, EditorHandle>();
  const registerEditor = (containerId: string, handle: EditorHandle) => {
    editorHandles.set(containerId, handle);
  };
  const unregisterEditor = (containerId: string) => {
    editorHandles.delete(containerId);
  };
  const activeEditorHandle = () => editorHandles.get(activeEditorId());

  const isPanelVisible = (panel: PanelId): boolean => {
    if (panel === "center") return true;
    if (panel === "left") return leftVisible();
    if (panel === "right") return rightVisible();
    return bottomVisible();
  };

  const setPanelVisible = (panel: PanelId, visible: boolean) => {
    if (panel === "left") setLeftVisible(visible);
    else if (panel === "right") setRightVisible(visible);
    else if (panel === "bottom") setBottomVisible(visible);
  };

  const createPaneInPanel = (
    panel: PanelId,
    insert?: { refPaneId: string; position: "before" | "after" },
  ): PaneNode => {
    const node: PaneNode = {
      id: nextUid(`pane-${panel}`),
      panel,
      activeContainerId: null,
    };
    setPanes((prev) => {
      if (!insert) return [...prev, node];
      const idx = prev.findIndex((p) => p.id === insert.refPaneId);
      if (idx < 0) return [...prev, node];
      const at = insert.position === "before" ? idx : idx + 1;
      return [...prev.slice(0, at), node, ...prev.slice(at)];
    });
    return node;
  };

  const removeCenterPaneFromLayout = (removedPaneId: string) => {
    const remainingCenter = panesInPanel("center").filter((p) => p.id !== removedPaneId);
    setCenterLayout(
      (prev) =>
        removeCenterLayoutLeaf(prev, removedPaneId) ??
        buildCenterLayoutFromPanes(remainingCenter.map((p) => p.id)),
    );
  };

  const focusPane = (paneId: string, focusDom = true) => {
    const pane = getPane(paneId);
    if (!pane) return;
    if (!isPanelVisible(pane.panel)) {
      setPanelVisible(pane.panel, true);
    }
    if (activePaneId() !== pane.id) {
      setActivePaneId(pane.id);
    }
    if (lastPaneByPanel()[pane.panel] !== pane.id) {
      setLastPaneByPanel((prev) => ({ ...prev, [pane.panel]: pane.id }));
    }

    const active = activeContainerInPane(pane.id);
    if (active) {
      if (pane.activeContainerId !== active.id) {
        updatePane(pane.id, { activeContainerId: active.id });
      }
      if (active.kind === "editor") {
        if (activeEditorId() !== active.id) {
          setActiveEditorId(active.id);
        }
        if (focusDom) {
          queueMicrotask(() => editorHandles.get(active.id)?.focus());
        }
      }
    }
  };

  const focusMainPanel = () => {
    const mainPanes = panesInPanel("center");
    const preferred =
      mainPanes.find((p) => p.id === lastPaneByPanel().center) ?? mainPanes[0];
    if (preferred) {
      focusPane(preferred.id);
      return;
    }
    const ed = activeEditorContainer();
    if (ed) focusPane(ed.paneId);
  };

  /** On mobile, focus means keyboard: only `raiseKeyboard` (or a tap into the note) brings it up */
  const focusActiveEditor = (raiseKeyboard = false) => {
    const ed = activeEditorContainer();
    if (!ed) {
      focusMainPanel();
      return;
    }
    const panel = panelOfPane(ed.paneId);
    setPanelVisible(panel, true);
    updatePane(ed.paneId, { activeContainerId: ed.id });
    setActivePaneId(ed.paneId);
    setLastPaneByPanel((prev) => ({ ...prev, [panel]: ed.paneId }));
    if (raiseKeyboard || !isMobileUI()) queueMicrotask(() => editorHandles.get(ed.id)?.focus());
  };

  /**
   * Master Panel Toggle-and-Focus state machine (for Left / Right / Bottom Panels):
   * 1. Closed              -> open Panel & focus it
   * 2. Open & unfocused    -> focus Panel
   * 3. Open & focused      -> close Panel & return focus to Main Panel
   */
  const togglePanel = async (panel: "left" | "right" | "bottom") => {
    if (!isPanelVisible(panel)) {
      setPanelVisible(panel, true);
      let pane =
        panesInPanel(panel).find((p) => p.id === lastPaneByPanel()[panel]) ??
        panesInPanel(panel)[0];
      if (!pane) pane = createPaneInPanel(panel);
      focusPane(pane.id);
      if (panel === "left") {
        const local = await getLocalState();
        await saveLocalState({ ...local, sidebar_visible: true });
      }
      return;
    }

    if (focusedPanel() !== panel) {
      let pane =
        panesInPanel(panel).find((p) => p.id === lastPaneByPanel()[panel]) ??
        panesInPanel(panel)[0];
      if (!pane) pane = createPaneInPanel(panel);
      focusPane(pane.id);
      return;
    }

    setPanelVisible(panel, false);
    focusMainPanel();
    if (panel === "left") {
      const local = await getLocalState();
      await saveLocalState({ ...local, sidebar_visible: false });
    }
  };

  /** Simple visibility toggle for pointer/icon clicks (header toggle button & mobile drawer). */
  const togglePanelVisibility = async (panel: "left" | "right" | "bottom") => {
    const next = !isPanelVisible(panel);
    setPanelVisible(panel, next);
    if (!next && focusedPanel() === panel) {
      focusMainPanel();
    }
    if (panel === "left") {
      const local = await getLocalState();
      await saveLocalState({ ...local, sidebar_visible: next });
    }
  };

  const [settingsOpen, setSettingsOpen] = createSignal<boolean>(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal<boolean>(false);
  const [searchModalOpen, setSearchModalOpen] = createSignal<boolean>(false);
  const [statusbarCommandShown, setStatusbarCommandShown] = createSignal<boolean>(false);
  const [searchMode, setSearchMode] = createSignal<SearchMode>("omni");
  const [settingsTarget, setSettingsTarget] = createSignal<SettingsTarget>({});
  const [quickPick, setQuickPick] = createSignal<QuickPickRequest | null>(null);
  /** A new object each time, so revealing the same note twice works */
  const [revealRequest, setRevealRequest] = createSignal<{ path: string } | null>(null);
  const [pendingJumpLine, setPendingJumpLine] = createSignal<number | null>(null);
  const [toast, setToast] = createSignal<string | null>(null);
  const [trashedCount, setTrashedCount] = createSignal<number>(0);
  const [sidebarCreateMode, setSidebarCreateMode] = createSignal<"note" | "folder" | null>(null);

  let toastTimer: number | undefined;
  const autoSaveTimers = new Map<string, number>();
  let windowSyncTimer: number | undefined;

  const clearAutoSave = (containerId: string) => {
    const t = autoSaveTimers.get(containerId);
    if (t !== undefined) {
      window.clearTimeout(t);
      autoSaveTimers.delete(containerId);
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToast(null), 2200);
  };

  const [vimMode, setVimMode] = createSignal<VimModeLabel>("NORMAL");
  const [cursor, setCursor] = createSignal<CursorMetrics>({
    line: 1,
    col: 1,
    words: 0,
    chars: 0,
    canUndo: false,
    canRedo: false,
  });

  let followingSystemTheme = false;
  const followSystemTheme = () => {
    const root = document.documentElement;
    const win = getCurrentWindow();
    void win
      .theme()
      .then((theme) => {
        if (theme && root.hasAttribute("data-theme-auto")) root.setAttribute("data-theme", theme);
      })
      .catch(() => {});
    if (followingSystemTheme) return;
    followingSystemTheme = true;
    void win
      .onThemeChanged(({ payload }) => {
        if (root.hasAttribute("data-theme-auto")) root.setAttribute("data-theme", payload);
      })
      .catch(() => {});
  };

  const applyThemeTokens = (cfg: AppConfig) => {
    void applyPalettes(cfg.appearance);
    setLanguageSetting(cfg.language);
    try {
      localStorage.setItem("nib:theme", cfg.appearance.theme);
    } catch {
      // Ignore storage failures in restricted contexts
    }
    const root = document.documentElement;
    if (cfg.appearance.theme === "light" || cfg.appearance.theme === "dark") {
      root.setAttribute("data-theme", cfg.appearance.theme);
      root.removeAttribute("data-theme-auto");
    } else if (isTauriRuntime() && !isMobile()) {
      // "System": follow the window's own appearance, set explicitly so the page never depends on
      // a web view that has not learnt the system appearance yet
      root.setAttribute("data-theme-auto", "1");
      followSystemTheme();
    } else {
      // WKWebView tracks live iOS appearance through prefers-color-scheme.
      root.removeAttribute("data-theme");
      root.removeAttribute("data-theme-auto");
    }
    if (isTauriRuntime()) {
      const nativeTheme =
        cfg.appearance.theme === "light" || cfg.appearance.theme === "dark"
          ? cfg.appearance.theme
          : null;
      void getCurrentWindow().setTheme(nativeTheme).catch(() => {});
    }
    root.dataset.animations = cfg.appearance.animations !== false ? "on" : "off";
    root.style.setProperty("--nib-font-sans", cfg.editor.font_family);
    root.style.setProperty("--nib-font-mono", cfg.editor.mono_font_family);
    root.style.setProperty("--nib-editor-font-size", `${cfg.editor.font_size}px`);
    root.style.setProperty("--nib-editor-line-height", String(cfg.editor.line_height));
  };

  /** Makes `folder` the window's root. When it is a vault's root the vault syncs; a subfolder of a
   * vault is just a folder. */
  const loadFolder = async (folder: string, opts: { sync?: boolean } = {}) => {
    const prev = rootDir();
    if (prev && prev !== folder) {
      await unwatchDirectory(prev);
    }
    try {
      const [tree, effConfig, paths, local, info] = await Promise.all([
        readDirectoryTree(folder),
        getConfig(folder),
        getConfigPaths(folder),
        getLocalState(),
        getVaultInfo(folder),
      ]);
      setRootDir(folder);
      setFileTree(tree);
      setConfig(effConfig);
      setConfigPaths(paths);
      applyThemeTokens(effConfig);
      setVaultInfo(info);
      setSyncStatus("idle");
      setSyncMessage(null);

      const recent = [folder, ...local.recent_paths.filter((p) => p !== folder)].slice(0, 10);
      await saveLocalState({ ...local, recent_paths: recent });
      if (info.state.initialized && info.state.id) {
        void setCurrentVault(info.state.id);
        if (opts.sync !== false && isRemoteVault(info) && info.state.sync_on_startup) void syncNow(true);
      }
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const setExplorerDirectory = async (dir: string | null): Promise<boolean> => {
    const raw = dir ? dir.trim() : null;
    if (!raw) {
      setExplorerRootDir(null);
      setExplorerCustomTree([]);
      return true;
    }
    const normTarget = raw.replace(/\/+$/, "") || "/";
    const normRoot = rootDir()?.replace(/\/+$/, "") || null;
    if (normRoot && normTarget === normRoot) {
      setExplorerRootDir(null);
      setExplorerCustomTree([]);
      showToast(t("Explorer: {name}", { name: normRoot.split("/").pop() || normRoot }));
      return true;
    }
    try {
      // Uses refreshDirectoryTree so process rootDir / search index / watchers stay on workspace root
      const tree = await refreshDirectoryTree(normTarget);
      // Infer canonical directory path from first child if `~` was passed, else keep normalized input
      let resolvedDir = normTarget;
      if (normTarget.startsWith("~") && tree.length > 0) {
        const firstPath = tree[0].path;
        const slash = firstPath.lastIndexOf("/");
        if (slash > 0) resolvedDir = firstPath.slice(0, slash);
      }
      if (normRoot && resolvedDir === normRoot) {
        setExplorerRootDir(null);
        setExplorerCustomTree([]);
      } else {
        setExplorerRootDir(resolvedDir);
        setExplorerCustomTree(tree);
      }
      showToast(t("Explorer: {name}", { name: resolvedDir.split("/").pop() || resolvedDir }));
      return true;
    } catch (err) {
      showToast(translateError(err));
      return false;
    }
  };

  const explorerGoUp = async () => {
    const cur = explorerDir();
    if (!cur) return;
    const trimmed = cur.replace(/\/+$/, "");
    const slash = trimmed.lastIndexOf("/");
    if (slash < 0) return;
    const parent = slash === 0 ? "/" : trimmed.slice(0, slash);
    if (parent === trimmed) return;
    await setExplorerDirectory(parent);
  };

  const resetExplorerDirectory = () => {
    if (!explorerRootDir()) return;
    setExplorerRootDir(null);
    setExplorerCustomTree([]);
    showToast(t("Explorer reset to workspace root"));
  };

  const openChangeDirModal = () => {
    setSearchModalOpen(false);
    setCommandPaletteOpen(false);
    setSettingsOpen(false);
    setShortcutsOpen(false);
    setVaultSetupOpen(false);
    setChangeDirModalOpen(true);
  };

  const refreshTree = async () => {
    const dir = rootDir();
    if (dir) {
      try {
        const tree = await refreshDirectoryTree(dir);
        setFileTree(tree);
      } catch {
        // Directory may have been moved or unmounted
      }
    }
    const expDir = explorerRootDir();
    if (expDir) {
      try {
        const expTree = await refreshDirectoryTree(expDir);
        setExplorerCustomTree(expTree);
      } catch {
        // Explorer directory may have been moved or removed
      }
    }
    pluginRegistry.emit("notes:change", {});
  };

  const saveContainer = async (tab: ContainerTab, silent = false) => {
    if (tab.kind !== "editor" || !tab.path || tab.missing) return;
    clearAutoSave(tab.id);
    const savedPath = tab.path;
    const savedContent = tab.content ?? "";
    const savedRev = tab.contentRev ?? 0;
    const saved = await writeNote(savedPath, savedContent);
    const latest = containers().find((c) => c.id === tab.id);
    if (!latest || latest.path !== savedPath) return;
    if (!saved) {
      markNoteMissing(tab.id);
      return;
    }
    // Only mark clean if no newer edit occurred while IPC write was in flight
    if ((latest.contentRev ?? 0) === savedRev) {
      updateContainer(tab.id, { dirty: false });
    }
    pluginRegistry.emit("file:save", { path: savedPath });
    pluginRegistry.emit("notes:change", {});
    scheduleVaultPush();
    if (!silent) showToast(t("Saved"));
  };

  const markNoteMissing = (containerId: string) => {
    clearAutoSave(containerId);
    updateContainer(containerId, { missing: true });
  };

  /** Writes a note that was deleted elsewhere back to its original place. */
  const restoreMissingNote = async (containerId: string) => {
    const tab = containers().find((c) => c.id === containerId);
    if (!tab?.path || !tab.missing) return;
    try {
      await writeNote(tab.path, tab.content ?? "", true);
      updateContainer(containerId, { missing: false, dirty: false });
      await refreshTree();
    } catch (err) {
      showToast(translateError(err));
    }
  };

  /** Brings every open note in line with its file after a sync or a change made outside Nib. */
  const reconcileOpenNotes = async () => {
    const open = editorContainers().filter((c) => c.path);
    await Promise.all(
      open.map(async (tab) => {
        let onDisk: string | null;
        try {
          onDisk = await rereadNote(tab.path!);
        } catch {
          return;
        }
        const now = containers().find((c) => c.id === tab.id);
        // Renamed, switched or edited while reading: the next save or reconcile settles it
        if (!now || now.path !== tab.path || now.contentRev !== tab.contentRev) return;
        if (onDisk === null) {
          if (!now.missing) markNoteMissing(now.id);
        } else if (!now.dirty && onDisk !== now.content) {
          updateContainer(now.id, {
            content: onDisk,
            missing: false,
            contentRev: (now.contentRev ?? 0) + 1,
          });
        } else if (now.missing) {
          updateContainer(now.id, { missing: false });
        }
      }),
    );
  };

  const saveActiveFile = async (silent = false) => {
    const tab = activeEditorContainer();
    if (!tab || !tab.path) return;
    await saveContainer(tab, silent);
  };

  const selectContainer = async (containerId: string, focus = true) => {
    const target = containers().find((c) => c.id === containerId);
    if (!target) return;

    const currentEd = activeEditorContainer();
    if (
      target.kind === "editor" &&
      currentEd &&
      currentEd.id !== target.id &&
      currentEd.dirty &&
      currentEd.path
    ) {
      await saveContainer(currentEd, true);
    }

    const panel = panelOfPane(target.paneId);
    if (!isPanelVisible(panel)) setPanelVisible(panel, true);
    updatePane(target.paneId, { activeContainerId: target.id });

    if (target.kind === "editor") {
      if (activeEditorId() !== target.id) {
        setActiveEditorId(target.id);
        setFileLoadVersion((v) => v + 1);
      }
    }
    if (focus) {
      if (activePaneId() !== target.paneId) setActivePaneId(target.paneId);
      if (lastPaneByPanel()[panel] !== target.paneId) {
        setLastPaneByPanel((prev) => ({ ...prev, [panel]: target.paneId }));
      }
      if (target.kind === "editor") {
        queueMicrotask(() => editorHandles.get(target.id)?.focus());
      }
    }
  };

  const moveContainerToPane = (containerId: string, targetPaneId: string) => {
    const container = containers().find((c) => c.id === containerId);
    const targetPane = getPane(targetPaneId);
    if (!container || !targetPane || container.paneId === targetPaneId) return;

    const sourcePaneId = container.paneId;
    const sourcePanel = panelOfPane(sourcePaneId);

    updateContainer(containerId, { paneId: targetPaneId });

    const remainingInSource = containersInPane(sourcePaneId);
    if (remainingInSource.length === 0) {
      if (sourcePanel === "center" && panesInPanel("center").length === 1) {
        const fresh = makeEmptyEditorContainer(sourcePaneId);
        setContainers((prev) => [...prev, fresh]);
        updatePane(sourcePaneId, { activeContainerId: fresh.id });
      } else if (panesInPanel(sourcePanel).length > 1) {
        if (sourcePanel === "center") removeCenterPaneFromLayout(sourcePaneId);
        setPanes((prev) => prev.filter((p) => p.id !== sourcePaneId));
      } else {
        updatePane(sourcePaneId, { activeContainerId: null });
      }
    } else {
      updatePane(sourcePaneId, { activeContainerId: remainingInSource[0].id });
    }

    updatePane(targetPaneId, { activeContainerId: containerId });
    setPanelVisible(targetPane.panel, true);
    setActivePaneId(targetPaneId);
    setLastPaneByPanel((prev) => ({ ...prev, [targetPane.panel]: targetPaneId }));
    if (container.kind === "editor") {
      setActiveEditorId(containerId);
      queueMicrotask(() => editorHandles.get(containerId)?.focus());
    }
  };

  const moveContainerToPanel = (containerId: string, targetPanel: PanelId) => {
    let targetPane =
      panesInPanel(targetPanel).find((p) => p.id === lastPaneByPanel()[targetPanel]) ??
      panesInPanel(targetPanel)[0];
    if (!targetPane) {
      targetPane = createPaneInPanel(targetPanel);
    }
    moveContainerToPane(containerId, targetPane.id);
  };

  const openEmptyTab = (targetPaneId?: string) => {
    const paneId =
      targetPaneId ??
      (focusedPanel() === "center" ? activePaneId() : lastPaneByPanel().center) ??
      panesInPanel("center")[0]?.id ??
      "pane-main-1";
    const panel = panelOfPane(paneId);
    const fresh = makeEmptyEditorContainer(paneId);
    setContainers((prev) => [...prev, fresh]);
    updatePane(paneId, { activeContainerId: fresh.id });
    setActiveEditorId(fresh.id);
    setPanelVisible(panel, true);
    setActivePaneId(paneId);
    setLastPaneByPanel((prev) => ({ ...prev, [panel]: paneId }));
    setFileLoadVersion((v) => v + 1);
    queueMicrotask(() => editorHandles.get(fresh.id)?.focus());
  };

  const canSplitPanel = (panel: PanelId): boolean => {
    if (panel === "center") return true;
    if (panel === "left" || panel === "right") return panesInPanel(panel).length < 2;
    return false;
  };

  const splitPane = (sourcePaneId?: string, direction: SplitDirection = "horizontal"): string | null => {
    const basePane = getPane(sourcePaneId ?? activePaneId()) ?? panesInPanel("center")[0];
    if (!basePane) return null;

    if (basePane.panel === "bottom") {
      showToast(t("Bottom panel uses tabs (splitting disabled)"));
      return null;
    }
    if (
      (basePane.panel === "left" || basePane.panel === "right") &&
      panesInPanel(basePane.panel).length >= 2
    ) {
      showToast(t("Side panels support up to 2 stacked panes"));
      return null;
    }

    const newPane = createPaneInPanel(basePane.panel, {
      refPaneId: basePane.id,
      position: "after",
    });

    if (basePane.panel === "center") {
      setCenterLayout((prev) =>
        splitCenterLayout(prev, basePane.id, newPane.id, direction, "after"),
      );
      const fresh = makeEmptyEditorContainer(newPane.id);
      setContainers((prev) => [...prev, fresh]);
      updatePane(newPane.id, { activeContainerId: fresh.id });
      setActiveEditorId(fresh.id);
    }

    setPanelVisible(basePane.panel, true);
    setActivePaneId(newPane.id);
    setLastPaneByPanel((prev) => ({ ...prev, [basePane.panel]: newPane.id }));
    setFileLoadVersion((v) => v + 1);
    return newPane.id;
  };

  const moveContainerToNewSplit = (
    containerId: string,
    targetPaneId: string,
    position: "left" | "right" | "top" | "bottom",
  ) => {
    const container = containers().find((c) => c.id === containerId);
    const targetPane = getPane(targetPaneId);
    if (!container || !targetPane) return;

    const targetPanel = targetPane.panel;
    if (targetPanel === "bottom") {
      moveContainerToPane(containerId, targetPaneId);
      return;
    }
    if (
      (targetPanel === "left" || targetPanel === "right") &&
      panesInPanel(targetPanel).length >= 2
    ) {
      moveContainerToPane(containerId, targetPaneId);
      return;
    }
    if (container.paneId === targetPaneId && containersInPane(targetPaneId).length <= 1) {
      return;
    }

    const insertPos = position === "left" || position === "top" ? "before" : "after";
    const newPane = createPaneInPanel(targetPanel, {
      refPaneId: targetPaneId,
      position: insertPos,
    });
    if (targetPanel === "center") {
      const dir: SplitDirection =
        position === "left" || position === "right" ? "horizontal" : "vertical";
      setCenterLayout((prev) => splitCenterLayout(prev, targetPaneId, newPane.id, dir, insertPos));
    }
    moveContainerToPane(containerId, newPane.id);
  };

  const visiblePanesOrdered = (): PaneNode[] => {
    const out: PaneNode[] = [];
    if (isPanelVisible("left")) out.push(...panesInPanel("left"));
    out.push(...panesInPanel("center"));
    if (isPanelVisible("bottom")) out.push(...panesInPanel("bottom"));
    if (isPanelVisible("right")) out.push(...panesInPanel("right"));
    return out;
  };

  const focusAdjacentPane = (delta: 1 | -1) => {
    const list = visiblePanesOrdered();
    if (list.length <= 1) return;
    const idx = list.findIndex((p) => p.id === activePaneId());
    const next = list[(idx < 0 ? 0 : idx + delta + list.length) % list.length];
    if (next) focusPane(next.id);
  };

  const focusPaneDirection = (dir: "left" | "right" | "up" | "down") => {
    const curPane = getPane(activePaneId());
    if (!curPane) return;
    const panel = curPane.panel;
    const siblings = panesInPanel(panel);
    const sIdx = siblings.findIndex((p) => p.id === curPane.id);

    if (dir === "up" || dir === "down") {
      if (panel === "left" || panel === "right") {
        const nextIdx = sIdx + (dir === "down" ? 1 : -1);
        if (nextIdx >= 0 && nextIdx < siblings.length) {
          focusPane(siblings[nextIdx].id);
          return;
        }
      }
      if (dir === "down" && panel === "center" && isPanelVisible("bottom")) {
        const b = panesInPanel("bottom")[0];
        if (b) focusPane(b.id);
        return;
      }
      if (dir === "up" && panel === "bottom") {
        focusMainPanel();
        return;
      }
      return;
    }

    if (panel === "center") {
      const nextIdx = sIdx + (dir === "right" ? 1 : -1);
      if (nextIdx >= 0 && nextIdx < siblings.length) {
        focusPane(siblings[nextIdx].id);
        return;
      }
      if (dir === "left" && isPanelVisible("left")) {
        const l =
          panesInPanel("left").find((p) => p.id === lastPaneByPanel().left) ??
          panesInPanel("left")[0];
        if (l) focusPane(l.id);
        return;
      }
      if (dir === "right" && isPanelVisible("right")) {
        const r =
          panesInPanel("right").find((p) => p.id === lastPaneByPanel().right) ??
          panesInPanel("right")[0];
        if (r) focusPane(r.id);
        return;
      }
      return;
    }

    if (panel === "left" && dir === "right") {
      const firstCenter = panesInPanel("center")[0];
      if (firstCenter) focusPane(firstCenter.id);
      return;
    }
    if (panel === "right" && dir === "left") {
      const centerList = panesInPanel("center");
      const lastCenter = centerList[centerList.length - 1];
      if (lastCenter) focusPane(lastCenter.id);
      return;
    }
    if (panel === "bottom") {
      if (dir === "left" && isPanelVisible("left")) {
        const l = panesInPanel("left")[0];
        if (l) focusPane(l.id);
      } else if (dir === "right" && isPanelVisible("right")) {
        const r = panesInPanel("right")[0];
        if (r) focusPane(r.id);
      }
    }
  };

  const moveActiveContainerToNextPane = () => {
    const active = activeContainerInPane(activePaneId());
    if (!active) return;
    const list = visiblePanesOrdered();
    if (list.length <= 1) return;
    const idx = list.findIndex((p) => p.id === active.paneId);
    const next = list[(idx < 0 ? 0 : idx + 1) % list.length];
    if (next && next.id !== active.paneId) {
      moveContainerToPane(active.id, next.id);
    }
  };

  const openContainerKindInPane = (paneId: string, kind: ContainerKind) => {
    const pane = getPane(paneId);
    if (!pane) return;
    if (kind === "editor") {
      openEmptyTab(paneId);
      return;
    }
    const definition = pluginRegistry.getContainer(kind);
    if (definition?.singleton !== false) {
      const existing = containers().find((c) => c.kind === kind);
      if (existing) {
        if (existing.paneId === paneId) {
          void selectContainer(existing.id, true);
        } else {
          moveContainerToPane(existing.id, paneId);
        }
        return;
      }
    }
    const created: ContainerTab = {
      id: nextUid(`container-${kind}`),
      kind,
      paneId,
      title: definition?.title ?? kind,
    };
    setContainers((prev) => [...prev, created]);
    updatePane(paneId, { activeContainerId: created.id });
    setPanelVisible(pane.panel, true);
    setActivePaneId(paneId);
    setLastPaneByPanel((prev) => ({ ...prev, [pane.panel]: paneId }));
    scheduleWindowStateSync();
  };

  const buildWindowState = (): WindowState => ({
    root_dir: rootDir(),
    panes: panes().map((p) => ({
      id: p.id,
      panel: p.panel,
      active_container_id: p.activeContainerId,
      weight: paneWeight(p.id),
    })),
    containers: containers().map((c) => ({
      id: c.id,
      kind: c.kind,
      pane_id: c.paneId,
      title: c.title,
      path: c.path ?? null,
      draft_content: c.kind === "editor" && (c.dirty || c.missing || !c.path) ? (c.content ?? "") : null,
      dirty: Boolean(c.dirty),
    })),
    active_pane_id: activePaneId(),
    active_editor_id: activeEditorId(),
    left_visible: leftVisible(),
    right_visible: rightVisible(),
    bottom_visible: bottomVisible(),
    left_width: leftPanelWidth(),
    right_width: rightPanelWidth(),
    bottom_height: bottomPanelHeight(),
    center_layout: centerLayout(),
  });

  /** Keeps the window's state at hand for when it closes; phones have one window and no use for it */
  const scheduleWindowStateSync = () => {
    if (isMobile()) return;
    if (windowSyncTimer !== undefined) window.clearTimeout(windowSyncTimer);
    windowSyncTimer = window.setTimeout(() => {
      void updateWindowState(buildWindowState());
    }, 500);
  };

  /** Opens the folder, panels and tabs of a window that was closed */
  const applyWindowState = async (rec: WindowState) => {
    if (rec.root_dir && rec.root_dir !== rootDir()) {
      await loadFolder(rec.root_dir);
    }

    // Rehydrate Panes (deduplicated by id; ensure all 4 panels have at least 1 pane)
    const seenPaneIds = new Set<string>();
    const nextPanes: PaneNode[] = [];
    for (const p of rec.panes) {
      if (seenPaneIds.has(p.id)) continue;
      seenPaneIds.add(p.id);
      nextPanes.push({
        id: p.id,
        panel: (p.panel as PanelId) || "center",
        activeContainerId: p.active_container_id ?? null,
      });
    }
    const ensurePanelPane = (panel: PanelId, fallbackId: string) => {
      if (!nextPanes.some((p) => p.panel === panel)) {
        nextPanes.push({ id: fallbackId, panel, activeContainerId: null });
        seenPaneIds.add(fallbackId);
      }
    };
    ensurePanelPane("left", "pane-left-1");
    ensurePanelPane("center", "pane-main-1");
    ensurePanelPane("right", "pane-right-1");
    ensurePanelPane("bottom", "pane-bottom-1");

    const nextWeights: Record<string, number> = {};
    for (const p of rec.panes) {
      if (p.weight && Number.isFinite(p.weight)) nextWeights[p.id] = p.weight;
    }

    const seenContainerIds = new Set<string>();
    const seenEditorPaths = new Set<string>();
    const nextContainers: ContainerTab[] = [];
    for (const c of rec.containers) {
      if (seenContainerIds.has(c.id)) continue;
      if (c.kind === "editor" && c.path && seenEditorPaths.has(c.path)) continue;
      seenContainerIds.add(c.id);
      const validPaneId = seenPaneIds.has(c.pane_id)
        ? c.pane_id
        : (nextPanes.find((p) => p.panel === (c.kind === "editor" ? "center" : "left"))?.id ??
          nextPanes[0].id);

      if (c.kind === "editor") {
        if (c.path) seenEditorPaths.add(c.path);
        let text = c.draft_content ?? "";
        let dirtyFlag = c.dirty;
        let missing = false;
        if (c.path) {
          const onDisk = await rereadNote(c.path).catch(() => null);
          missing = onDisk === null;
          // Deleted since the window closed, and no unsaved text to offer back
          if (missing && !text) continue;
          if (onDisk !== null && !c.dirty) {
            text = onDisk;
            dirtyFlag = false;
          }
        }
        const isBlank =
          !c.path && !text && !dirtyFlag && (c.title === "New tab" || c.title === "Untitled");
        nextContainers.push({
          id: c.id,
          kind: "editor",
          paneId: validPaneId,
          title: isBlank ? "New tab" : c.title,
          path: c.path ?? null,
          content: text,
          dirty: dirtyFlag,
          isBlank,
          missing,
        });
      } else {
        nextContainers.push({
          id: c.id,
          kind: c.kind,
          paneId: validPaneId,
          title: c.title,
        });
      }
    }

    // Ensure at least one editor container exists
    if (!nextContainers.some((c) => c.kind === "editor")) {
      const centerPane = nextPanes.find((p) => p.panel === "center") ?? nextPanes[0];
      const fresh = makeEmptyEditorContainer(centerPane.id);
      nextContainers.push(fresh);
      centerPane.activeContainerId = fresh.id;
    }

    const centerPaneIds = nextPanes.filter((p) => p.panel === "center").map((p) => p.id);
    const validCenterSet = new Set(centerPaneIds);
    const parsedLayout = validateCenterLayout(rec.center_layout, validCenterSet);
    const layoutLeaves = parsedLayout ? new Set(collectCenterLayoutLeaves(parsedLayout)) : new Set<string>();
    const restoredCenterLayout =
      parsedLayout && centerPaneIds.every((id) => layoutLeaves.has(id))
        ? parsedLayout
        : buildCenterLayoutFromPanes(centerPaneIds);

    setPanes(nextPanes);
    setCenterLayout(restoredCenterLayout);
    setPaneWeights(nextWeights);
    setContainers(nextContainers);

    const firstEditor =
      nextContainers.find((c) => c.id === rec.active_editor_id && c.kind === "editor") ??
      nextContainers.find((c) => c.kind === "editor")!;
    setActiveEditorId(firstEditor.id);

    const validActivePane = nextPanes.some((p) => p.id === rec.active_pane_id)
      ? rec.active_pane_id
      : firstEditor.paneId;
    setActivePaneId(validActivePane);
    setLastPaneByPanel({
      left: nextPanes.find((p) => p.panel === "left")?.id ?? "pane-left-1",
      center: nextPanes.find((p) => p.panel === "center")?.id ?? "pane-main-1",
      right: nextPanes.find((p) => p.panel === "right")?.id ?? "pane-right-1",
      bottom: nextPanes.find((p) => p.panel === "bottom")?.id ?? "pane-bottom-1",
    });

    const mobileNow = isMobile() || isMobileUI();
    setLeftVisible(mobileNow ? false : rec.left_visible);
    setRightVisible(mobileNow ? false : rec.right_visible);
    setBottomVisible(mobileNow ? false : rec.bottom_visible);
    if (rec.left_width >= 160) setLeftPanelWidth(rec.left_width);
    if (rec.right_width >= 160) setRightPanelWidth(rec.right_width);
    if (rec.bottom_height >= 100) setBottomPanelHeight(rec.bottom_height);

    setFileLoadVersion((v) => v + 1);
    scheduleWindowStateSync();
    focusPane(validActivePane);
  };

  const saveEditedNotes = async () => {
    for (const c of editorContainers()) {
      if (c.dirty && c.path) await saveContainer(c, true);
    }
  };

  /** Close Window: saves the notes and puts the window away for the next new window, without asking */
  const closeWindow = async () => {
    await saveEditedNotes();
    await keepWindowState(buildWindowState());
    if (isTauriRuntime()) await getCurrentWindow().destroy();
  };

  /** Any other close saves the window as the last one, and asks before dropping scratch text that
   * the next window will not bring back */
  const beforeClose = async (event: { preventDefault: () => void }) => {
    await saveEditedNotes();
    const scratch = editorContainers().some(
      (c) => !c.path && !c.isBlank && (c.content ?? "").trim().length > 0,
    );
    if (
      scratch &&
      config().startup_behavior !== "restore" &&
      !(await confirmDialog(t("Discard unsaved scratch note?"), t("Discard")))
    ) {
      event.preventDefault();
      return;
    }
    if (windowSyncTimer !== undefined) window.clearTimeout(windowSyncTimer);
    await updateWindowState(buildWindowState());
  };

  const captureInheritedPanelLayout = (): InheritedPanelLayout => {
    const sidePanes = panes().filter((p) => p.panel !== "center");
    const sidePaneIds = new Set(sidePanes.map((p) => p.id));
    const sideContainers = containers().filter(
      (c) => sidePaneIds.has(c.paneId) && c.kind !== "editor",
    );
    return {
      left_visible: leftVisible(),
      right_visible: rightVisible(),
      bottom_visible: bottomVisible(),
      left_width: leftPanelWidth(),
      right_width: rightPanelWidth(),
      bottom_height: bottomPanelHeight(),
      panes: sidePanes.map((p) => ({
        id: p.id,
        panel: p.panel,
        active_container_id: p.activeContainerId,
        weight: paneWeight(p.id),
      })),
      containers: sideContainers.map((c) => ({
        id: c.id,
        kind: c.kind,
        pane_id: c.paneId,
        title: c.title,
        path: c.path ?? null,
        draft_content: null,
        dirty: false,
      })),
    };
  };

  const detachTabToNewWindow = async (
    containerId: string,
    screenX?: number,
    screenY?: number,
  ) => {
    const target = containers().find((c) => c.id === containerId);
    if (!target || target.kind !== "editor") return;

    if (target.dirty && target.path) {
      await saveContainer(target, true);
    }

    const inherited = captureInheritedPanelLayout();
    await openNewWindow(rootDir(), target.path ?? null, {
      draftTitle: target.path ? null : target.isBlank ? null : target.title,
      draftContent: target.path ? null : target.isBlank ? null : (target.content ?? ""),
      inheritedLayout: inherited,
      screenX: screenX ?? null,
      screenY: screenY ?? null,
    });

    // Remove the detached tab from this window (if it's the last editor tab, reset to clean blank tab)
    if (editorContainers().length <= 1) {
      updateContainer(target.id, {
        path: null,
        title: "New tab",
        content: "",
        dirty: false,
        isBlank: true,
      });
      setFileLoadVersion((v) => v + 1);
    } else {
      await closeTab(target.id);
    }
  };

  const startContainerDrag = (containerId: string, e: PointerEvent) => {
    // Do not hijack touch scrolling on iOS drawer tab strips
    if (e.pointerType === "touch" || e.button !== 0) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest("button")) return;

    const container = containers().find((c) => c.id === containerId);
    if (!container) return;

    // Prevent WebKit text selection inside tab title while dragging
    e.preventDefault();
    const captureEl = e.currentTarget as HTMLElement | null;
    const pointerId = e.pointerId;
    try {
      captureEl?.setPointerCapture(pointerId);
    } catch {
      // Ignore capture errors on synthetic events
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;

    const isOutsideViewport = (x: number, y: number) =>
      container.kind === "editor" &&
      isTauriRuntime() &&
      (x < -18 || x > window.innerWidth + 18 || y < -18 || y > window.innerHeight + 18);

    const detectDropTarget = (x: number, y: number) => {
      const outsideWindow = isOutsideViewport(x, y);
      if (outsideWindow) {
        return { hoverPanel: null, hoverPaneId: null, dropPosition: null, outsideWindow: true };
      }

      const els = document.elementsFromPoint(x, y);
      let hoverPanel: PanelId | null = null;
      let hoverPaneId: string | null = null;
      let hoverPaneEl: Element | null = null;
      for (const el of els) {
        const panelAttr = el.getAttribute("data-drop-panel") as PanelId | null;
        if (panelAttr) {
          hoverPanel = panelAttr;
          break;
        }
        const paneAttr = el.getAttribute("data-drop-pane");
        if (paneAttr && !hoverPaneId) {
          hoverPaneId = paneAttr;
          hoverPaneEl = el;
        }
      }

      let dropPosition: PaneDropPosition | null = null;
      if (!hoverPanel && hoverPaneId && hoverPaneEl) {
        const targetPane = getPane(hoverPaneId);
        const hoveringHeader = els.some((el) => el.classList?.contains("nib-dock-header"));
        if (targetPane) {
          const isOnlySelf =
            container.paneId === hoverPaneId && containersInPane(hoverPaneId).length <= 1;
          const rect = hoverPaneEl.getBoundingClientRect();
          if (hoveringHeader) {
            if (!isOnlySelf) dropPosition = "center";
          } else if (targetPane.panel === "center") {
            const relX = (x - rect.left) / Math.max(1, rect.width);
            const relY = (y - rect.top) / Math.max(1, rect.height);
            const dLeft = relX;
            const dRight = 1 - relX;
            const dTop = relY;
            const dBottom = 1 - relY;
            const minEdge = Math.min(dLeft, dRight, dTop, dBottom);
            if (!isOnlySelf && minEdge < 0.25) {
              if (minEdge === dLeft) dropPosition = "left";
              else if (minEdge === dRight) dropPosition = "right";
              else if (minEdge === dTop) dropPosition = "top";
              else dropPosition = "bottom";
            } else if (!isOnlySelf) {
              dropPosition = "center";
            }
          } else if (targetPane.panel === "left" || targetPane.panel === "right") {
            const canSplitSide = panesInPanel(targetPane.panel).length < 2 && !isOnlySelf;
            const relY = (y - rect.top) / Math.max(1, rect.height);
            if (canSplitSide && relY < 0.28) dropPosition = "top";
            else if (canSplitSide && relY > 0.72) dropPosition = "bottom";
            else if (!isOnlySelf) dropPosition = "center";
          } else {
            // Bottom panel: tab merge only (never splits)
            if (!isOnlySelf) dropPosition = "center";
          }
        }
      }

      return { hoverPanel, hoverPaneId, dropPosition, outsideWindow: false };
    };

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        active = true;
        window.getSelection()?.removeAllRanges();
      }
      const { hoverPanel, hoverPaneId, dropPosition, outsideWindow } = detectDropTarget(
        ev.clientX,
        ev.clientY,
      );
      setDragState({
        containerId,
        title: container.title,
        kind: container.kind,
        x: ev.clientX,
        y: ev.clientY,
        hoverPaneId,
        hoverPanel,
        dropPosition,
        outsideWindow,
      });
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      try {
        captureEl?.releasePointerCapture(pointerId);
      } catch {
        // Ignore release errors
      }
    };

    const onUp = (ev: PointerEvent) => {
      cleanup();
      if (!active) return;
      lastDragFinishedAt = Date.now();
      const { hoverPanel, hoverPaneId, dropPosition, outsideWindow } = detectDropTarget(
        ev.clientX,
        ev.clientY,
      );
      setDragState(null);
      if (outsideWindow) {
        void detachTabToNewWindow(containerId, ev.screenX, ev.screenY);
      } else if (hoverPanel) {
        moveContainerToPanel(containerId, hoverPanel);
      } else if (hoverPaneId && dropPosition) {
        if (
          dropPosition === "left" ||
          dropPosition === "right" ||
          dropPosition === "top" ||
          dropPosition === "bottom"
        ) {
          moveContainerToNewSplit(containerId, hoverPaneId, dropPosition);
        } else {
          moveContainerToPane(containerId, hoverPaneId);
        }
      }
    };

    const onCancel = () => {
      cleanup();
      setDragState(null);
    };

    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
  };

  const resizeFocusedPanel = (dir: PanelResizeDirection) => {
    const step = Math.max(1, config().appearance.panel_resize_step || 5);
    const panel = focusedPanel();
    const clamp = (val: number, min: number, max: number) => Math.min(max, Math.max(min, val));

    if (panel === "left") {
      const delta = dir === "grow" || dir === "right" || dir === "up" ? step : -step;
      setLeftPanelWidth((w) => clamp(w + delta, 160, 640));
      return;
    }
    if (panel === "right") {
      const delta = dir === "grow" || dir === "left" || dir === "up" ? step : -step;
      setRightPanelWidth((w) => clamp(w + delta, 160, 640));
      return;
    }
    if (panel === "bottom") {
      const delta = dir === "grow" || dir === "up" || dir === "right" ? step : -step;
      setBottomPanelHeight((h) => clamp(h + delta, 100, 560));
      return;
    }

    // Main Panel focused: resize focused split Pane if >1 Panes, else adjust adjacent open panel
    const centerPanes = panesInPanel("center");
    if (centerPanes.length > 1) {
      const curId = activePaneId();
      const delta = (dir === "grow" || dir === "right" || dir === "up" ? step : -step) / 120;
      setPaneWeights((prev) => ({
        ...prev,
        [curId]: clamp((prev[curId] ?? 1) + delta, 0.25, 4),
      }));
      return;
    }
    if ((dir === "up" || dir === "down") && isPanelVisible("bottom")) {
      const delta = dir === "up" ? step : -step;
      setBottomPanelHeight((h) => clamp(h + delta, 100, 560));
    } else if (isPanelVisible("left")) {
      const delta = dir === "right" || dir === "grow" ? step : -step;
      setLeftPanelWidth((w) => clamp(w + delta, 160, 640));
    } else if (isPanelVisible("right")) {
      const delta = dir === "left" || dir === "grow" ? step : -step;
      setRightPanelWidth((w) => clamp(w + delta, 160, 640));
    }
  };

  const closePane = async (paneId?: string) => {
    const targetId = paneId ?? activePaneId();
    const pane = getPane(targetId);
    if (!pane) return;
    const siblings = panesInPanel(pane.panel).filter((p) => p.id !== targetId);
    if (siblings.length === 0) {
      if (pane.panel !== "center") {
        setPanelVisible(pane.panel, false);
        focusMainPanel();
      }
      return;
    }
    const fallbackPane = siblings[0];

    const hosted = containersInPane(targetId);
    const unsavedScratch = hosted.filter(
      (c) => c.kind === "editor" && !c.path && !c.isBlank && (c.content ?? "").trim().length > 0,
    );
    if (unsavedScratch.length > 0) {
      const ok = await confirmDialog(
        t("Discard {count} unsaved notes?", { count: unsavedScratch.length }),
        t("Discard"),
      );
      if (!ok) return;
    }

    for (const c of hosted) {
      clearAutoSave(c.id);
      if (c.kind === "editor" && c.dirty && c.path) {
        await saveContainer(c, true);
      }
      if (c.kind !== "editor") {
        // Relocate tool containers (Explorer/Properties) safely to sibling pane
        updateContainer(c.id, { paneId: fallbackPane.id });
      }
    }

    const editorIdsToDrop = new Set(hosted.filter((c) => c.kind === "editor").map((c) => c.id));
    if (editorIdsToDrop.size > 0) {
      const remainingEditors = editorContainers().filter((c) => !editorIdsToDrop.has(c.id));
      if (remainingEditors.length === 0) {
        // Keep one empty editor in fallbackPane
        const fresh = makeEmptyEditorContainer(fallbackPane.id);
        setContainers((prev) => [
          ...prev.filter((c) => !editorIdsToDrop.has(c.id)),
          fresh,
        ]);
        updatePane(fallbackPane.id, { activeContainerId: fresh.id });
        setActiveEditorId(fresh.id);
      } else {
        setContainers((prev) => prev.filter((c) => !editorIdsToDrop.has(c.id)));
        if (editorIdsToDrop.has(activeEditorId())) {
          setActiveEditorId(remainingEditors[0].id);
        }
      }
    }

    if (pane.panel === "center") removeCenterPaneFromLayout(targetId);
    setPanes((prev) => prev.filter((p) => p.id !== targetId));
    if (activePaneId() === targetId) {
      focusPane(fallbackPane.id);
    }
    setFileLoadVersion((v) => v + 1);
  };

  const closeTab = async (
    id?: string,
    opts?: { skipSave?: boolean; skipConfirm?: boolean },
  ) => {
    const activeInFocused = activeContainerInPane(activePaneId());
    const targetId = id ?? (activeInFocused?.kind === "editor" ? activeInFocused.id : activeEditorId());
    const target = containers().find((c) => c.id === targetId);
    if (!target || target.kind !== "editor") return;

    if (
      !opts?.skipConfirm &&
      !target.path &&
      !target.isBlank &&
      (target.content ?? "").trim().length > 0
    ) {
      const ok = await confirmDialog(t("Discard unsaved scratch note?"), t("Discard"));
      if (!ok) return;
    }

    clearAutoSave(target.id);
    if (!opts?.skipSave && target.dirty && target.path) {
      await saveContainer(target, true);
    }
    if (target.path && !target.missing && !opts?.skipSave) closedPaths.push(target.path);

    const allEditors = editorContainers();
    if (allEditors.length <= 1) {
      const empty = !target.path && (target.content ?? "") === "";
      const rule = config().last_tab_close;
      if (!isMobile() && !opts?.skipSave && (rule === "always" || (rule === "empty" && empty))) {
        // Scratch text was given up above; the window must not ask about it once more
        if (!target.path && !empty) updateContainer(target.id, { content: "", dirty: false, isBlank: true });
        if (isTauriRuntime()) await getCurrentWindow().close();
        return;
      }
      if (empty) return;
      updateContainer(target.id, {
        path: null,
        title: "New tab",
        content: "",
        dirty: false,
        isBlank: true,
        contentRev: (target.contentRev ?? 0) + 1,
      });
      setFileLoadVersion((v) => v + 1);
      return;
    }

    const paneId = target.paneId;
    const panel = panelOfPane(paneId);
    const samePaneList = containersInPane(paneId);
    const idx = samePaneList.findIndex((c) => c.id === target.id);
    const wasActiveInPane = getPane(paneId)?.activeContainerId === target.id;
    const wasActiveEditor = activeEditorId() === target.id;

    setContainers((prev) => prev.filter((c) => c.id !== target.id));

    const remaining = containersInPane(paneId);
    if (remaining.length > 0) {
      if (wasActiveInPane) {
        const next = remaining[Math.min(idx, remaining.length - 1)];
        updatePane(paneId, { activeContainerId: next.id });
        if (wasActiveEditor && next.kind === "editor") setActiveEditorId(next.id);
      }
    } else if (panesInPanel(panel).length > 1) {
      const sibling = panesInPanel(panel).find((p) => p.id !== paneId);
      if (panel === "center") removeCenterPaneFromLayout(paneId);
      setPanes((prev) => prev.filter((p) => p.id !== paneId));
      if (sibling && activePaneId() === paneId) {
        focusPane(sibling.id);
      }
    } else {
      updatePane(paneId, { activeContainerId: null });
    }

    if (wasActiveEditor && !editorContainers().some((c) => c.id === activeEditorId())) {
      const fallback = editorContainers()[0];
      if (fallback) {
        setActiveEditorId(fallback.id);
        updatePane(fallback.paneId, { activeContainerId: fallback.id });
      }
    }
    setFileLoadVersion((v) => v + 1);
  };

  const closedPaths: string[] = [];
  const reopenClosedTab = async () => {
    for (let path = closedPaths.pop(); path; path = closedPaths.pop()) {
      if (editorContainers().some((c) => c.path === path)) continue;
      try {
        await openFileInNewTab(path);
        return;
      } catch {
        // Deleted since it was closed
      }
    }
  };

  const removeContainer = async (containerId?: string) => {
    const targetId = containerId ?? activeContainerInPane(activePaneId())?.id;
    if (!targetId) return;
    const target = containers().find((c) => c.id === targetId);
    if (!target) return;

    if (target.kind === "editor") {
      await closeTab(target.id);
      return;
    }

    const paneId = target.paneId;
    const panel = panelOfPane(paneId);
    const samePaneList = containersInPane(paneId);
    const idx = samePaneList.findIndex((c) => c.id === target.id);
    const wasActive = getPane(paneId)?.activeContainerId === target.id;

    setContainers((prev) => prev.filter((c) => c.id !== target.id));

    const remaining = containersInPane(paneId);
    if (remaining.length > 0) {
      if (wasActive) {
        const next = remaining[Math.min(idx, remaining.length - 1)];
        updatePane(paneId, { activeContainerId: next.id });
      }
    } else if (panesInPanel(panel).length > 1) {
      const sibling = panesInPanel(panel).find((p) => p.id !== paneId);
      if (panel === "center") removeCenterPaneFromLayout(paneId);
      setPanes((prev) => prev.filter((p) => p.id !== paneId));
      if (sibling && activePaneId() === paneId) {
        focusPane(sibling.id);
      }
    } else {
      updatePane(paneId, { activeContainerId: null });
      if (panel !== "center") {
        setPanelVisible(panel, false);
        focusMainPanel();
      }
    }
    scheduleWindowStateSync();
  };

  const cycleTabs = (delta: 1 | -1) => {
    const currentPane = getPane(activePaneId());
    let list = currentPane ? containersInPane(currentPane.id) : [];
    let targetPaneId = currentPane?.id ?? "pane-main-1";
    if (list.length <= 1) {
      const mainPaneId = lastPaneByPanel().center;
      const mainList = containersInPane(mainPaneId);
      if (mainList.length > 1) {
        list = mainList;
        targetPaneId = mainPaneId;
      }
    }
    if (list.length <= 1) return;
    const curId = getPane(targetPaneId)?.activeContainerId;
    const idx = Math.max(0, list.findIndex((c) => c.id === curId));
    const next = list[(idx + delta + list.length) % list.length];
    void selectContainer(next.id, !isMobileUI());
  };

  const nextTab = () => cycleTabs(1);
  const prevTab = () => cycleTabs(-1);

  const inFlightOpens = new Set<string>();

  const openFile = async (
    path: string,
    line?: number | null,
    explicitPaneId?: string,
    startWriting = false,
  ) => {
    const existing = editorContainers().find((c) => c.path === path);
    if (existing) {
      await selectContainer(existing.id, !isMobileUI());
      if (line && line > 0) setPendingJumpLine(line);
      if (isMobileUI()) closeDrawers();
      return;
    }

    if (inFlightOpens.has(path)) return;
    inFlightOpens.add(path);

    // Capture intended destination pane BEFORE async read so concurrent focus shifts cannot misplace it
    const capturedPaneId =
      explicitPaneId ??
      activeEditorContainer()?.paneId ??
      lastPaneByPanel().center ??
      panesInPanel("center")[0]?.id ??
      "pane-main-1";

    try {
      const current = activeEditorContainer();
      if (current?.dirty && current.path) {
        await saveContainer(current, true);
      }

      const text = await readNote(path);

      // Re-check after async read so rapid double-clicks / repeats never spawn duplicate tabs
      const alreadyOpened = editorContainers().find((c) => c.path === path);
      if (alreadyOpened) {
        await selectContainer(alreadyOpened.id, !isMobileUI());
        if (line && line > 0) setPendingJumpLine(line);
        return;
      }

      const targetPaneId = getPane(capturedPaneId)
        ? capturedPaneId
        : (panesInPanel("center")[0]?.id ?? "pane-main-1");
      const activeInTarget = activeContainerInPane(targetPaneId);
      const reuseEmpty =
        activeInTarget &&
        activeInTarget.kind === "editor" &&
        !activeInTarget.path &&
        (activeInTarget.content ?? "") === "";

      if (reuseEmpty && activeInTarget) {
        updateContainer(activeInTarget.id, {
          path,
          title: titleFromPath(path),
          content: text,
          dirty: false,
          isBlank: false,
          contentRev: (activeInTarget.contentRev ?? 0) + 1,
        });
        setPanelVisible(panelOfPane(targetPaneId), true);
        setActiveEditorId(activeInTarget.id);
        setActivePaneId(targetPaneId);
        setLastPaneByPanel((prev) => ({ ...prev, [panelOfPane(targetPaneId)]: targetPaneId }));
        updatePane(targetPaneId, { activeContainerId: activeInTarget.id });
        setFileLoadVersion((v) => v + 1);
      } else {
        const newTab: ContainerTab = {
          id: nextUid("container-editor"),
          kind: "editor",
          paneId: targetPaneId,
          path,
          title: titleFromPath(path),
          content: text,
          dirty: false,
          isBlank: false,
          contentRev: 1,
        };
        setContainers((prev) => [...prev, newTab]);
        setPanelVisible(panelOfPane(targetPaneId), true);
        updatePane(targetPaneId, { activeContainerId: newTab.id });
        setActiveEditorId(newTab.id);
        setActivePaneId(targetPaneId);
        setLastPaneByPanel((prev) => ({ ...prev, [panelOfPane(targetPaneId)]: targetPaneId }));
        setFileLoadVersion((v) => v + 1);
      }

      if (line && line > 0) {
        setPendingJumpLine(line);
      }
      if (isMobileUI()) {
        // iOS keeps the keyboard up only if focus moves straight from one field to the next
        if (startWriting) editorHandles.get(activeEditorId())?.focus();
        closeDrawers();
      }
      const local = await getLocalState();
      await saveLocalState({ ...local, last_opened_file: path });
      scheduleWindowStateSync();
      pluginRegistry.emit("file:open", { path });
    } finally {
      inFlightOpens.delete(path);
    }
  };

  const onEditorContentChange = (next: string, containerId?: string) => {
    const id = containerId ?? activeEditorId();
    const cur = containers().find((c) => c.id === id);
    if (cur?.missing) return;
    const nextRev = (cur?.contentRev ?? 0) + 1;
    updateContainer(id, { content: next, dirty: true, contentRev: nextRev });
    const delay = config().editor.auto_save_ms;
    if (delay > 0 && cur?.path) {
      clearAutoSave(id);
      const timer = window.setTimeout(() => {
        autoSaveTimers.delete(id);
        const latest = containers().find((c) => c.id === id);
        if (latest && latest.dirty && latest.path) void saveContainer(latest, true);
      }, delay);
      autoSaveTimers.set(id, timer);
    }
  };

  /** Optional container-specific focus command (unbound by default, bindable in Settings). */
  const focusKind = (kind: ContainerKind) => {
    if (isMobile()) return openInDrawer(kind);
    const container = containers().find((c) => c.kind === kind);
    if (!container) {
      const pane = panes().find((p) => p.panel === "right");
      if (pane) openContainerKindInPane(pane.id, kind);
      return;
    }
    const panel = panelOfPane(container.paneId);
    const pane = getPane(container.paneId);
    if (
      isPanelVisible(panel) &&
      activePaneId() === container.paneId &&
      pane?.activeContainerId === container.id
    ) {
      focusMainPanel();
      return;
    }
    setPanelVisible(panel, true);
    updatePane(container.paneId, { activeContainerId: container.id });
    setActivePaneId(container.paneId);
    setLastPaneByPanel((prev) => ({ ...prev, [panel]: container.paneId }));
  };

  const createNewNote = async () => {
    if (!rootDir()) {
      const picked = await pickFolderDialog();
      if (!picked) return;
      await loadFolder(picked);
    }
    const exp = containers().find((c) => c.kind === "explorer");
    if (isMobile()) {
      openInDrawer("explorer");
    } else if (exp) {
      const panel = panelOfPane(exp.paneId);
      setPanelVisible(panel, true);
      updatePane(exp.paneId, { activeContainerId: exp.id });
    }
    setSidebarCreateMode("note");
  };

  const createNoteInline = async (name: string, parentDir?: string | null) => {
    const targetDir = parentDir ?? rootDir();
    try {
      if (!targetDir || !name.trim()) return;
      const createdPath = await createNote(targetDir, name.trim());
      // Open before refreshing the tree: keys typed in between would be lost
      await openFile(createdPath, null, undefined, true);
      focusActiveEditor(true);
      await refreshTree();
    } catch (err) {
      showToast(translateError(err));
    } finally {
      setSidebarCreateMode(null);
    }
  };

  /** Creates a note from a name typed in search, or a fresh untitled one with its title selected. */
  const createNoteNamed = async (typed: string) => {
    const root = rootDir();
    if (!root) return;
    const name = typed.trim().replace(/[/\\:]/g, "-");
    if (name) return createNoteInline(name, root);
    const taken = new Set(fileTree().map((node) => node.name.toLowerCase()));
    let free = t("Untitled");
    for (let n = 2; taken.has(`${free}.md`.toLowerCase()); n++) free = `${t("Untitled")} ${n}`;
    await createNoteInline(free, root);
    activeEditorHandle()?.editTitle();
  };

  const pickImages = () => {
    const handle = activeEditorHandle();
    if (!handle || activeEditorContainer()?.missing) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = true;
    input.onchange = () => handle.insertImages([...(input.files ?? [])]);
    input.click();
  };

  const createFolderInline = async (name: string, parentDir?: string | null) => {
    const targetDir = parentDir ?? rootDir();
    if (!targetDir || !name.trim()) return;
    try {
      await createFolder(targetDir, name.trim());
      setSidebarCreateMode(null);
      await refreshTree();
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const remapTabPaths = (oldPrefix: string, newPrefix: string) => {
    const normOld = oldPrefix.replace(/\/+$/, "");
    const normNew = newPrefix.replace(/\/+$/, "");
    setContainers((prev) =>
      prev.map((c) => {
        if (!c.path) return c;
        if (c.path === normOld) {
          return { ...c, path: normNew, title: titleFromPath(normNew), missing: false };
        }
        if (c.path.startsWith(`${normOld}/`)) {
          const nextPath = `${normNew}${c.path.slice(normOld.length)}`;
          return { ...c, path: nextPath, title: titleFromPath(nextPath), missing: false };
        }
        return c;
      }),
    );
    // Text typed while the file was moving could not be saved to the old path
    for (const c of editorContainers()) {
      if (c.dirty && c.path?.startsWith(normNew)) void saveContainer(c, true);
    }
  };

  const renameItem = async (oldPath: string, newName: string) => {
    if (!newName.trim()) return;
    try {
      const updated = await renamePath(oldPath, newName.trim());
      remapTabPaths(oldPath, updated);
      history.renamed(oldPath, updated);
      await refreshTree();
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const deleteItem = async (path: string) => {
    try {
      const norm = path.replace(/\/+$/, "");
      const affected = editorContainers().filter(
        (c) => c.path && (c.path === norm || c.path.startsWith(`${norm}/`)),
      );
      // Cancel pending autosave timers BEFORE deleting so a dirty deleted file is never recreated
      for (const tab of affected) {
        clearAutoSave(tab.id);
      }
      await deleteNote(path);
      for (const tab of affected) {
        await closeTab(tab.id, { skipSave: true, skipConfirm: true });
      }
      await refreshTree();
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const moveItems = async (sources: string[], targetDir: string) => {
    try {
      const moved = await movePaths(sources, targetDir);
      const normTarget = targetDir.replace(/\/+$/, "");
      for (const src of sources) {
        const base = src.split("/").pop();
        if (base) {
          const expected = `${normTarget}/${base}`;
          if (moved.includes(expected)) {
            remapTabPaths(src, expected);
          }
        }
      }
      await refreshTree();
      showToast(t("Moved {count}", { count: moved.length }));
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const copyItems = async (sources: string[], targetDir: string) => {
    try {
      const copied = await copyPaths(sources, targetDir);
      await refreshTree();
      showToast(t("Copied {count}", { count: copied.length }));
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const openExternal = async (path: string) => {
    try {
      await openInDefaultApp(path);
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const revealItem = async (path: string) => {
    try {
      await revealInFileManager(path);
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const copyToClipboard = async (text: string, label = "Copied") => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label);
    } catch {
      showToast(t("Copy failed"));
    }
  };

  const openLink = (href: string, notePath: string | null) =>
    openNoteLink(href, {
      root: rootDir(),
      notePath,
      openFile,
      openExternal,
      isBinary: isBinaryFileName,
      showToast,
    });

  const toRelativePath = (fullPath: string): string => {
    const root = rootDir();
    if (!root) return fullPath;
    const normRoot = root.replace(/\/+$/, "");
    if (fullPath === normRoot) return ".";
    if (fullPath.startsWith(`${normRoot}/`)) return fullPath.slice(normRoot.length + 1);
    return fullPath;
  };

  const BINARY_EXTENSIONS = new Set([
    "png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "ico", "tiff", "avif",
    "pdf", "mp4", "mov", "mkv", "webm", "avi", "mp3", "wav", "m4a", "flac", "ogg",
    "zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "pkg", "app", "exe",
    "woff", "woff2", "ttf", "otf", "eot", "sqlite", "db", "bin", "o", "a", "so", "dylib",
  ]);

  const isBinaryFileName = (name: string): boolean => {
    const idx = name.lastIndexOf(".");
    if (idx <= 0) return false;
    return BINARY_EXTENSIONS.has(name.slice(idx + 1).toLowerCase());
  };

  const isPathManuallyHidden = (fullPath: string): boolean => {
    const hidden = containerSetting<string[]>("explorer", "hidden_paths");
    if (hidden.length === 0) return false;
    const rel = toRelativePath(fullPath);
    return hidden.includes(rel) || hidden.includes(fullPath);
  };

  const isExtensionHidden = (name: string): boolean => {
    const exts = containerSetting<string[]>("explorer", "hidden_extensions");
    if (exts.length === 0) return false;
    const idx = name.lastIndexOf(".");
    if (idx <= 0) return false;
    const ext = name.slice(idx + 1).toLowerCase();
    return exts.some((e) => e.replace(/^\./, "").toLowerCase() === ext);
  };

  const EXPLORER_TOGGLES = {
    show_hidden: ["Hidden files shown", "Hidden files hidden"],
    show_ignored: ["Gitignored files shown", "Gitignored files hidden"],
    show_archived: ["Archived items shown", "Archived items hidden"],
  } as const;
  const toggleExplorerSetting = async (key: keyof typeof EXPLORER_TOGGLES) => {
    const next = !containerSetting<boolean>("explorer", key);
    await setContainerSetting("explorer", key, next);
    showToast(t(EXPLORER_TOGGLES[key][next ? 0 : 1]));
  };

  const toggleHiddenPath = async (fullPath: string) => {
    const rel = toRelativePath(fullPath);
    const prev = containerSetting<string[]>("explorer", "hidden_paths");
    const exists = prev.includes(rel) || prev.includes(fullPath);
    await setContainerSetting(
      "explorer",
      "hidden_paths",
      exists ? prev.filter((p) => p !== rel && p !== fullPath) : [...prev, rel],
    );
    showToast(exists ? t("“{name}” is shown again", { name: rel }) : t("“{name}” is hidden", { name: rel }));
  };

  const openFileInNewTab = async (path: string, targetPaneId?: string) => {
    // Reuse existing tab for the same canonical path so two tabs never hold diverging buffers
    const existing = editorContainers().find((c) => c.path === path);
    if (existing) {
      await selectContainer(existing.id, !isMobileUI());
      return;
    }
    const paneId =
      targetPaneId ??
      (focusedPanel() === "center" ? activePaneId() : lastPaneByPanel().center) ??
      panesInPanel("center")[0]?.id ??
      "pane-main-1";
    const text = await readNote(path);
    const recheck = editorContainers().find((c) => c.path === path);
    if (recheck) {
      await selectContainer(recheck.id, !isMobileUI());
      return;
    }
    const newTab: ContainerTab = {
      id: nextUid("container-editor"),
      kind: "editor",
      paneId,
      path,
      title: titleFromPath(path),
      content: text,
      dirty: false,
      isBlank: false,
      contentRev: 1,
    };
    setContainers((prev) => [...prev, newTab]);
    setPanelVisible(panelOfPane(paneId), true);
    updatePane(paneId, { activeContainerId: newTab.id });
    setActiveEditorId(newTab.id);
    setActivePaneId(paneId);
    setLastPaneByPanel((prev) => ({ ...prev, [panelOfPane(paneId)]: paneId }));
    setFileLoadVersion((v) => v + 1);
    scheduleWindowStateSync();
    if (!isMobileUI()) {
      queueMicrotask(() => editorHandles.get(newTab.id)?.focus());
    }
  };

  const openFileInSplit = async (path: string, direction: SplitDirection = "horizontal") => {
    const mainPaneId =
      (focusedPanel() === "center" ? activePaneId() : lastPaneByPanel().center) ??
      panesInPanel("center")[0]?.id ??
      "pane-main-1";

    const existing = editorContainers().find((c) => c.path === path);
    if (existing) {
      // If already open in another pane, focus it cleanly; if in same pane with siblings, move it to a new split
      if (existing.paneId !== mainPaneId) {
        await selectContainer(existing.id, !isMobileUI());
        return;
      }
      if (containersInPane(mainPaneId).length > 1) {
        const pos = direction === "horizontal" ? "right" : "bottom";
        moveContainerToNewSplit(existing.id, mainPaneId, pos);
      } else {
        await selectContainer(existing.id, !isMobileUI());
      }
      return;
    }

    const newPaneId = splitPane(mainPaneId, direction);
    await openFile(path, null, newPaneId ?? undefined);
  };

  const closeOtherTabs = async (keepTabId: string) => {
    const keep = containers().find((c) => c.id === keepTabId);
    if (!keep) return;
    const others = containersInPane(keep.paneId).filter(
      (c) => c.kind === "editor" && c.id !== keepTabId,
    );
    for (const c of others) {
      await closeTab(c.id);
    }
    await selectContainer(keepTabId, true);
  };

  const closeTabsToRight = async (tabId: string) => {
    const target = containers().find((c) => c.id === tabId);
    if (!target) return;
    const list = containersInPane(target.paneId);
    const idx = list.findIndex((c) => c.id === tabId);
    if (idx < 0) return;
    const toClose = list.slice(idx + 1).filter((c) => c.kind === "editor");
    for (const c of toClose) {
      await closeTab(c.id);
    }
  };


  const openAnotherWindow = async (dir?: string | null, file?: string | null) => {
    await openNewWindow(dir ?? rootDir(), file ?? null, {
      inheritedLayout: captureInheritedPanelLayout(),
    });
  };

  const updateConfig = async (next: AppConfig) => {
    setConfig(next);
    applyThemeTokens(next);
    pluginRegistry.emit("config:change", { config: next });
    await saveGlobalConfig(next);
  };

  const history = createNoteHistory(activeFilePath, (path) => openFile(path));

  const noteCommands = createNoteCommands({
    activeNote: activeEditorContainer,
    editors: editorContainers,
    rootDir,
    fileTree,
    toRelativePath,
    changeNote: (text, id) => onEditorContentChange(text, id),
    saveNote: saveContainer,
    openFile: (path) => openFile(path),
    deleteItem,
    moveItems,
    refreshTree,
    pick: (request) => setQuickPick(request),
    showToast,
  });
  const { withNote } = noteCommands;

  /** Runs an editing command on the note in front, keeping the keyboard there. */
  const edit = (command: (view: EditorView) => void) => () => {
    const handle = activeEditorHandle();
    if (!handle || activeEditorContainer()?.missing) return;
    command(handle.view);
    handle.focus();
  };

  const openLinkAtCursor = (view: EditorView) => {
    const href = linkAt(view.state, view.state.selection.main.head);
    if (href) void openLink(href, activeEditorContainer()?.path ?? null);
    else showToast(t("There is no link here"));
  };

  const revealInExplorer = (path: string) => {
    const explorer = containers().find((c) => c.kind === "explorer");
    if (isMobile()) {
      openInDrawer("explorer");
    } else if (explorer) {
      setPanelVisible(panelOfPane(explorer.paneId), true);
      updatePane(explorer.paneId, { activeContainerId: explorer.id });
    }
    setRevealRequest({ path });
  };

  const toggleVimMode = async () => {
    const current = config();
    await updateConfig({
      ...current,
      editor: { ...current.editor, vim_mode: !current.editor.vim_mode },
    });
  };

  const cycleRenderMode = async () => {
    const current = config();
    const order: RenderMode[] = ["rich", "minimal", "raw"];
    const idx = order.indexOf(current.editor.render_mode as RenderMode);
    const next = order[(idx + 1) % order.length];
    await updateConfig({
      ...current,
      editor: { ...current.editor, render_mode: next },
    });
    showToast(t("Display: {mode}", { mode: t(RENDER_MODE_LABELS[next]) }));
  };

  const toggleEditorWidth = async () => {
    const current = config();
    const next = current.editor.editor_width === "full" ? "centered" : "full";
    await updateConfig({
      ...current,
      editor: { ...current.editor, editor_width: next },
    });
    showToast(next === "full" ? t("Width: Full") : t("Width: Centered"));
  };

  const cycleLineNumberMode = async () => {
    const current = config();
    const order: LineNumberMode[] = ["relative", "absolute", "off"];
    const idx = order.indexOf(current.editor.line_number_mode as LineNumberMode);
    const next = order[(idx + 1) % order.length];
    await updateConfig({
      ...current,
      editor: { ...current.editor, line_number_mode: next },
    });
    const labels: Record<LineNumberMode, string> = {
      relative: "Relative",
      absolute: "Absolute",
      off: "Off",
    };
    showToast(t("Line numbers: {mode}", { mode: t(labels[next]) }));
  };

  const toggleTopbar = async () => {
    const cur = config();
    await updateConfig({ ...cur, ui: { ...cur.ui, show_topbar: !cur.ui.show_topbar } });
  };

  const toggleStatusbar = async () => {
    const cur = config();
    const vis = cur.statusbar?.visibility ?? (cur.ui.show_statusbar ? "always" : "hidden");
    if (vis === "command" || vis === "hover") {
      setStatusbarCommandShown((prev) => !prev);
      return;
    }
    const nextVis = vis === "always" ? "hidden" : "always";
    await updateConfig({
      ...cur,
      ui: { ...cur.ui, show_statusbar: nextVis !== "hidden" },
      statusbar: { ...(cur.statusbar ?? DEFAULT_CONFIG.statusbar), visibility: nextVis },
    });
  };

  const toggleAnimations = async () => {
    const cur = config();
    const next = !(cur.appearance.animations !== false);
    await updateConfig({
      ...cur,
      appearance: { ...cur.appearance, animations: next },
    });
    showToast(next ? t("Animations: On") : t("Animations: Off"));
  };

  /** Words search starts with, taken by the search window when it opens */
  const [searchSeed, setSearchSeed] = createSignal("");

  const openSearch = (mode: SearchMode, query = "") => {
    setCommandPaletteOpen(false);
    setSettingsOpen(false);
    setMobileTabsOpen(false);
    setSearchSeed(query);
    setSearchMode(mode);
    setSearchModalOpen(true);
  };

  const openCommandPalette = () => {
    setSearchModalOpen(false);
    setSettingsOpen(false);
    setMobileTabsOpen(false);
    setCommandPaletteOpen(true);
  };

  const openSettings = (target: SettingsTarget = {}) => {
    setSettingsTarget(target);
    setSearchModalOpen(false);
    setCommandPaletteOpen(false);
    setMobileTabsOpen(false);
    setVaultSetupOpen(false);
    setShortcutsOpen(false);
    setSettingsOpen(true);
  };

  const startScratchNote = (containerId?: string) => {
    const id = containerId ?? activeEditorId();
    updateContainer(id, { isBlank: false, title: "Untitled" });
    setFileLoadVersion((v) => v + 1);
    queueMicrotask(() => editorHandles.get(id)?.focus());
  };

  /** Does what Shortcuts asked for (iOS): open a note, search, or start a memo. */
  const runIntents = async () => {
    if (!vaultInfo().state.initialized || !rootDir()) return;
    const requests = await takeIntents();
    if (requests.length === 0) return;
    if (requests.some((r) => r.op === "changed")) {
      await refreshTree();
      await reconcileOpenNotes();
    }
    for (const request of requests) {
      if (request.op === "changed") continue;
      setSettingsOpen(false);
      setCommandPaletteOpen(false);
      setShortcutsOpen(false);
      setMobileTabsOpen(false);
      closeDrawers();
      if (request.op === "open") {
        setSearchModalOpen(false);
        await openFile(request.path, null, undefined, request.write);
      } else if (request.op === "search") {
        openSearch("omni", request.query);
      } else {
        setSearchModalOpen(false);
        const blank = activeEditorContainer();
        if (!blank || blank.path || !blank.isBlank) openEmptyTab();
        startScratchNote();
      }
    }
  };

  const openAddContainer = (paneId = activePaneId()) => {
    if (isMobile()) return addToDrawer("left");
    setQuickPick({
      placeholder: t("Add to {panel}…", { panel: t(PANEL_TITLES[panelOfPane(paneId)]) }),
      items: containerCatalog().map((c) => ({
        id: c.kind,
        label: t(c.title),
        detail: t(c.description ?? ""),
        keywords: (c.keywords ?? []).join(" "),
        icon: () => ContainerIcon({ kind: c.kind, size: 14 }),
      })),
      onPick: (kind) => openContainerKindInPane(paneId, kind),
    });
  };

  const openShortcuts = () => {
    setSearchModalOpen(false);
    setCommandPaletteOpen(false);
    setSettingsOpen(false);
    setVaultSetupOpen(false);
    setMobileTabsOpen(false);
    setShortcutsOpen((prev) => !prev);
  };

  /** Opens the vault setup: to change `vaultId`, or with `null` to add a vault. */
  const openVaultSetup = (vaultId: string | null = vaultInfo().state.initialized ? vaultInfo().state.id : null) => {
    setSearchModalOpen(false);
    setCommandPaletteOpen(false);
    setSettingsOpen(false);
    setShortcutsOpen(false);
    setMobileTabsOpen(false);
    setVaultSetupTarget(vaultId);
    setVaultSetupOpen(true);
  };

  const refreshVaultInfo = async () => {
    const info = await getVaultInfo(rootDir());
    setVaultInfo(info);
    return info;
  };

  /** Adds or changes a vault and opens it in this window. Throws HISTORY_REPO_HAS_FILES when the
   * history repository has notes and the user has not agreed to start from them. */
  const runVaultSetup = async (payload: SetupVaultPayload) => {
    setSyncStatus("syncing");
    try {
      await flushOpenNotes();
      const res = await setupVault(payload);
      await refreshR2CredsStatus();
      const path = res.info.state.vault_path;
      if (path) {
        await loadFolder(path, { sync: false });
        await reconcileOpenNotes();
      } else {
        setVaultInfo(res.info);
      }
      if (res.seeded_from_history != null) {
        const msg = t("Started from the history repository ({count} files)", { count: res.seeded_from_history });
        setSyncStatus("ok");
        setSyncMessage(msg);
        showToast(msg);
      } else if (res.sync_result) {
        setSyncStatus("ok");
        setSyncMessage(describeSync(res.sync_result));
        showToast(describeSync(res.sync_result));
      } else {
        setSyncStatus("idle");
        setSyncMessage(null);
        showToast(t("Vault is ready"));
      }
      return res;
    } catch (err) {
      if (String(err).includes(HISTORY_REPO_HAS_FILES)) {
        setSyncStatus("idle");
      } else {
        setSyncStatus("error");
        setSyncMessage(translateError(err));
      }
      throw err;
    }
  };

  const updateVault = async (vaultId: string, patch: VaultSettingsPatch) => {
    await updateVaultSettings(vaultId, patch);
    return refreshVaultInfo();
  };

  /** Takes a vault off the list after asking; its notes stay where they are. */
  const forgetVault = async (vaultId: string) => {
    const vault = vaultInfo().vaults.find((v) => v.id === vaultId);
    if (!vault) return false;
    const ok = await confirmDialog(
      t("Remove “{name}” from Nib? Its notes stay in the folder, in R2 and in GitHub.", { name: vault.name }),
      t("Remove Vault"),
    );
    if (!ok) return false;
    await removeVault(vaultId);
    await refreshVaultInfo();
    showToast(t("Removed “{name}”", { name: vault.name }));
    return true;
  };

  /** Opens a vault's root in this window (it syncs there). */
  const openVault = async (vaultId: string) => {
    const vault = vaultInfo().vaults.find((v) => v.id === vaultId);
    if (!vault?.vault_path) return;
    await flushOpenNotes();
    await loadFolder(vault.vault_path);
  };

  const pickVault = (placeholder: string, onPick: (id: string) => void) => {
    const vaults = vaultInfo().vaults;
    if (vaults.length === 0) {
      showToast(t("No vaults yet"));
      openVaultSetup(null);
      return;
    }
    setQuickPick({
      placeholder,
      items: vaults.map((v) => ({
        id: v.id,
        label: v.name,
        detail: v.vault_path ?? "",
        keywords: `${v.mode} ${v.r2_bucket ?? ""} ${v.github_repo ?? ""}`,
      })),
      onPick,
    });
  };

  const openVaultPicker = () => pickVault(t("Open vault…"), (id) => void openVault(id));
  const removeVaultPicker = () => pickVault(t("Remove vault…"), (id) => void forgetVault(id));

  /** R2 vaults: saves the history to GitHub now. */
  const saveHistoryNow = async () => {
    if (!isRemoteVault(vaultInfo()) || vaultInfo().state.mode !== "r2") {
      showToast(t("History in GitHub is for Cloudflare R2 vaults"));
      return;
    }
    try {
      await flushOpenNotes();
      const res = await saveVaultHistory(rootDir(), false);
      await refreshVaultInfo();
      if (!res || res.added_or_changed + res.deleted === 0) showToast(t("History is up to date"));
      else showToast(t("Saved history ({count} files)", { count: res.added_or_changed + res.deleted }));
    } catch (err) {
      showToast(t("History failed: {reason}", { reason: translateError(err) }));
    }
  };

  /** Periodic history: commits when the chosen hours have passed since the last one. */
  const historyTick = async () => {
    const st = vaultInfo().state;
    if (!isRemoteVault(vaultInfo()) || st.mode !== "r2" || st.history_mode !== "periodic") return;
    try {
      await flushOpenNotes();
      const res = await saveVaultHistory(rootDir(), true);
      if (res) await refreshVaultInfo();
    } catch {
      // Tried again at the next check
    }
  };

  const clearGithubPat = async (vaultId: string = vaultInfo().state.id) => {
    const info = await clearGithubToken(vaultId);
    await refreshVaultInfo();
    return info;
  };

  // ---- Opening notes, folders and vaults ----

  /** Opens a note: in this window when it is inside the window's folder (or the window has none),
   * else in a new window rooted at the note's folder. */
  const openNotePath = async (path: string) => {
    const root = rootDir()?.replace(/\/+$/, "") ?? null;
    if (!root || path.startsWith(`${root}/`)) {
      await openFile(path);
      return;
    }
    const folder = path.slice(0, path.lastIndexOf("/")) || "/";
    await openNewWindow(folder, path);
  };

  const openFolderPath = async (dir: string) => {
    const clean = dir.replace(/\/+$/, "") || "/";
    await flushOpenNotes();
    await loadFolder(clean);
  };

  const usesDialog = () => config().open_picker === "dialog";

  const openNotePicker = async () => {
    if (usesDialog()) {
      const picked = await pickNoteDialog();
      if (picked) await openNotePath(picked);
      return;
    }
    setPathPrompt("file");
  };

  const openFolderPicker = async () => {
    if (usesDialog()) {
      const picked = await pickFolderDialog();
      if (picked) await openFolderPath(picked);
      return;
    }
    setPathPrompt("folder");
  };

  const finishOnboarding = () => {
    setOnboardingOpen(false);
    void setOnboardingDone(true);
  };

  const installCommandLine = async () => {
    try {
      const link = await installCli();
      showToast(t("Installed {path}", { path: link }));
    } catch (err) {
      showToast(translateError(err));
    }
  };

  const makeDefaultMarkdownApp = async () => {
    try {
      await makeNibDefaultForMarkdown();
      showToast(t("Nib now opens Markdown files"));
    } catch (err) {
      showToast(translateError(err));
    }
  };

  /** Tells the app's command line which commands there are, with their keys. */
  const publishCommands = () => {
    const list = pluginRegistry.getCommands().map((c) => ({
      id: c.id,
      title: c.title,
      category: c.category ?? "",
      keys: [keymap.keyOf(c.id)].filter(Boolean),
    }));
    void reportCommands(list).catch(() => {});
  };

  let syncInFlight = false;
  /** Saves what is still being typed, so that Git sees it. */
  const flushOpenNotes = async () => {
    for (const tab of editorContainers()) {
      if (tab.dirty && tab.path) await saveContainer(tab, true);
    }
  };

  /** Puts an older version of a note in its place, also when the note is gone. */
  const restoreNote = async (relativePath: string, text: string) => {
    const root = rootDir();
    if (!root) return;
    const path = `${root.replace(/\/+$/, "")}/${relativePath}`;
    if (await noteCommands.replaceText(path, text)) return;
    await writeNote(path, text, true);
    await refreshTree();
    await reconcileOpenNotes();
  };

  /** Syncs the vault rooted at this window's folder. Other folders, subfolders of a vault among
   * them, do not sync. */
  const syncNow = (silent = false, message?: string): Promise<SyncResult | null> => {
    if (!isRemoteVault(vaultInfo())) {
      if (!silent) showToast(t("This folder is not a vault, so it does not sync"));
      return Promise.resolve(null);
    }
    return syncWith(silent, () => syncVaultNow(rootDir(), message));
  };
  const switchToBranch = (name: string, create: boolean) =>
    syncWith(false, () => switchBranch(rootDir(), name, create));

  /** What every sync does with its result. */
  const afterSync = async (res: SyncResult, silent: boolean) => {
    setSyncStatus("ok");
    setSyncMessage(describeSync(res));
    await refreshVaultInfo();
    const merged = res.merged?.length ?? 0;
    if (res.pulled > 0 || res.deleted_local > 0 || res.conflicts.length > 0 || merged > 0) {
      await refreshTree();
    }
    if (res.warnings && res.warnings.length > 0) {
      const suffix = res.warnings.length > 1 ? ` (+${res.warnings.length - 1})` : "";
      showToast(`${translateError(res.warnings[0])}${suffix}`);
    } else if (!silent || res.conflicts.length > 0 || res.pulled > 0 || merged > 0) {
      showToast(describeSync(res));
    }
  };

  const syncWith = async (
    silent: boolean,
    run: () => Promise<SyncResult>,
  ): Promise<SyncResult | null> => {
    if (syncInFlight) return null;
    syncInFlight = true;
    setSyncStatus("syncing");
    try {
      await flushOpenNotes();
      const res = await run();
      await afterSync(res, silent);
      return res;
    } catch (err) {
      const msg = translateError(err);
      setSyncStatus("error");
      setSyncMessage(msg);
      if (!silent) {
        showToast(t("Sync failed: {reason}", { reason: msg }));
      }
      await refreshTree();
      return null;
    } finally {
      // Also after a failure: it may have stopped halfway through pulling
      await reconcileOpenNotes();
      syncInFlight = false;
    }
  };

  /** R2: one cheap request; pulls only when another device changed the vault. */
  const pollRemote = async () => {
    const info = vaultInfo();
    if (syncInFlight || !isRemoteVault(info) || info.state.mode !== "r2") return;
    syncInFlight = true;
    try {
      const res = await pollVault(rootDir());
      if (res) {
        await afterSync(res, true);
        await reconcileOpenNotes();
      }
    } catch {
      // Offline or the bucket is away: the next check tries again
    } finally {
      syncInFlight = false;
    }
  };

  let pushTimer: number | undefined;
  /** R2: sends edits a few seconds after the last save, like Obsidian Sync. */
  const scheduleVaultPush = () => {
    const info = vaultInfo();
    if (!isRemoteVault(info) || info.state.mode !== "r2") return;
    if (pushTimer !== undefined) window.clearTimeout(pushTimer);
    const delay = Math.max(1, info.state.r2_push_delay_sec || 1) * 1000;
    pushTimer = window.setTimeout(() => {
      pushTimer = undefined;
      if (syncInFlight) {
        scheduleVaultPush();
        return;
      }
      void syncNow(true);
    }, delay);
  };

  const refreshTrashCount = async () => {
    const entries = await listTrashedImages();
    setTrashedCount(entries.length);
  };

  const purgeTrash = async () => {
    const count = await purgeExpiredTrash(rootDir());
    await refreshTrashCount();
    showToast(count > 0 ? t("Deleted {count}", { count }) : t("Nothing to purge"));
  };

  const offloadLocalImagesToR2 = async (removeLocal = true): Promise<R2MigrationResult | null> => {
    const dir = rootDir();
    if (!dir) return null;
    await flushOpenNotes();
    const res = await migrateLocalImagesToR2(dir, removeLocal);
    await refreshTree();
    await reconcileOpenNotes();
    await refreshTrashCount();
    return res;
  };

  const refreshR2CredsStatus = async () => {
    const status = await getStorageCredentialsStatus();
    setR2CredsStatus(status);
  };

  const saveR2Creds = async (accessKeyId?: string | null, secretAccessKey?: string | null) => {
    const status = await saveR2Credentials(accessKeyId, secretAccessKey);
    setR2CredsStatus(status);
  };

  const clearR2Creds = async () => {
    const status = await clearR2Credentials();
    setR2CredsStatus(status);
  };

  const registerBuiltinCommands = () => {
    const defs: NibCommand[] = [
      { id: "nib:save", title: "Save", category: "File", defaultKeybinding: "Mod-s", run: () => void saveActiveFile() },
      { id: "nib:new-note", title: "New Note", category: "File", defaultKeybinding: "Mod-n", noRepeat: true, run: () => void createNewNote() },
      { id: "nib:rename-note", title: "Rename Note", category: "File", defaultKeybinding: "F2", noRepeat: true, run: withNote(() => activeEditorHandle()?.editTitle()) },
      { id: "nib:delete-note", title: "Delete Note", category: "File", defaultKeybinding: "Mod-Shift-Backspace", noRepeat: true, run: noteCommands.deleteNote },
      { id: "nib:duplicate-note", title: "Duplicate Note", category: "File", defaultKeybinding: "Mod-Shift-d", noRepeat: true, run: noteCommands.duplicateNote },
      { id: "nib:move-note", title: "Move Note to Folder", category: "File", noRepeat: true, run: noteCommands.moveNote },
      { id: "nib:archive-note", title: "Archive or Unarchive Note", category: "File", noRepeat: true, run: noteCommands.toggleArchived },
      { id: "nib:copy-path", title: "Copy Note Path", category: "File", run: withNote((path) => copyToClipboard(path, t("Copied path"))) },
      { id: "nib:copy-relative-path", title: "Copy Note Path in Vault", category: "File", run: withNote((path) => copyToClipboard(toRelativePath(path), t("Copied path"))) },
      { id: "nib:copy-content", title: "Copy Note Text", category: "File", run: () => void copyToClipboard(content(), t("Copied")) },
      { id: "nib:reveal-note", title: "Reveal Note in Finder", category: "File", run: withNote((path) => revealItem(path)) },
      { id: "nib:open-note-external", title: "Open Note in Default App", category: "File", run: withNote((path) => openExternal(path)) },
      { id: "nib:open-note-window", title: "Open Note in New Window", category: "File", noRepeat: true, run: withNote((path) => openAnotherWindow(rootDir(), path)) },
      { id: "nib:reveal-in-explorer", title: "Reveal Note in Explorer", category: "File", run: withNote((path) => revealInExplorer(path)) },
      { id: "nib:go-back", title: "Go Back", category: "Navigate", defaultKeybinding: "Ctrl--", run: () => void history.goBack() },
      { id: "nib:go-forward", title: "Go Forward", category: "Navigate", defaultKeybinding: "Ctrl-Shift--", run: () => void history.goForward() },
      { id: "nib:open-link", title: "Open Link", category: "Navigate", defaultKeybinding: "Alt-Enter", scope: "editor", run: edit(openLinkAtCursor) },
      { id: "nib:next-heading", title: "Go to Next Heading", category: "Navigate", scope: "editor", run: edit(md.goToHeading(1)) },
      { id: "nib:prev-heading", title: "Go to Previous Heading", category: "Navigate", scope: "editor", run: edit(md.goToHeading(-1)) },
      { id: "nib:toggle-bold", title: "Bold", category: "Format", defaultKeybinding: "Mod-b", scope: "editor", run: edit(md.toggleMark("**")) },
      { id: "nib:toggle-italic", title: "Italic", category: "Format", defaultKeybinding: "Mod-i", scope: "editor", run: edit(md.toggleMark("*")) },
      { id: "nib:toggle-strikethrough", title: "Strikethrough", category: "Format", defaultKeybinding: "Mod-Shift-x", scope: "editor", run: edit(md.toggleMark("~~")) },
      { id: "nib:toggle-code", title: "Inline Code", category: "Format", defaultKeybinding: "Mod-e", scope: "editor", run: edit(md.toggleMark("`")) },
      ...[1, 2, 3, 4, 5, 6].map((level) => ({
        id: `nib:heading-${level}`, title: `Heading ${level}`, category: "Format", defaultKeybinding: `Mod-Alt-${level}`, scope: "editor", run: edit(md.toggleHeading(level)),
      })),
      { id: "nib:undo", title: "Undo", category: "Edit", run: edit(undo) },
      { id: "nib:redo", title: "Redo", category: "Edit", run: edit(redo) },
      { id: "nib:indent", title: "Indent", category: "Edit", run: edit(indentMore) },
      { id: "nib:outdent", title: "Outdent", category: "Edit", run: edit(indentLess) },
      { id: "nib:line-up", title: "Move Line Up", category: "Edit", run: edit(moveLineUp) },
      { id: "nib:line-down", title: "Move Line Down", category: "Edit", run: edit(moveLineDown) },
      { id: "nib:cycle-heading", title: "Heading Level", category: "Format", scope: "editor", run: edit(md.cycleHeading) },
      { id: "nib:insert-tag", title: "Insert Tag", category: "Insert", scope: "editor", run: edit(md.insertText(() => "#")) },
      { id: "nib:insert-image", title: "Insert Image", category: "Insert", scope: "editor", run: pickImages },
      { id: "nib:show-tabs", title: "Show Tabs", category: "Navigate", run: () => setMobileTabsOpen(isMobile()) },
      { id: "nib:toggle-task", title: "Task: Add, Check or Uncheck", category: "Format", defaultKeybinding: "Mod-l", scope: "editor", run: edit(md.toggleTask) },
      { id: "nib:toggle-bullet-list", title: "Bullet List", category: "Format", defaultKeybinding: "Mod-Shift-8", scope: "editor", run: edit(md.toggleBulletList) },
      { id: "nib:toggle-numbered-list", title: "Numbered List", category: "Format", defaultKeybinding: "Mod-Shift-7", scope: "editor", run: edit(md.toggleNumberedList) },
      { id: "nib:toggle-quote", title: "Quote", category: "Format", defaultKeybinding: "Mod-Shift-9", scope: "editor", run: edit(md.toggleQuote) },
      { id: "nib:insert-link", title: "Insert Link", category: "Insert", defaultKeybinding: "Mod-Shift-k", scope: "editor", run: edit(md.insertLink) },
      { id: "nib:insert-code-block", title: "Insert Code Block", category: "Insert", scope: "editor", run: edit(md.insertCodeBlock) },
      { id: "nib:insert-divider", title: "Insert Divider", category: "Insert", scope: "editor", run: edit(md.insertText(() => "\n\n---\n\n")) },
      { id: "nib:insert-date", title: "Insert Date", category: "Insert", scope: "editor", run: edit(md.insertText(() => localDate())) },
      { id: "nib:insert-time", title: "Insert Time", category: "Insert", scope: "editor", run: edit(md.insertText(() => localTime())) },
      { id: "nib:close-other-tabs", title: "Close Other Tabs", category: "Container", run: () => void closeOtherTabs(activeEditorId()) },
      { id: "nib:reopen-tab", title: "Reopen Closed Tab", category: "Container", run: () => void reopenClosedTab() },
      { id: "nib:new-tab", title: "New Tab", category: "Container", defaultKeybinding: "Mod-t", noRepeat: true, run: () => openEmptyTab() },
      { id: "nib:close-tab", title: "Close Tab", category: "Container", defaultKeybinding: "Mod-w", run: () => void closeTab() },
      { id: "nib:close-window", title: "Close Window", category: "Window", defaultKeybinding: "Mod-Shift-w", noRepeat: true, run: () => void closeWindow() },
      { id: "nib:next-tab", title: "Next Container", category: "Container", keys: ["Mod-Shift-]", "Ctrl-Tab"], run: () => nextTab() },
      { id: "nib:prev-tab", title: "Previous Container", category: "Container", keys: ["Mod-Shift-[", "Ctrl-Shift-Tab"], run: () => prevTab() },
      { id: "nib:move-container-next-pane", title: "Move Container to Next Pane", category: "Container", run: () => moveActiveContainerToNextPane() },
      { id: "nib:add-container", title: "Add Container", category: "Container", run: () => openAddContainer() },
      { id: "nib:remove-container", title: "Remove Container", category: "Container", run: () => void removeContainer() },
      { id: "nib:split-pane", title: "Split Pane Right", category: "Pane", defaultKeybinding: "Mod-\\", noRepeat: true, run: () => splitPane(undefined, "horizontal") },
      { id: "nib:split-pane-vertical", title: "Split Pane Down", category: "Pane", defaultKeybinding: "Mod-Alt-\\", noRepeat: true, run: () => splitPane(undefined, "vertical") },
      { id: "nib:close-pane", title: "Close Pane", category: "Pane", defaultKeybinding: "Mod-Shift-\\", noRepeat: true, run: () => void closePane() },
      { id: "nib:focus-next-pane", title: "Focus Next Pane", category: "Pane", defaultKeybinding: "Mod-Alt-Right", run: () => focusAdjacentPane(1) },
      { id: "nib:focus-prev-pane", title: "Focus Previous Pane", category: "Pane", defaultKeybinding: "Mod-Alt-Left", run: () => focusAdjacentPane(-1) },
      { id: "nib:focus-pane-left", title: "Focus Pane Left", category: "Pane", run: () => focusPaneDirection("left") },
      { id: "nib:focus-pane-right", title: "Focus Pane Right", category: "Pane", run: () => focusPaneDirection("right") },
      { id: "nib:focus-pane-up", title: "Focus Pane Up", category: "Pane", run: () => focusPaneDirection("up") },
      { id: "nib:focus-pane-down", title: "Focus Pane Down", category: "Pane", run: () => focusPaneDirection("down") },
      { id: "nib:new-window", title: "New Window", category: "Window", defaultKeybinding: "Mod-Shift-n", noRepeat: true, run: () => void openAnotherWindow() },
      { id: "nib:open-note", title: "Open Note…", category: "File", defaultKeybinding: "Mod-o", noRepeat: true, run: () => void openNotePicker() },
      { id: "nib:open-folder", title: "Open Folder…", category: "File", defaultKeybinding: "Mod-Shift-o", noRepeat: true, run: () => void openFolderPicker() },
      { id: "nib:open-vault", title: "Open Vault…", category: "Vault", defaultKeybinding: "Mod-Ctrl-o", noRepeat: true, run: () => openVaultPicker() },
      { id: "nib:vault-add", title: "Vault: Add Vault…", category: "Vault", run: () => openVaultSetup(null) },
      { id: "nib:vault-remove", title: "Vault: Remove Vault…", category: "Vault", run: () => removeVaultPicker() },
      { id: "nib:vault-settings", title: "Vault: Sync Settings", category: "Vault", run: () => openSettings({ section: "sync" }) },
      { id: "nib:vault-history-now", title: "Vault: Save History to GitHub Now", category: "Vault", run: () => void saveHistoryNow() },
      { id: "nib:install-cli", title: "Install Command Line Tool", category: "App", run: () => void installCommandLine() },
      { id: "nib:default-markdown-app", title: "Make Nib the Default App for Markdown", category: "App", run: () => void makeDefaultMarkdownApp() },
      { id: "nib:welcome", title: "Show Welcome Guide", category: "App", run: () => setOnboardingOpen(true) },
      { id: "nib:toggle-left-panel", title: "Toggle Left Side Panel", category: "Panel", defaultKeybinding: "Mod-Shift-s", run: () => void togglePanel("left") },
      { id: "nib:toggle-right-panel", title: "Toggle Right Side Panel", category: "Panel", defaultKeybinding: "Mod-Shift-.", run: () => void togglePanel("right") },
      { id: "nib:toggle-bottom-panel", title: "Toggle Bottom Panel", category: "Panel", defaultKeybinding: "Mod-Shift-b", run: () => void togglePanel("bottom") },
      { id: "nib:resize-panel-grow", title: "Resize Panel: Grow", category: "Panel", run: () => resizeFocusedPanel("grow") },
      { id: "nib:resize-panel-shrink", title: "Resize Panel: Shrink", category: "Panel", run: () => resizeFocusedPanel("shrink") },
      { id: "nib:resize-panel-left", title: "Resize Panel: Left", category: "Panel", defaultKeybinding: "Ctrl-Alt-h", run: () => resizeFocusedPanel("left") },
      { id: "nib:resize-panel-right", title: "Resize Panel: Right", category: "Panel", defaultKeybinding: "Ctrl-Alt-l", run: () => resizeFocusedPanel("right") },
      { id: "nib:resize-panel-up", title: "Resize Panel: Up", category: "Panel", defaultKeybinding: "Ctrl-Alt-k", run: () => resizeFocusedPanel("up") },
      { id: "nib:resize-panel-down", title: "Resize Panel: Down", category: "Panel", defaultKeybinding: "Ctrl-Alt-j", run: () => resizeFocusedPanel("down") },
      { id: "nib:focus-explorer", title: "Focus Explorer", category: "Container", run: () => focusKind("explorer") },
      { id: "nib:focus-properties", title: "Focus Properties", category: "Container", run: () => focusKind("properties") },
      { id: "nib:toggle-explorer-hidden", title: "Show or Hide Hidden Files", category: "Explorer", run: () => void toggleExplorerSetting("show_hidden") },
      { id: "nib:toggle-explorer-ignored", title: "Show or Hide Gitignored Files", category: "Explorer", run: () => void toggleExplorerSetting("show_ignored") },
      { id: "nib:toggle-archived", title: "Show or Hide Archived Notes", category: "Explorer", run: () => void toggleExplorerSetting("show_archived") },
      { id: "nib:explorer-change-dir", title: "Explorer: Change Directory", category: "Explorer", run: () => openChangeDirModal() },
      { id: "nib:explorer-up-dir", title: "Explorer: Parent Directory", category: "Explorer", run: () => void explorerGoUp() },
      { id: "nib:explorer-reset-dir", title: "Explorer: Reset to Workspace Root", category: "Explorer", run: () => resetExplorerDirectory() },
      { id: "nib:toggle-topbar", title: "Toggle Tab Bar", category: "View", run: () => void toggleTopbar() },
      { id: "nib:toggle-statusbar", title: "Toggle Status Bar", category: "View", run: () => void toggleStatusbar() },
      { id: "nib:toggle-animations", title: "Toggle Animations", category: "View", run: () => void toggleAnimations() },
      { id: "nib:toggle-vim", title: "Toggle Vim Mode", category: "Editor", defaultKeybinding: "Mod-Shift-v", run: () => void toggleVimMode() },
      { id: "nib:cycle-render-mode", title: "Cycle Render Mode", category: "Editor", defaultKeybinding: "Mod-Shift-m", run: () => void cycleRenderMode() },
      { id: "nib:toggle-editor-width", title: "Toggle Editor Width", category: "Editor", run: () => void toggleEditorWidth() },
      { id: "nib:cycle-line-numbers", title: "Cycle Line Numbers", category: "Editor", run: () => void cycleLineNumberMode() },
      { id: "nib:open-settings", title: "Settings", category: "App", defaultKeybinding: "Mod-,", run: () => openSettings() },
      { id: "nib:command-palette", title: "Command Palette", category: "App", defaultKeybinding: "Mod-Shift-p", run: () => openCommandPalette() },
      { id: "nib:search-omni", title: "Omni Search", category: "Search", defaultKeybinding: "Mod-k", run: () => openSearch("omni") },
      { id: "nib:search-files", title: "Find File", category: "Search", defaultKeybinding: "Mod-p", run: () => openSearch("files") },
      { id: "nib:search-content", title: "Search Content", category: "Search", defaultKeybinding: "Mod-Shift-f", run: () => openSearch("content") },
      { id: "nib:search-tags", title: "Search Tags", category: "Search", defaultKeybinding: "Mod-Shift-t", run: () => openSearch("tags") },
      { id: "nib:sync-now", title: "Sync Now", category: "Sync", defaultKeybinding: "Mod-Shift-g", run: () => void syncNow(false) },
      { id: "nib:vault-setup", title: "Vault: Set Up This Vault…", category: "Sync", run: () => openVaultSetup() },
      { id: "nib:shortcuts", title: "Keyboard Shortcuts", category: "App", defaultKeybinding: "Mod-/", run: () => openShortcuts() },
    ];

    const disposers = defs.map((cmd) =>
      pluginRegistry.registerCommand({ ...cmd, desktopOnly: isDesktopCommand(cmd) }),
    );
    return () => {
      for (const d of disposers) d();
    };
  };

  const findFirstMarkdownFile = (nodes: FileNode[]): string | null => {
    for (const node of nodes) {
      if (!node.is_dir && /\.(md|markdown)$/i.test(node.name) && !node.is_hidden && !node.is_ignored) {
        return node.path;
      }
    }
    for (const node of nodes) {
      if (node.is_dir && !node.is_hidden && !node.is_ignored) {
        const found = findFirstMarkdownFile(node.children);
        if (found) return found;
      }
    }
    return null;
  };

  const bootstrap = async () => {
    const [target, local, initialConfig, paths, creds, vInfo] = await Promise.all([
      getWindowLaunchTarget(),
      getLocalState(),
      getConfig(null),
      getConfigPaths(null),
      getStorageCredentialsStatus(),
      getVaultInfo(),
    ]);

    const mobilePlatform = vInfo.platform === "mobile" || isMobileUI();
    setIsMobile(mobilePlatform);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.platform = mobilePlatform ? "mobile" : "desktop";
    }
    setLeftVisible(mobilePlatform ? false : local.sidebar_visible);
    setLeftPanelWidth(initialConfig.appearance.sidebar_width);
    setRightPanelWidth(initialConfig.appearance.sidebar_width);
    setConfig(initialConfig);
    setConfigPaths(paths);
    setR2CredsStatus(creds);
    setVaultInfo(vInfo);
    applyThemeTokens(initialConfig);
    if (!mobilePlatform && isTauriRuntime()) void getCurrentWindow().onCloseRequested(beforeClose);

    // On mobile (iOS), run Obsidian-style first-launch vault setup if uninitialized
    if (vInfo.platform === "mobile" && !vInfo.state.initialized) {
      setVaultSetupTarget(null);
      setVaultSetupOpen(true);
      return;
    }
    // The desktop works without a vault; a guide in the corner offers one the first time
    if (!mobilePlatform && !vInfo.onboarding_done) setOnboardingOpen(true);

    const initialRoot = target.root_dir ?? (mobilePlatform ? vInfo.state.vault_path : null) ?? null;
    if (initialRoot) {
      try {
        await loadFolder(initialRoot, { sync: false });
      } catch {
        // Folder may have been moved or not yet created
      }
    }

    // A new window without a note of its own can bring back a closed one, as Settings say. A folder
    // given on the command line is opened as asked.
    const startup = initialConfig.startup_behavior;
    const restores =
      !mobilePlatform &&
      (startup === "restore" || startup === "close_window") &&
      !target.file_path &&
      target.draft_content == null &&
      !target.from_command_line;
    const saved = restores ? await takeWindowState(startup === "close_window") : null;
    const restored = Boolean(saved && saved.containers.length > 0);
    if (saved && restored) await applyWindowState(saved);

    // Inherit panel layout when spawned from a detached tab or "New Window"
    const inherited = restored ? null : target.inherited_layout;
    if (inherited && !mobilePlatform) {
      const nextPanes: PaneNode[] = [];
      const seenPaneIds = new Set<string>();
      for (const p of inherited.panes) {
        const panel = (p.panel as PanelId) || "left";
        if (panel === "center" || seenPaneIds.has(p.id)) continue;
        seenPaneIds.add(p.id);
        nextPanes.push({
          id: p.id,
          panel,
          activeContainerId: p.active_container_id ?? null,
        });
      }
      const ensureSidePane = (panel: PanelId, fallbackId: string) => {
        if (!nextPanes.some((p) => p.panel === panel)) {
          nextPanes.push({ id: fallbackId, panel, activeContainerId: null });
          seenPaneIds.add(fallbackId);
        }
      };
      ensureSidePane("left", "pane-left-1");
      const mainPane: PaneNode = {
        id: "pane-main-1",
        panel: "center",
        activeContainerId: activeEditorId(),
      };
      nextPanes.push(mainPane);
      ensureSidePane("right", "pane-right-1");
      ensureSidePane("bottom", "pane-bottom-1");

      const freshMainEditor = makeEmptyEditorContainer("pane-main-1");
      mainPane.activeContainerId = freshMainEditor.id;

      const nextContainers: ContainerTab[] = [freshMainEditor];
      const seenContainerIds = new Set<string>([freshMainEditor.id]);
      for (const c of inherited.containers) {
        if (c.kind === "editor" || seenContainerIds.has(c.id)) continue;
        if (!seenPaneIds.has(c.pane_id)) continue;
        seenContainerIds.add(c.id);
        nextContainers.push({
          id: c.id,
          kind: c.kind,
          paneId: c.pane_id,
          title: c.title,
        });
      }

      const nextWeights: Record<string, number> = {};
      for (const p of inherited.panes) {
        if (p.weight && Number.isFinite(p.weight)) nextWeights[p.id] = p.weight;
      }

      setPanes(nextPanes);
      setCenterLayout({ type: "leaf", paneId: "pane-main-1" });
      setPaneWeights(nextWeights);
      setContainers(nextContainers);
      setActiveEditorId(freshMainEditor.id);
      setActivePaneId("pane-main-1");
      setLastPaneByPanel({
        left: nextPanes.find((p) => p.panel === "left")?.id ?? "pane-left-1",
        center: "pane-main-1",
        right: nextPanes.find((p) => p.panel === "right")?.id ?? "pane-right-1",
        bottom: nextPanes.find((p) => p.panel === "bottom")?.id ?? "pane-bottom-1",
      });
      setLeftVisible(inherited.left_visible);
      setRightVisible(inherited.right_visible);
      setBottomVisible(inherited.bottom_visible);
      if (inherited.left_width >= 160) setLeftPanelWidth(inherited.left_width);
      if (inherited.right_width >= 160) setRightPanelWidth(inherited.right_width);
      if (inherited.bottom_height >= 100) setBottomPanelHeight(inherited.bottom_height);
      setFileLoadVersion((v) => v + 1);
    }

    if (target.file_path) {
      await openFile(target.file_path);
    } else if (target.draft_content !== undefined && target.draft_content !== null) {
      const ed = activeEditorContainer();
      if (ed) {
        updateContainer(ed.id, {
          title: target.draft_title || "Untitled",
          content: target.draft_content,
          dirty: target.draft_content.length > 0,
          isBlank: false,
        });
        setFileLoadVersion((v) => v + 1);
      }
    } else if (inherited || restored) {
      // A fresh window with inherited panels stays on its blank tab
    } else if (mobilePlatform) {
      // On mobile (Obsidian iOS behavior): reopen last opened note (or first vault note), never auto-create Untitled
      let opened = false;
      if (local.last_opened_file) {
        try {
          await openFile(local.last_opened_file);
          opened = true;
        } catch {
          opened = false;
        }
      }
      if (!opened) {
        const firstNote = findFirstMarkdownFile(fileTree());
        if (firstNote) {
          try {
            await openFile(firstNote);
          } catch {
            // Stay on clean blank tab if vault has no readable notes
          }
        }
      }
    }

    if (isRemoteVault(vaultInfo()) && vaultInfo().state.sync_on_startup) {
      void syncNow(true);
    }
    scheduleWindowStateSync();
  };

  const attachPluginHost = () =>
    pluginRegistry.attachHost({
      getEditorView: () => activeEditorHandle()?.view ?? null,
      getContent: () => content(),
      setContent: (next) => onEditorContentChange(next),
      getRootDir: () => rootDir(),
      getActiveFilePath: () => activeFilePath(),
      openFile: (path, line) => openFile(path, line),
      getLayout: () => ({
        rootDir: rootDir(),
        activePaneId: activePaneId(),
        focusedPanel: focusedPanel(),
        activeFilePath: activeFilePath(),
        panes: panes().map((p) => ({
          id: p.id,
          panel: p.panel,
          activeContainerId: p.activeContainerId,
        })),
        containers: containers().map((c) => ({
          id: c.id,
          kind: c.kind,
          paneId: c.paneId,
          title: c.title,
          path: c.path,
        })),
      }),
      togglePanel: (panel) => togglePanel(panel),
      splitPane: (paneId) => splitPane(paneId),
      openContainer: (kind, paneId) =>
        openContainerKindInPane(paneId ?? activePaneId(), kind as ContainerKind),
      showToast: (msg) => showToast(msg),
      getConfig: () => config(),
      updateConfig: (next) => updateConfig(next),
    });

  return {
    config,
    setConfig,
    applyThemeTokens,
    configPaths,
    r2CredsStatus,
    refreshR2CredsStatus,
    saveR2Creds,
    clearR2Creds,
    vaultInfo,
    setVaultInfo,
    refreshVaultInfo,
    vaultSetupOpen,
    setVaultSetupOpen,
    openVaultSetup,
    shortcutsOpen,
    setShortcutsOpen,
    openShortcuts,
    openAddContainer,
    drawerKind,
    selectInDrawer,
    addToDrawer,
    closeDrawers,
    createNoteNamed,
    changeDirModalOpen,
    setChangeDirModalOpen,
    openChangeDirModal,
    contextMenu,
    openContextMenu,
    closeContextMenu,
    startScratchNote,
    runIntents,
    searchSeed,
    runVaultSetup,
    vaultSetupTarget,
    setVaultSetupTarget,
    updateVault,
    forgetVault,
    openVault,
    openVaultPicker,
    removeVaultPicker,
    saveHistoryNow,
    historyTick,
    pollRemote,
    scheduleVaultPush,
    isVaultWindow: () => isRemoteVault(vaultInfo()),
    pathPrompt,
    setPathPrompt,
    openNotePicker,
    openNotePath,
    openFolderPath,
    onboardingOpen,
    setOnboardingOpen,
    finishOnboarding,
    installCommandLine,
    makeDefaultMarkdownApp,
    publishCommands,
    clearGithubPat,
    syncStatus,
    syncMessage,
    syncNow,
    rootDir,
    fileTree,
    explorerRootDir,
    explorerDir,
    explorerTree,
    setExplorerDirectory,
    explorerGoUp,
    resetExplorerDirectory,
    panes,
    centerLayout,
    containers,
    panesInPanel,
    containersInPane,
    activeContainerInPane,
    panelOfPane,
    editorContainers,
    activePaneId,
    activeEditorId,
    activeEditorContainer,
    activeFilePath,
    content,
    setContent,
    fileLoadVersion,
    dirty,
    setDirty,
    focusedPanel,
    focusPane,
    focusMainPanel,
    focusEditor: () => focusActiveEditor(),
    dragState,
    startContainerDrag,
    wasJustDragged,
    isMobile,
    leftVisible,
    setLeftVisible,
    rightVisible,
    setRightVisible,
    bottomVisible,
    setBottomVisible,
    leftPanelWidth,
    setLeftPanelWidth,
    rightPanelWidth,
    setRightPanelWidth,
    bottomPanelHeight,
    setBottomPanelHeight,
    paneWeight,
    resizeFocusedPanel,
    isPanelVisible,
    setPanelVisible,
    togglePanel,
    togglePanelVisibility,
    mobileTabsOpen,
    setMobileTabsOpen,
    registerEditor,
    unregisterEditor,
    editActiveTitle: () => activeEditorHandle()?.editTitle(),
    activeEditorView: () => activeEditorHandle()?.view ?? null,
    selectContainer,
    moveContainerToPane,
    moveContainerToPanel,
    openEmptyTab,
    openContainerKindInPane,
    splitPane,
    canSplitPanel,
    closePane,
    focusAdjacentPane,
    focusPaneDirection,
    moveActiveContainerToNextPane,
    removeContainer,
    closeTab,
    nextTab,
    prevTab,
    settingsOpen,
    setSettingsOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    searchModalOpen,
    setSearchModalOpen,
    closeWindow,
    scheduleWindowStateSync,
    attachPluginHost,
    searchMode,
    setSearchMode,
    pendingJumpLine,
    setPendingJumpLine,
    toast,
    showToast,
    trashedCount,
    refreshTrashCount,
    purgeTrash,
    offloadLocalImagesToR2,
    sidebarCreateMode,
    setSidebarCreateMode,
    vimMode,
    setVimMode,
    cursor,
    setCursor,
    bootstrap,
    registerBuiltinCommands,
    loadFolder,
    refreshTree,
    reconcileOpenNotes,
    restoreMissingNote,
    openFile,
    openFileInNewTab,
    openFileInSplit,
    closeOtherTabs,
    closeTabsToRight,
    saveActiveFile,
    onEditorContentChange,
    createNewNote,
    createNoteInline,
    createFolderInline,
    renameItem,
    moveItems,
    copyItems,
    openExternal,
    openLink,
    revealItem,
    copyToClipboard,
    toRelativePath,
    isBinaryFileName,
    isPathManuallyHidden,
    isExtensionHidden,
    toggleExplorerSetting,
    keymap,
    containerSetting,
    setContainerSetting,
    settingsTarget,
    quickPick,
    setQuickPick,
    revealRequest,
    revealInExplorer,
    history,
    setArchived: noteCommands.setArchived,
    replaceNoteText: noteCommands.replaceText,
    restoreNote,
    flushOpenNotes,
    switchBranch: switchToBranch,
    gitSynced: () => vaultInfo().state.mode === "github" && vaultInfo().state.initialized,
    cloudSynced: () =>
      (vaultInfo().state.mode === "github" || vaultInfo().state.mode === "r2") &&
      vaultInfo().state.initialized,
    noteCommands,
    toggleHiddenPath,
    deleteItem,
    openFolderPicker,
    openAnotherWindow,
    updateConfig,
    toggleVimMode,
    cycleRenderMode,
    toggleEditorWidth,
    cycleLineNumberMode,
    focusKind,
    toggleTopbar,
    toggleStatusbar,
    toggleAnimations,
    statusbarCommandShown,
    setStatusbarCommandShown,
    openSearch,
    openCommandPalette,
    openSettings,
  };
}

export type WindowStore = ReturnType<typeof createWindowStore>;
