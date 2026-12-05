import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  CopyPlus,
  ExternalLink,
  Eye,
  EyeOff,
  FilePlus,
  FileText,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  Pencil,
  RotateCcw,
  Rows2,
  Search,
  Settings2,
  Trash2,
} from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { containerActionId, useContainerActions } from "../containers/actions";
import { t } from "../i18n";
import { translateError } from "../i18n/messages";
import { confirmDialog, type FileNode } from "../state/ipc";
import type { WindowStore } from "../state/store";
import type { NibSettingValue } from "../plugins/types";
import { formatShortcutInline } from "../utils/keybinds";
import { rearrange } from "../utils/rearrange";
import { isComposingKey } from "../utils/listCursor";
import { createLongPress, isMobileUI } from "../utils/longPress";
import type { ContextMenuItem } from "./ContextMenu";

interface FlatTreeItem {
  node: FileNode;
  depth: number;
  parentPath: string | null;
  dimmed: boolean;
  manuallyHidden: boolean;
}

/** The tree arrives sorted by name with folders first. */
function sortNodes(nodes: FileNode[], sort: string, foldersFirst: boolean): FileNode[] {
  if (sort === "name" && foldersFirst) return nodes;
  return [...nodes].sort((a, b) => {
    if (foldersFirst && a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    const byName = a.name.toLowerCase().localeCompare(b.name.toLowerCase(), undefined, {
      numeric: true,
    });
    if (sort === "modified") return (b.modified ?? 0) - (a.modified ?? 0) || byName;
    return sort === "name_desc" ? -byName : byName;
  });
}

export function ExplorerPane(props: { store: WindowStore; paneId: string }) {
  let explorerRef: HTMLDivElement | undefined;
  let createInputRef: HTMLInputElement | undefined;
  let renameInputRef: HTMLInputElement | undefined;

  const [expandedDirs, setExpandedDirs] = createSignal<Set<string>>(new Set());
  const [cursorIndex, setCursorIndex] = createSignal<number>(0);
  const [cursorPath, setCursorPath] = createSignal<string | null>(null);
  const [selectedPaths, setSelectedPaths] = createSignal<Set<string>>(new Set());
  const [renamingPath, setRenamingPath] = createSignal<string | null>(null);
  const [renameDraft, setRenameDraft] = createSignal<string>("");
  const [createDraft, setCreateDraft] = createSignal<string>("");
  const [createTargetOverride, setCreateTargetOverride] = createSignal<string | null>(null);

  let renameDone = false;
  let createDone = false;

  const isFocused = () => {
    if (props.store.activePaneId() !== props.paneId) return false;
    const panel = props.store.panelOfPane(props.paneId);
    if (!props.store.isPanelVisible(panel)) return false;
    return props.store.activeContainerInPane(props.paneId)?.kind === "explorer";
  };

  const setting = <T extends NibSettingValue>(key: string) =>
    props.store.containerSetting<T>("explorer", key);
  const showHidden = () => setting<boolean>("show_hidden");
  const showIgnored = () => setting<boolean>("show_ignored");
  const shortcut = (action: string) =>
    formatShortcutInline(props.store.keymap.keyOf(containerActionId("explorer", action)));
  const isGitVault = () =>
    props.store.vaultInfo().state.initialized && props.store.vaultInfo().state.mode === "github";

  /** Direct children of explorerDir start at depth 0; all folders start collapsed by default */
  const flatItems = createMemo<FlatTreeItem[]>((before) => {
    if (!props.store.explorerDir()) return [];
    const out: FlatTreeItem[] = [];
    // A row that looks the same stays the same one, so opening a folder does not draw all others anew
    const known = new Map(before.map((item) => [item.node.path, item]));
    const expanded = expandedDirs();
    const allowHidden = showHidden();
    const allowIgnored = showIgnored();
    const allowArchived = setting<boolean>("show_archived");
    const sort = setting<string>("sort");
    const foldersFirst = setting<boolean>("folders_first");

    const walk = (nodes: FileNode[], depth: number, parentPath: string | null) => {
      for (const node of sortNodes(nodes, sort, foldersFirst)) {
        const manuallyHidden = props.store.isPathManuallyHidden(node.path);
        const extHidden = !node.is_dir && props.store.isExtensionHidden(node.name);
        const dotHidden = Boolean(node.is_hidden);
        const gitIgnored = Boolean(node.is_ignored);

        const isHiddenItem = dotHidden || manuallyHidden || extHidden;
        if (gitIgnored && !allowIgnored) continue;
        if (isHiddenItem && !allowHidden) continue;
        if (node.is_archived && !allowArchived) continue;

        const dimmed = isHiddenItem || gitIgnored || Boolean(node.is_archived);
        const item = { node, depth, parentPath, dimmed, manuallyHidden };
        const old = known.get(node.path);
        const same =
          old &&
          old.node.name === node.name &&
          old.node.is_dir === node.is_dir &&
          old.depth === depth &&
          old.parentPath === parentPath &&
          old.dimmed === dimmed &&
          old.manuallyHidden === manuallyHidden;
        out.push(same ? Object.assign(old, { node }) : item);
        if (node.is_dir && expanded.has(node.path)) {
          walk(node.children, depth + 1, node.path);
        }
      }
    };
    walk(props.store.explorerTree(), 0, null);
    return out;
  }, []);

  const moveCursorToIndex = (nextIdx: number) => {
    const list = flatItems();
    if (list.length === 0) {
      setCursorIndex(0);
      setCursorPath(null);
      return;
    }
    const clamped = Math.max(0, Math.min(list.length - 1, nextIdx));
    setCursorIndex(clamped);
    setCursorPath(list[clamped]?.node.path ?? null);
  };

  const scrollHalfPage = (direction: 1 | -1) => {
    const list = flatItems();
    if (list.length === 0) return;
    const container = explorerRef;
    const firstRow = container?.querySelector<HTMLElement>("[data-tree-idx]");
    const rowHeight = Math.max(20, firstRow?.offsetHeight || 28);
    const viewportHeight = container?.clientHeight || rowHeight * 12;
    const step = Math.max(1, Math.floor(viewportHeight / rowHeight / 2));
    if (container) {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = Math.max(
        0,
        Math.min(maxScroll, container.scrollTop + direction * step * rowHeight),
      );
    }
    moveCursorToIndex(cursorIndex() + direction * step);
  };

  // Preserve selection by path across H/I toggles & tree refreshes so keyboard actions never retarget
  createEffect(() => {
    const list = flatItems();
    const targetPath = cursorPath();
    if (targetPath) {
      const foundIdx = list.findIndex((x) => x.node.path === targetPath);
      if (foundIdx >= 0) {
        if (foundIdx !== cursorIndex()) setCursorIndex(foundIdx);
        return;
      }
    }
    const max = Math.max(0, list.length - 1);
    if (cursorIndex() > max) setCursorIndex(max);
    setCursorPath(list[Math.min(cursorIndex(), max)]?.node.path ?? null);
  });

  createEffect(() => {
    if (
      !isMobileUI() &&
      isFocused() &&
      explorerRef &&
      document.activeElement !== explorerRef &&
      !explorerRef.contains(document.activeElement)
    ) {
      queueMicrotask(() => explorerRef?.focus());
    }
  });

  // Reset folder expansion whenever explorer directory changes so folders always start collapsed
  createEffect(() => {
    props.store.explorerDir();
    setExpandedDirs(new Set<string>());
  });

  createEffect(() => {
    const idx = cursorIndex();
    if (!isMobileUI() && isFocused()) {
      queueMicrotask(() => {
        const el = explorerRef?.querySelector(`[data-tree-idx="${idx}"]`) as HTMLElement | null;
        el?.scrollIntoView({ block: "nearest" });
      });
    }
  });

  createEffect(() => {
    if (props.store.sidebarCreateMode()) {
      createDone = false;
      setCreateDraft("");
      queueMicrotask(() => createInputRef?.focus());
    }
  });

  /** Opens the folders above a note and puts the cursor on it. */
  const reveal = (path: string) => {
    const root = props.store.explorerDir()?.replace(/\/+$/, "");
    if (!root || !path.startsWith(`${root}/`)) return;
    const folders = path.slice(root.length + 1).split("/").slice(0, -1);
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let at = root;
      for (const folder of folders) next.add((at = `${at}/${folder}`));
      return next;
    });
    setCursorPath(path);
    queueMicrotask(() =>
      explorerRef?.querySelector(".nib-tree-item.is-active")?.scrollIntoView({ block: "nearest" }),
    );
  };

  createEffect(() => {
    const path = props.store.activeFilePath();
    if (path && setting<boolean>("auto_reveal")) reveal(path);
  });
  createEffect(
    on(
      () => props.store.revealRequest(),
      (request) => request && reveal(request.path),
      { defer: true },
    ),
  );

  const toggleDir = (dirPath: string, forceOpen?: boolean) => {
    const change = () =>
      setExpandedDirs((prev) => {
        const next = new Set(prev);
        if (forceOpen ?? !next.has(dirPath)) next.add(dirPath);
        else next.delete(dirPath);
        return next;
      });
    if (!isMobileUI()) return void change();
    void rearrange(explorerRef, ".nib-tree-item", change, {
      duration: 260,
      enterFrom: "translate3d(0, -10px, 0)",
    });
  };

  const expandAllDirs = () => {
    const all = new Set<string>();
    const collect = (nodes: FileNode[]) => {
      for (const n of nodes) {
        if (n.is_dir) {
          all.add(n.path);
          collect(n.children);
        }
      }
    };
    collect(props.store.explorerTree());
    setExpandedDirs(all);
  };

  const collapseAllDirs = () => {
    setExpandedDirs(new Set<string>());
  };

  const getTargetDirForCursor = (): string | null => {
    const override = createTargetOverride();
    if (override) return override;
    const item = flatItems()[cursorIndex()];
    if (!item) return props.store.explorerDir();
    if (item.node.is_dir) return item.node.path;
    return item.parentPath ?? props.store.explorerDir();
  };

  const startCreateIn = (mode: "note" | "folder", dirPath?: string | null) => {
    setCreateTargetOverride(dirPath ?? null);
    if (dirPath) toggleDir(dirPath, true);
    props.store.setSidebarCreateMode(mode);
  };

  const startRename = (node: FileNode) => {
    const display = node.is_dir ? node.name : node.name.replace(/\.(md|markdown)$/i, "");
    renameDone = false;
    setRenameDraft(display);
    setRenamingPath(node.path);
    queueMicrotask(() => {
      renameInputRef?.focus();
      renameInputRef?.select();
    });
  };

  const cancelRename = () => {
    renameDone = true;
    setRenamingPath(null);
    if (isFocused()) queueMicrotask(() => explorerRef?.focus());
  };

  const commitRename = () => {
    if (renameDone) return;
    renameDone = true;
    const path = renamingPath();
    const val = renameDraft().trim();
    setRenamingPath(null);
    if (path && val) void props.store.renameItem(path, val);
    if (isFocused()) queueMicrotask(() => explorerRef?.focus());
  };

  const cancelCreate = () => {
    createDone = true;
    setCreateTargetOverride(null);
    props.store.setSidebarCreateMode(null);
    if (isFocused()) queueMicrotask(() => explorerRef?.focus());
  };

  const commitCreate = () => {
    if (createDone) return;
    createDone = true;
    const mode = props.store.sidebarCreateMode();
    const val = createDraft().trim();
    const targetDir = getTargetDirForCursor();
    setCreateTargetOverride(null);
    if (val && mode === "note") {
      // Closes the field itself once the note is open, so the keyboard can stay up on mobile
      void props.store.createNoteInline(val, targetDir);
      return;
    }
    props.store.setSidebarCreateMode(null);
    if (val && mode === "folder") void props.store.createFolderInline(val, targetDir);
  };

  const toggleSelectPath = (path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const openFileAndFocus = (node: FileNode) => {
    if (props.store.isBinaryFileName(node.name)) {
      void props.store.openExternal(node.path);
      return;
    }
    void props.store
      .openFile(node.path)
      .then(() => {
        // On iOS/mobile, open note in reading view without jumping the software keyboard open
        if (!isMobileUI()) props.store.focusEditor();
      })
      .catch((err) => props.store.showToast(translateError(err)));
  };

  const confirmDelete = async (paths: string[]) => {
    if (paths.length === 0) return;
    const name = paths[0].split("/").pop() ?? paths[0];
    const ok = await confirmDialog(
      paths.length === 1
        ? t("Delete “{name}”?", { name })
        : t("Delete {count} items?", { count: paths.length }),
      t("Delete"),
    );
    if (!ok) return;
    for (const path of paths) await props.store.deleteItem(path);
  };

  const buildVisibilityMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        label: t("Show Hidden Files"),
        shortcut: shortcut("toggle-hidden"),
        checked: showHidden(),
        onSelect: () => void props.store.toggleExplorerSetting("show_hidden"),
      },
    ];
    if (isGitVault()) {
      items.push({
        label: t("Show Gitignored Files"),
        shortcut: shortcut("toggle-ignored"),
        checked: showIgnored(),
        onSelect: () => void props.store.toggleExplorerSetting("show_ignored"),
      });
    }
    items.push({
      label: t("Show Archived Notes"),
      shortcut: shortcut("toggle-archived"),
      checked: setting<boolean>("show_archived"),
      onSelect: () => void props.store.toggleExplorerSetting("show_archived"),
    });
    return items;
  };

  const openItemContextMenu = (
    clientX: number,
    clientY: number,
    item: FlatTreeItem,
    idx: number,
  ) => {
    moveCursorToIndex(idx);
    if (!isMobileUI()) props.store.focusPane(props.paneId, false);

    const mobile = isMobileUI();
    const node = item.node;
    const isBinary = !node.is_dir && props.store.isBinaryFileName(node.name);
    const parentDir = item.parentPath ?? props.store.explorerDir();

    const items: ContextMenuItem[] = [];

    if (node.is_dir) {
      const expanded = expandedDirs().has(node.path);
      items.push(
        {
          label: t("New Note Here"),
          shortcut: shortcut("new-note"),
          icon: () => <FilePlus size={14} />,
          onSelect: () => startCreateIn("note", node.path),
        },
        {
          label: t("New Folder Here"),
          shortcut: shortcut("new-folder"),
          icon: () => <FolderPlus size={14} />,
          onSelect: () => startCreateIn("folder", node.path),
        },
        { type: "separator" },
        {
          label: expanded ? t("Collapse Folder") : t("Expand Folder"),
          icon: () => (expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />),
          onSelect: () => toggleDir(node.path),
        },
        {
          label: t("Open as Explorer Root"),
          icon: () => <FolderOpen size={14} />,
          onSelect: () => void props.store.setExplorerDirectory(node.path),
        },
      );
    } else {
      items.push({
        label: isBinary ? t("Open Externally") : t("Open"),
        icon: () => (isBinary ? <ExternalLink size={14} /> : <FileText size={14} />),
        onSelect: () => openFileAndFocus(node),
      });
      if (!isBinary && !mobile) {
        items.push(
          {
            label: t("Open in New Tab"),
            icon: () => <FilePlus size={14} />,
            onSelect: () => void props.store.openFileInNewTab(node.path),
          },
          {
            label: t("Open to the Right"),
            icon: () => <Columns2 size={14} />,
            onSelect: () => void props.store.openFileInSplit(node.path, "horizontal"),
          },
          {
            label: t("Open Below"),
            icon: () => <Rows2 size={14} />,
            onSelect: () => void props.store.openFileInSplit(node.path, "vertical"),
          },
          {
            label: t("Open in New Window"),
            icon: () => <CopyPlus size={14} />,
            onSelect: () => void props.store.openAnotherWindow(props.store.rootDir(), node.path),
          },
        );
      }
    }

    items.push(
      { type: "separator" },
      {
        label: t("Rename"),
        shortcut: shortcut("rename"),
        icon: () => <Pencil size={14} />,
        onSelect: () => startRename(node),
      },
      {
        label: t("Duplicate"),
        shortcut: shortcut("duplicate"),
        icon: () => <Copy size={14} />,
        disabled: !parentDir,
        onSelect: () => {
          if (parentDir) void props.store.copyItems([node.path], parentDir);
        },
      },
    );

    if (!mobile) {
      items.push(
        {
          label: t("Copy Path"),
          onSelect: () => void props.store.copyToClipboard(node.path, t("Copied path")),
        },
        {
          label: t("Copy Relative Path"),
          onSelect: () =>
            void props.store.copyToClipboard(props.store.toRelativePath(node.path), t("Copied relative path")),
        },
        {
          label: t("Reveal in Finder"),
          icon: () => <FolderOpen size={14} />,
          onSelect: () => void props.store.revealItem(node.path),
        },
        {
          label: t("Open Externally"),
          shortcut: shortcut("open-external"),
          icon: () => <ExternalLink size={14} />,
          onSelect: () => void props.store.openExternal(node.path),
        },
      );
    }

    items.push({ type: "separator" });
    if (!node.is_dir && !isBinary) {
      items.push({
        label: node.is_archived ? t("Unarchive") : t("Archive"),
        shortcut: shortcut("archive"),
        icon: () => (node.is_archived ? <ArchiveRestore size={14} /> : <Archive size={14} />),
        onSelect: () => void props.store.setArchived([node.path], !node.is_archived),
      });
    }
    items.push(
      {
        label: item.manuallyHidden ? t("Unhide in Explorer") : t("Hide from Explorer"),
        icon: () => (item.manuallyHidden ? <Eye size={14} /> : <EyeOff size={14} />),
        onSelect: () => void props.store.toggleHiddenPath(node.path),
      },
      { type: "separator" },
      ...buildVisibilityMenuItems(),
      { type: "separator" },
      {
        label: t("Delete"),
        shortcut: shortcut("delete"),
        danger: true,
        icon: () => <Trash2 size={14} />,
        onSelect: () => void confirmDelete([node.path]),
      },
    );

    props.store.openContextMenu(clientX, clientY, items);
  };

  const openBackgroundContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    props.store.focusPane(props.paneId, false);
    const items: ContextMenuItem[] = [
      {
        label: t("New Note"),
        shortcut: shortcut("new-note"),
        icon: () => <FilePlus size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => startCreateIn("note", props.store.explorerDir()),
      },
      {
        label: t("New Folder"),
        shortcut: shortcut("new-folder"),
        icon: () => <FolderPlus size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => startCreateIn("folder", props.store.explorerDir()),
      },
      { type: "separator" },
      {
        label: t("Change Explorer Directory…"),
        icon: () => <FolderOpen size={13} />,
        onSelect: () => props.store.openChangeDirModal(),
      },
      {
        label: t("Go to Parent Directory"),
        icon: () => <ArrowUp size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => void props.store.explorerGoUp(),
      },
      ...(props.store.explorerRootDir()
        ? [
            {
              label: t("Reset to Workspace Root"),
              icon: () => <RotateCcw size={13} />,
              onSelect: () => props.store.resetExplorerDirectory(),
            },
          ]
        : []),
      { type: "separator" },
      {
        label: t("Expand All Folders"),
        onSelect: () => expandAllDirs(),
      },
      {
        label: t("Collapse All Folders"),
        onSelect: () => collapseAllDirs(),
      },
      { type: "separator" },
      ...buildVisibilityMenuItems(),
      { type: "separator" },
      {
        label: t("Open Folder…"),
        shortcut: formatShortcutInline(props.store.keymap.keyOf("nib:open-folder")),
        icon: () => <FolderOpen size={13} />,
        onSelect: () => void props.store.openFolderPicker(),
      },
      {
        label: t("Explorer Settings…"),
        icon: () => <Settings2 size={13} />,
        onSelect: () => props.store.openSettings({ container: "explorer" }),
      },
    ];
    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const currentItem = () => flatItems()[cursorIndex()];
  /** The marked items, or else the one under the cursor */
  const takeTargets = (): string[] => {
    const marked = Array.from(selectedPaths());
    setSelectedPaths(new Set<string>());
    const current = currentItem()?.node.path;
    return marked.length > 0 ? marked : current ? [current] : [];
  };
  const openOrToggle = (item: FlatTreeItem | undefined) => {
    if (!item) return;
    if (item.node.is_dir) toggleDir(item.node.path);
    else openFileAndFocus(item.node);
  };

  useContainerActions("explorer", props.paneId, {
    down: () => moveCursorToIndex(cursorIndex() + 1),
    up: () => moveCursorToIndex(cursorIndex() - 1),
    "half-page-down": () => scrollHalfPage(1),
    "half-page-up": () => scrollHalfPage(-1),
    first: () => moveCursorToIndex(0),
    last: () => moveCursorToIndex(flatItems().length - 1),
    open: () => openOrToggle(currentItem()),
    expand: () => {
      const item = currentItem();
      if (!item) return;
      if (!item.node.is_dir) openFileAndFocus(item.node);
      else if (!expandedDirs().has(item.node.path)) toggleDir(item.node.path, true);
      else if (item.node.children.length > 0) moveCursorToIndex(cursorIndex() + 1);
    },
    collapse: () => {
      const item = currentItem();
      if (!item) return;
      if (item.node.is_dir && expandedDirs().has(item.node.path)) {
        toggleDir(item.node.path, false);
        return;
      }
      const parent = flatItems().findIndex((x) => x.node.path === item.parentPath);
      if (parent >= 0) moveCursorToIndex(parent);
    },
    "open-external": () => {
      const item = currentItem();
      if (item) void props.store.openExternal(item.node.path);
    },
    "new-note": () => startCreateIn("note", getTargetDirForCursor()),
    "new-folder": () => startCreateIn("folder", getTargetDirForCursor()),
    rename: () => {
      const dest = getTargetDirForCursor();
      if (selectedPaths().size > 0 && dest) void props.store.moveItems(takeTargets(), dest);
      else if (currentItem()) startRename(currentItem().node);
    },
    duplicate: () => {
      // A single folder is copied beside itself, never into itself
      const dest =
        selectedPaths().size > 0
          ? getTargetDirForCursor()
          : (currentItem()?.parentPath ?? props.store.explorerDir());
      const sources = takeTargets();
      if (sources.length > 0 && dest) void props.store.copyItems(sources, dest);
    },
    archive: () => {
      const archived = Boolean(currentItem()?.node.is_archived);
      void props.store.setArchived(takeTargets(), !archived);
    },
    delete: () => void confirmDelete(takeTargets()),
    mark: () => {
      const item = currentItem();
      if (!item) return;
      toggleSelectPath(item.node.path);
      moveCursorToIndex(cursorIndex() + 1);
    },
    "parent-dir": () => void props.store.explorerGoUp(),
    "toggle-hidden": () => void props.store.toggleExplorerSetting("show_hidden"),
    "toggle-ignored": () => void props.store.toggleExplorerSetting("show_ignored"),
    "toggle-archived": () => void props.store.toggleExplorerSetting("show_archived"),
    leave: () => {
      if (selectedPaths().size > 0) setSelectedPaths(new Set<string>());
      else props.store.focusMainPanel();
    },
  });

  return (
    <div
      class="nib-explorer-pane"
      onContextMenu={openBackgroundContextMenu}
    >
      <div class="nib-sidebar-search-wrap">
        <Show when={props.store.config().ui.show_sidebar_search}>
          <button
            class="nib-sidebar-search-btn"
            onClick={() => props.store.openSearch("omni")}
          >
            <span class="nib-sidebar-search-left">
              <Search size={13} />
              <span>{t("Search…")}</span>
            </span>
          </button>
        </Show>

        <div class="nib-explorer-filter-group">
          <button
            type="button"
            class={`nib-explorer-filter-btn ${showHidden() ? "is-on" : ""}`}
            title={showHidden() ? t("Hide hidden files (H)") : t("Show hidden files (H)")}
            onClick={() => void props.store.toggleExplorerSetting("show_hidden")}
          >
            <Show when={showHidden()} fallback={<EyeOff size={13} />}>
              <Eye size={13} />
            </Show>
          </button>
          <Show when={isGitVault()}>
            <button
              type="button"
              class={`nib-explorer-filter-btn ${showIgnored() ? "is-on" : ""}`}
              title={showIgnored() ? t("Hide gitignored files (I)") : t("Show gitignored files (I)")}
              onClick={() => void props.store.toggleExplorerSetting("show_ignored")}
            >
              <FolderGit2 size={13} />
            </button>
          </Show>
        </div>
      </div>

      <Show when={props.store.sidebarCreateMode()}>
        <div class="nib-inline-create-row">
          <input
            ref={createInputRef}
            class="nib-inline-input"
            autocorrect="off"
            spellcheck={false}
            enterkeyhint="done"
            placeholder={
              props.store.sidebarCreateMode() === "folder" ? t("Folder name") : t("Note name")
            }
            value={createDraft()}
            onInput={(e) => setCreateDraft(e.currentTarget.value)}
            onBlur={commitCreate}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                commitCreate();
              } else if (e.key === "Escape") {
                e.preventDefault();
                cancelCreate();
              }
            }}
          />
        </div>
      </Show>

      <Show
        when={props.store.explorerDir()}
        fallback={
          <div class="nib-sidebar-empty">
            <button class="nib-primary-btn" onClick={() => void props.store.openFolderPicker()}>
              {t("Open Folder…")}
            </button>
          </div>
        }
      >
        <div
          ref={explorerRef}
          class="nib-tree"
          tabIndex={0}
          onFocus={() => {
            if (props.store.activePaneId() !== props.paneId) {
              props.store.focusPane(props.paneId, false);
            }
          }}
        >
          <For each={flatItems()}>
            {(item, idx) => {
              const isOpenFile = () =>
                !item.node.is_dir && props.store.activeFilePath() === item.node.path;
              const isCursor = () => !isMobileUI() && isFocused() && idx() === cursorIndex();
              const isMarked = () => selectedPaths().has(item.node.path);
              const isExpanded = () => expandedDirs().has(item.node.path);
              const displayName = () =>
                item.node.is_dir
                  ? item.node.name
                  : item.node.name.replace(/\.(md|markdown)$/i, "");

              const lp = createLongPress((x, y) => {
                openItemContextMenu(x, y, item, idx());
              });

              return (
                <div
                  data-tree-idx={idx()}
                  role="button"
                  class={`nib-tree-item ${isOpenFile() ? "is-active" : ""} ${isCursor() ? "is-cursor" : ""} ${isMarked() ? "is-marked" : ""} ${item.dimmed ? "is-dimmed" : ""}`}
                  style={{ "padding-left": `${8 + item.depth * 16}px` }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openItemContextMenu(e.clientX, e.clientY, item, idx());
                  }}
                  onTouchStart={lp.onTouchStart}
                  onTouchMove={lp.onTouchMove}
                  onTouchEnd={lp.onTouchEnd}
                  onTouchCancel={lp.onTouchCancel}
                  onClick={() => {
                    if (lp.wasLongPress()) return;
                    if (renamingPath() === item.node.path) return;
                    moveCursorToIndex(idx());
                    if (!isMobileUI()) {
                      props.store.focusPane(props.paneId);
                    }
                    if (item.node.is_dir) {
                      toggleDir(item.node.path);
                    } else {
                      openFileAndFocus(item.node);
                    }
                  }}
                  title={isMobileUI() ? undefined : item.node.path}
                >
                  <For each={setting<boolean>("show_guides") ? Array.from({ length: item.depth }) : []}>
                    {(_, gIdx) => (
                      <span
                        class="nib-tree-guide"
                        style={{ left: `${14 + gIdx() * 16}px` }}
                      />
                    )}
                  </For>

                  <span class={`nib-tree-chevron ${isExpanded() ? "is-expanded" : ""}`}>
                    <Show when={item.node.is_dir}>
                      <ChevronRight size={13} />
                    </Show>
                  </span>

                  <Show when={setting<boolean>("show_icons")}>
                    <span class={`nib-tree-icon ${item.node.is_dir ? "is-dir" : ""}`}>
                      <Show when={item.node.is_dir} fallback={<FileText size={14} />}>
                        {isExpanded() ? <FolderOpen size={14} /> : <Folder size={14} />}
                      </Show>
                    </span>
                  </Show>

                  <Show
                    when={renamingPath() !== item.node.path}
                    fallback={
                      <input
                        ref={renameInputRef}
                        class="nib-inline-input"
                        autocorrect="off"
                        spellcheck={false}
                        enterkeyhint="done"
                        value={renameDraft()}
                        onClick={(e) => e.stopPropagation()}
                        onInput={(e) => setRenameDraft(e.currentTarget.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (isComposingKey(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitRename();
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRename();
                          }
                        }}
                      />
                    }
                  >
                    <span class="nib-tree-name">{displayName()}</span>

                    <Show when={item.manuallyHidden}>
                      <span class="nib-hidden-indicator" title={t("Hidden from Explorer")}>
                        <EyeOff size={11} />
                      </span>
                    </Show>

                    <Show when={isMarked()}>
                      <span class="nib-mark-badge">
                        <Check size={11} />
                      </span>
                    </Show>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}
