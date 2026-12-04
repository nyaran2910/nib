import {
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
  Trash2,
} from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { confirmDialog, type FileNode } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";
import { createLongPress, isMobileUI } from "../utils/longPress";
import type { ContextMenuItem } from "./ContextMenu";

interface FlatTreeItem {
  node: FileNode;
  depth: number;
  parentPath: string | null;
  dimmed: boolean;
  manuallyHidden: boolean;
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

  const showHidden = () => props.store.config().explorer.show_hidden;
  const showIgnored = () => props.store.config().explorer.show_ignored;
  const isGitVault = () =>
    props.store.vaultInfo().state.initialized && props.store.vaultInfo().state.mode === "github";

  /** Direct children of explorerDir start at depth 0; all folders start collapsed by default */
  const flatItems = createMemo<FlatTreeItem[]>(() => {
    if (!props.store.explorerDir()) return [];
    const out: FlatTreeItem[] = [];
    const expanded = expandedDirs();
    const allowHidden = showHidden();
    const allowIgnored = showIgnored();

    const walk = (nodes: FileNode[], depth: number, parentPath: string | null) => {
      for (const node of nodes) {
        const manuallyHidden = props.store.isPathManuallyHidden(node.path);
        const extHidden = !node.is_dir && props.store.isExtensionHidden(node.name);
        const dotHidden = Boolean(node.is_hidden);
        const gitIgnored = Boolean(node.is_ignored);

        const isHiddenItem = dotHidden || manuallyHidden || extHidden;
        if (gitIgnored && !allowIgnored) continue;
        if (isHiddenItem && !allowHidden) continue;

        const dimmed = isHiddenItem || gitIgnored;
        out.push({ node, depth, parentPath, dimmed, manuallyHidden });
        if (node.is_dir && expanded.has(node.path)) {
          walk(node.children, depth + 1, node.path);
        }
      }
    };
    walk(props.store.explorerTree(), 0, null);
    return out;
  });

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

  const toggleDir = (dirPath: string, forceOpen?: boolean) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      const isOpen = next.has(dirPath);
      if (forceOpen === true) next.add(dirPath);
      else if (forceOpen === false) next.delete(dirPath);
      else if (isOpen) next.delete(dirPath);
      else next.add(dirPath);
      return next;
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
      .catch((err) => props.store.showToast(String(err)));
  };

  const buildVisibilityMenuItems = (): ContextMenuItem[] => {
    const items: ContextMenuItem[] = [
      {
        label: "Show Hidden Files",
        shortcut: "H",
        checked: showHidden(),
        onSelect: () => void props.store.toggleExplorerHidden(),
      },
    ];
    if (isGitVault()) {
      items.push({
        label: "Show Gitignored Files",
        shortcut: "I",
        checked: showIgnored(),
        onSelect: () => void props.store.toggleExplorerIgnored(),
      });
    }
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
          label: "New Note Here",
          shortcut: "a",
          icon: () => <FilePlus size={14} />,
          onSelect: () => startCreateIn("note", node.path),
        },
        {
          label: "New Folder Here",
          shortcut: "A",
          icon: () => <FolderPlus size={14} />,
          onSelect: () => startCreateIn("folder", node.path),
        },
        { type: "separator" },
        {
          label: expanded ? "Collapse Folder" : "Expand Folder",
          icon: () => (expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />),
          onSelect: () => toggleDir(node.path),
        },
        {
          label: "Open as Explorer Root",
          icon: () => <FolderOpen size={14} />,
          onSelect: () => void props.store.setExplorerDirectory(node.path),
        },
      );
    } else {
      items.push({
        label: isBinary ? "Open Externally" : "Open",
        icon: () => (isBinary ? <ExternalLink size={14} /> : <FileText size={14} />),
        onSelect: () => openFileAndFocus(node),
      });
      if (!isBinary && !mobile) {
        items.push(
          {
            label: "Open in New Tab",
            icon: () => <FilePlus size={14} />,
            onSelect: () => void props.store.openFileInNewTab(node.path),
          },
          {
            label: "Open to the Right",
            icon: () => <Columns2 size={14} />,
            onSelect: () => void props.store.openFileInSplit(node.path, "horizontal"),
          },
          {
            label: "Open Below",
            icon: () => <Rows2 size={14} />,
            onSelect: () => void props.store.openFileInSplit(node.path, "vertical"),
          },
          {
            label: "Open in New Window",
            icon: () => <CopyPlus size={14} />,
            onSelect: () => void props.store.openAnotherWindow(props.store.rootDir(), node.path),
          },
        );
      }
    }

    items.push(
      { type: "separator" },
      {
        label: "Rename",
        shortcut: "m",
        icon: () => <Pencil size={14} />,
        onSelect: () => startRename(node),
      },
      {
        label: "Duplicate",
        shortcut: "c",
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
          label: "Copy Path",
          onSelect: () => void props.store.copyToClipboard(node.path, "Copied path"),
        },
        {
          label: "Copy Relative Path",
          onSelect: () =>
            void props.store.copyToClipboard(props.store.toRelativePath(node.path), "Copied relative path"),
        },
        {
          label: "Reveal in Finder",
          icon: () => <FolderOpen size={14} />,
          onSelect: () => void props.store.revealItem(node.path),
        },
        {
          label: "Open Externally",
          shortcut: "o",
          icon: () => <ExternalLink size={14} />,
          onSelect: () => void props.store.openExternal(node.path),
        },
      );
    }

    items.push(
      { type: "separator" },
      {
        label: item.manuallyHidden ? "Unhide in Explorer" : "Hide from Explorer",
        icon: () => (item.manuallyHidden ? <Eye size={14} /> : <EyeOff size={14} />),
        onSelect: () => void props.store.toggleHiddenPath(node.path),
      },
      { type: "separator" },
      ...buildVisibilityMenuItems(),
      { type: "separator" },
      {
        label: "Delete",
        shortcut: "d",
        danger: true,
        icon: () => <Trash2 size={14} />,
        onSelect: () => {
          void (async () => {
            const ok = await confirmDialog(`Delete "${node.name}"?`, "Delete");
            if (ok) await props.store.deleteItem(node.path);
          })();
        },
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
        label: "New Note",
        shortcut: "a",
        icon: () => <FilePlus size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => startCreateIn("note", props.store.explorerDir()),
      },
      {
        label: "New Folder",
        shortcut: "A",
        icon: () => <FolderPlus size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => startCreateIn("folder", props.store.explorerDir()),
      },
      { type: "separator" },
      {
        label: "Change Explorer Directory…",
        icon: () => <FolderOpen size={13} />,
        onSelect: () => props.store.openChangeDirModal(),
      },
      {
        label: "Go to Parent Directory",
        icon: () => <ArrowUp size={13} />,
        disabled: !props.store.explorerDir(),
        onSelect: () => void props.store.explorerGoUp(),
      },
      ...(props.store.explorerRootDir()
        ? [
            {
              label: "Reset to Workspace Root",
              icon: () => <RotateCcw size={13} />,
              onSelect: () => props.store.resetExplorerDirectory(),
            },
          ]
        : []),
      { type: "separator" },
      {
        label: "Expand All Folders",
        onSelect: () => expandAllDirs(),
      },
      {
        label: "Collapse All Folders",
        onSelect: () => collapseAllDirs(),
      },
      { type: "separator" },
      ...buildVisibilityMenuItems(),
      { type: "separator" },
      {
        label: "Open Folder…",
        shortcut: formatShortcutInline(props.store.config().keybindings["nib:open-folder"] ?? "Mod-o"),
        icon: () => <FolderOpen size={13} />,
        onSelect: () => void props.store.openFolderPicker(),
      },
    ];
    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const handleExplorerKeyDown = (e: KeyboardEvent) => {
    if (renamingPath() || props.store.sidebarCreateMode()) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

    const list = flatItems();
    const item = list[cursorIndex()];
    const mode = props.store.config().explorer.keymap_mode;

    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length > 0) moveCursorToIndex(cursorIndex() + 1);
      return;
    }
    if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length > 0) moveCursorToIndex(cursorIndex() - 1);
      return;
    }
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === "d" || e.code === "KeyD") {
        e.preventDefault();
        scrollHalfPage(1);
        return;
      }
      if (e.key === "u" || e.code === "KeyU") {
        e.preventDefault();
        scrollHalfPage(-1);
        return;
      }
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat || !item) return;
      if (item.node.is_dir) {
        toggleDir(item.node.path);
      } else {
        openFileAndFocus(item.node);
      }
      return;
    }
    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      if (selectedPaths().size > 0) setSelectedPaths(new Set<string>());
      else props.store.focusMainPanel();
      return;
    }

    // snacks.nvim-style H (toggle hidden) / I (toggle gitignored) available in all modes when no modifier is held
    if (!e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === "H" || (e.shiftKey && e.code === "KeyH")) {
        e.preventDefault();
        if (!e.repeat) void props.store.toggleExplorerHidden();
        return;
      }
      if (e.key === "I" || (e.shiftKey && e.code === "KeyI")) {
        e.preventDefault();
        if (!e.repeat) void props.store.toggleExplorerIgnored();
        return;
      }
    }

    if (mode === "standard") {
      return;
    }

    if (mode === "emacs") {
      if (e.ctrlKey && (e.key === "f" || e.code === "KeyF")) {
        e.preventDefault();
        if (!item) return;
        if (item.node.is_dir) {
          if (!expandedDirs().has(item.node.path)) toggleDir(item.node.path, true);
          else if (item.node.children.length > 0 && cursorIndex() + 1 < list.length) {
            setCursorIndex(cursorIndex() + 1);
          }
        } else if (!e.repeat) {
          openFileAndFocus(item.node);
        }
      } else if (e.ctrlKey && (e.key === "b" || e.code === "KeyB")) {
        e.preventDefault();
        if (!item) return;
        if (item.node.is_dir && expandedDirs().has(item.node.path)) {
          toggleDir(item.node.path, false);
        } else if (item.parentPath) {
          const parentIdx = list.findIndex((x) => x.node.path === item.parentPath);
          if (parentIdx >= 0) setCursorIndex(parentIdx);
        }
      }
      return;
    }

    if (e.metaKey || e.ctrlKey || e.altKey) return;

    // Normalize physical key fallback for hjkl so Japanese IME / CapsLock never breaks navigation
    const navKey =
      e.key === "j" || e.key === "k" || e.key === "h" || e.key === "l"
        ? e.key
        : !e.shiftKey && e.code === "KeyJ"
          ? "j"
          : !e.shiftKey && e.code === "KeyK"
            ? "k"
            : !e.shiftKey && e.code === "KeyH"
              ? "h"
              : !e.shiftKey && e.code === "KeyL"
                ? "l"
                : e.key;

    switch (navKey) {
      case "j":
        e.preventDefault();
        if (list.length > 0) moveCursorToIndex(cursorIndex() + 1);
        break;
      case "k":
        e.preventDefault();
        if (list.length > 0) moveCursorToIndex(cursorIndex() - 1);
        break;
      case "l":
        e.preventDefault();
        if (!item) return;
        if (item.node.is_dir) {
          if (!expandedDirs().has(item.node.path)) toggleDir(item.node.path, true);
          else if (item.node.children.length > 0 && cursorIndex() + 1 < list.length) {
            moveCursorToIndex(cursorIndex() + 1);
          }
        } else if (!e.repeat) {
          openFileAndFocus(item.node);
        }
        break;
      case "h":
        e.preventDefault();
        if (!item) return;
        if (item.node.is_dir && expandedDirs().has(item.node.path)) {
          toggleDir(item.node.path, false);
        } else if (item.parentPath) {
          const parentIdx = list.findIndex((x) => x.node.path === item.parentPath);
          if (parentIdx >= 0) moveCursorToIndex(parentIdx);
        }
        break;
      case "o":
        e.preventDefault();
        if (item) void props.store.openExternal(item.node.path);
        break;
      case "Tab":
        e.preventDefault();
        if (item) {
          toggleSelectPath(item.node.path);
          if (cursorIndex() < list.length - 1) moveCursorToIndex(cursorIndex() + 1);
        }
        break;
      case "a":
        e.preventDefault();
        setCreateTargetOverride(getTargetDirForCursor());
        props.store.setSidebarCreateMode("note");
        break;
      case "A":
        e.preventDefault();
        setCreateTargetOverride(getTargetDirForCursor());
        props.store.setSidebarCreateMode("folder");
        break;
      case "m": {
        e.preventDefault();
        const marked = Array.from(selectedPaths());
        if (marked.length > 0) {
          const dest = getTargetDirForCursor();
          if (dest) {
            void props.store.moveItems(marked, dest);
            setSelectedPaths(new Set<string>());
          }
        } else if (item) {
          startRename(item.node);
        }
        break;
      }
      case "c": {
        e.preventDefault();
        const marked = Array.from(selectedPaths());
        const sources = marked.length > 0 ? marked : item ? [item.node.path] : [];
        // When duplicating a single folder, copy beside it in its parent dir (never into itself!)
        const dest =
          marked.length > 0
            ? getTargetDirForCursor()
            : (item?.parentPath ?? props.store.rootDir());
        if (sources.length > 0 && dest) {
          void props.store.copyItems(sources, dest);
          setSelectedPaths(new Set<string>());
        }
        break;
      }
      case "d": {
        e.preventDefault();
        const marked = Array.from(selectedPaths());
        const targets = marked.length > 0 ? marked : item ? [item.node.path] : [];
        if (targets.length === 0) return;
        void (async () => {
          const ok = await confirmDialog(`Delete ${targets.length} item(s)?`, "Delete");
          if (!ok) return;
          for (const p of targets) await props.store.deleteItem(p);
          setSelectedPaths(new Set<string>());
        })();
        break;
      }
    }
  };

  return (
    <div
      class="nib-explorer-pane"
      onKeyDown={handleExplorerKeyDown}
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
              <span>Search…</span>
            </span>
          </button>
        </Show>

        <div class="nib-explorer-filter-group">
          <button
            type="button"
            class={`nib-explorer-filter-btn ${showHidden() ? "is-on" : ""}`}
            title={showHidden() ? "Hide hidden files (H)" : "Show hidden files (H)"}
            onClick={() => void props.store.toggleExplorerHidden()}
          >
            <Show when={showHidden()} fallback={<EyeOff size={13} />}>
              <Eye size={13} />
            </Show>
          </button>
          <Show when={isGitVault()}>
            <button
              type="button"
              class={`nib-explorer-filter-btn ${showIgnored() ? "is-on" : ""}`}
              title={showIgnored() ? "Hide gitignored files (I)" : "Show gitignored files (I)"}
              onClick={() => void props.store.toggleExplorerIgnored()}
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
              props.store.sidebarCreateMode() === "folder" ? "Folder name" : "Note name"
            }
            value={createDraft()}
            onInput={(e) => setCreateDraft(e.currentTarget.value)}
            onBlur={commitCreate}
            onKeyDown={(e) => {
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
              Open Folder…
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
                  <For each={Array.from({ length: item.depth })}>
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

                  <span class={`nib-tree-icon ${item.node.is_dir ? "is-dir" : ""}`}>
                    <Show when={item.node.is_dir} fallback={<FileText size={14} />}>
                      {isExpanded() ? <FolderOpen size={14} /> : <Folder size={14} />}
                    </Show>
                  </span>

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
                      <span class="nib-hidden-indicator" title="Hidden from Explorer">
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
