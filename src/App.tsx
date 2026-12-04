import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  Eye,
  FilePlus,
  FileText,
  Files,
  Menu,
  MoreHorizontal,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-solid";
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { AddContainerModal } from "./components/AddContainerModal";
import { ChangeDirModal } from "./components/ChangeDirModal";
import { CommandPalette } from "./components/CommandPalette";
import { ContextMenu, type ContextMenuItem } from "./components/ContextMenu";
import { DockPanel } from "./components/DockPanel";
import { SearchModal } from "./components/SearchModal";
import { SessionModal } from "./components/SessionModal";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { StatusBar } from "./components/StatusBar";
import { VaultSetupModal } from "./components/VaultSetupModal";
import { pluginRegistry } from "./plugins/registry";
import {
  confirmDialog,
  getConfig,
  listenEvent,
  unwatchDirectory,
  type AppConfig,
  type SessionStoreData,
  type VaultInfo,
} from "./state/ipc";
import { createWindowStore, type PanelId } from "./state/store";
import { createBottomSheetDrag } from "./utils/bottomSheetDrag";
import { matchesKeybinding } from "./utils/keybinds";
import { dismissKeyboard } from "./utils/keyboard";
import { areAnimationsEnabled } from "./utils/longPress";
import { createPresence } from "./utils/presence";

function formatTabPreview(raw: string | undefined): string {
  if (!raw) return "Empty note";
  const withoutFm = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const clean = withoutFm
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`~>\[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean ? clean.slice(0, 140) : "Empty note";
}

export function App() {
  const store = createWindowStore();

  // Keep in-process tmux session server warm whenever layout, containers, or root change
  createEffect(() => {
    store.panes();
    store.containers();
    store.activePaneId();
    store.activeEditorId();
    store.leftVisible();
    store.rightVisible();
    store.bottomVisible();
    store.leftPanelWidth();
    store.rightPanelWidth();
    store.bottomPanelHeight();
    store.rootDir();
    store.scheduleLiveSessionSync();
  });

  // Optional tmux-continuum style periodic snapshot auto-save (0 = manual + close/quit only)
  createEffect(() => {
    const minutes = store.config().session?.auto_save_interval_min ?? 0;
    if (minutes <= 0) return;
    const ms = Math.max(1, minutes) * 60_000;
    const timer = window.setInterval(() => {
      void store.saveCurrentSessionSnapshot();
    }, ms);
    onCleanup(() => window.clearInterval(timer));
  });

  // Periodic GitHub vault auto-sync while app is open (default: every 5 minutes)
  createEffect(() => {
    const v = store.vaultInfo().state;
    if (!v.initialized || v.mode !== "github") return;
    const minutes = v.sync_interval_min ?? 5;
    if (minutes <= 0) return;
    const ms = Math.max(1, minutes) * 60_000;
    const timer = window.setInterval(() => {
      void store.syncNow(true);
    }, ms);
    onCleanup(() => window.clearInterval(timer));
  });

  onMount(async () => {
    const disposeCommands = store.registerBuiltinCommands();
    const disposeHost = store.attachPluginHost();
    await store.bootstrap();

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Built-in Ctrl+Tab / Ctrl+Shift+Tab container cycling inside active Pane
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        if (
          store.settingsOpen() ||
          store.searchModalOpen() ||
          store.commandPaletteOpen() ||
          store.sessionModalOpen() ||
          store.vaultSetupOpen() ||
          store.shortcutsOpen() ||
          Boolean(store.addContainerPaneId()) ||
          store.changeDirModalOpen()
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) store.prevTab();
        else store.nextTab();
        return;
      }

      if (!e.metaKey && !e.ctrlKey) return;
      if (
        store.settingsOpen() ||
        store.vaultSetupOpen() ||
        store.shortcutsOpen() ||
        Boolean(store.addContainerPaneId()) ||
        store.changeDirModalOpen()
      ) {
        return;
      }

      const NO_REPEAT_COMMANDS = new Set([
        "nib:new-tab",
        "nib:new-note",
        "nib:new-window",
        "nib:split-pane",
        "nib:split-pane-vertical",
        "nib:close-pane",
        "nib:close-window-session",
        "nib:open-folder",
      ]);

      const bindings = store.config().keybindings;
      for (const [cmdId, shortcut] of Object.entries(bindings)) {
        if (shortcut && matchesKeybinding(e, shortcut)) {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat && NO_REPEAT_COMMANDS.has(cmdId)) return;
          void pluginRegistry.runCommand(cmdId, {
            getEditorView: () => null,
            getActiveFilePath: () => store.activeFilePath(),
          });
          return;
        }
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown, true);

    let lastResumeSyncAt = 0;
    const handleVisibilityResume = () => {
      if (document.visibilityState !== "visible") return;
      const v = store.vaultInfo().state;
      if (!v.initialized || v.mode !== "github" || !v.sync_on_startup) return;
      if (Date.now() - lastResumeSyncAt < 60_000) return;
      lastResumeSyncAt = Date.now();
      void store.syncNow(true);
    };
    document.addEventListener("visibilitychange", handleVisibilityResume);

    let fsRefreshTimer: number | undefined;

    const unlisteners = await Promise.all([
      listenEvent<AppConfig>("config:updated", async () => {
        const effective = await getConfig(store.rootDir());
        if (JSON.stringify(effective) !== JSON.stringify(store.config())) {
          store.setConfig(effective);
          store.applyThemeTokens(effective);
          pluginRegistry.emit("config:change", { config: effective });
        }
      }),
      listenEvent<SessionStoreData>("sessions:updated", (data) => {
        store.setSessionStore(data);
      }),
      listenEvent<VaultInfo>("vault:updated", (info) => {
        store.setVaultInfo(info);
      }),
      listenEvent<{ root: string }>("fs:changed", (payload) => {
        if (payload.root === store.rootDir()) {
          if (fsRefreshTimer !== undefined) window.clearTimeout(fsRefreshTimer);
          fsRefreshTimer = window.setTimeout(() => {
            void store.refreshTree();
          }, 250);
        }
      }),
      listenEvent("menu:new-note", () => void store.createNewNote()),
      listenEvent("menu:open-folder", () => void store.openFolderPicker()),
      listenEvent("menu:save", () => void store.saveActiveFile()),
      listenEvent("menu:settings", () => store.openSettings()),
      listenEvent("menu:command-palette", () => store.openCommandPalette()),
      listenEvent("menu:search-omni", () => store.openSearch("omni")),
      listenEvent("menu:search-files", () => store.openSearch("files")),
      listenEvent("menu:search-content", () => store.openSearch("content")),
      listenEvent("menu:search-tags", () => store.openSearch("tags")),
      listenEvent("menu:toggle-sidebar", () => void store.togglePanel("left")),
      listenEvent("menu:toggle-vim", () => void store.toggleVimMode()),
      listenEvent("menu:toggle-render", () => void store.cycleRenderMode()),
    ]);

    onCleanup(() => {
      window.removeEventListener("keydown", handleGlobalKeyDown, true);
      document.removeEventListener("visibilitychange", handleVisibilityResume);
      if (fsRefreshTimer !== undefined) window.clearTimeout(fsRefreshTimer);
      const dir = store.rootDir();
      if (dir) void unwatchDirectory(dir);
      disposeHost();
      disposeCommands();
      for (const unlisten of unlisteners) {
        unlisten();
      }
    });
  });

  const renderDragKindIcon = (kind: string) => {
    if (kind === "editor") return <FileText size={13} />;
    if (kind === "explorer") return <Files size={13} />;
    if (kind === "properties") return <SlidersHorizontal size={13} />;
    return <Puzzle size={13} />;
  };

  const makeDropEdge = (panel: PanelId) => (
    <div
      data-drop-panel={panel}
      class={`nib-drop-edge nib-drop-edge-${panel} ${store.dragState()?.hoverPanel === panel ? "is-hover" : ""}`}
    >
      <div class="nib-drop-edge-pill">
        {panel === "left" ? (
          <PanelLeft size={16} />
        ) : panel === "right" ? (
          <PanelRight size={16} />
        ) : (
          <PanelBottom size={16} />
        )}
      </div>
    </div>
  );

  const openMobileMoreMenu = () => {
    dismissKeyboard();
    const active = store.activeEditorContainer();
    const renderMode = store.config().editor.render_mode;
    const items: ContextMenuItem[] = [
      {
        label: "New Note",
        icon: () => <FilePlus size={15} />,
        onSelect: () => void store.createNewNote(),
      },
      {
        label: `Render Mode: ${renderMode}`,
        icon: () => <BookOpen size={15} />,
        onSelect: () => void store.cycleRenderMode(),
      },
      {
        label: "Properties",
        icon: () => <SlidersHorizontal size={15} />,
        onSelect: () => {
          store.focusKind("properties");
          store.setLeftVisible(true);
        },
      },
    ];
    if (store.vaultInfo().state.mode === "github" && store.vaultInfo().state.initialized) {
      items.push({
        label: "Sync Now",
        icon: () => <RefreshCw size={15} />,
        onSelect: () => void store.syncNow(false),
      });
    }
    if (active?.path) {
      const p = active.path;
      items.push(
        { type: "separator" },
        {
          label: "Copy Note Path",
          onSelect: () => void store.copyToClipboard(store.toRelativePath(p), "Copied path"),
        },
        {
          label: "Delete Note",
          danger: true,
          icon: () => <Trash2 size={15} />,
          onSelect: () => {
            void (async () => {
              const ok = await confirmDialog(`Delete "${active.title}"?`, "Delete");
              if (ok) await store.deleteItem(p);
            })();
          },
        },
      );
    }
    items.push(
      { type: "separator" },
      {
        label: "Settings",
        icon: () => <Settings size={15} />,
        onSelect: () => store.openSettings(),
      },
    );
    store.openContextMenu(window.innerWidth - 20, 64, items);
  };

  // Obsidian iOS-style interactive finger-tracking swipe drawer (swipe right from anywhere, swipe left to close)
  let drawerWrapRef: HTMLDivElement | undefined;
  let drawerBackdropRef: HTMLDivElement | undefined;
  let centerColRef: HTMLDivElement | undefined;
  let tabsSheetRef: HTMLDivElement | undefined;
  let tabsBackdropRef: HTMLDivElement | undefined;
  let tabsGridRef: HTMLDivElement | undefined;
  const [tabsSheetExpanded, setTabsSheetExpanded] = createSignal(false);
  const tabsPresence = createPresence(() => store.mobileTabsOpen());

  const tabsSheetDrag = createBottomSheetDrag(() => tabsSheetRef, {
    onDismiss: () => {
      setTabsSheetExpanded(false);
      store.setMobileTabsOpen(false);
    },
    expandable: true,
    onExpandChange: (exp) => setTabsSheetExpanded(exp),
    getScrollEl: () => tabsGridRef,
    getBackdropEl: () => tabsBackdropRef,
    isDisabled: () => !store.isMobile(),
  });

  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeLastX = 0;
  let swipeLastTime = 0;
  let swipeVelX = 0;
  let swipeActive = false;
  let swipeLocked = false;
  let swipeInitialOpen = false;
  let swipeProgress = 0;
  /** Where the drawer was on screen when the finger landed, also mid-animation */
  let swipeBase = 0;

  const getDrawerWidth = () =>
    drawerWrapRef?.offsetWidth || Math.min(window.innerWidth * 0.84, 330);

  const hasAnyModalOpen = () =>
    store.mobileTabsOpen() ||
    store.settingsOpen() ||
    store.searchModalOpen() ||
    store.commandPaletteOpen() ||
    store.vaultSetupOpen() ||
    store.changeDirModalOpen() ||
    store.sessionModalOpen() ||
    store.shortcutsOpen() ||
    Boolean(store.addContainerPaneId()) ||
    Boolean(store.contextMenu());

  const currentDrawerProgress = () => {
    if (!drawerWrapRef) return store.leftVisible() ? 1 : 0;
    const x = new DOMMatrixReadOnly(getComputedStyle(drawerWrapRef).transform).m41;
    return Math.max(0, Math.min(1, 1 + x / getDrawerWidth()));
  };

  const applyDrawerProgress = (progress: number, animate: boolean) => {
    const p = Math.max(0, Math.min(1, progress));
    const shouldAnimate = animate && areAnimationsEnabled();
    const ease = "360ms cubic-bezier(0.32, 0.72, 0, 1)";
    if (drawerWrapRef) {
      drawerWrapRef.style.transition = shouldAnimate ? `transform ${ease}` : "none";
      drawerWrapRef.style.transform = `translate3d(${(p - 1) * 100}%, 0, 0)`;
    }
    if (drawerBackdropRef) {
      drawerBackdropRef.style.transition = shouldAnimate ? `opacity ${ease}` : "none";
      drawerBackdropRef.style.opacity = String(p);
    }
    if (centerColRef) {
      centerColRef.style.transition = shouldAnimate ? `transform ${ease}` : "none";
      centerColRef.style.transform = p > 0 ? `translate3d(${Math.round(p * 54)}px, 0, 0)` : "";
    }
  };

  // Sync drawer transform smoothly whenever leftVisible toggles via button or tap
  createEffect(() => {
    const mobile = store.isMobile();
    const open = store.leftVisible();
    if (!mobile) {
      if (drawerWrapRef) {
        drawerWrapRef.style.transition = "";
        drawerWrapRef.style.transform = "";
      }
      if (drawerBackdropRef) {
        drawerBackdropRef.style.transition = "";
        drawerBackdropRef.style.opacity = "";
      }
      if (centerColRef) {
        centerColRef.style.transition = "";
        centerColRef.style.transform = "";
      }
      return;
    }
    // A focused create/rename field would otherwise keep the keyboard up over the note
    if (!open && drawerWrapRef?.contains(document.activeElement)) dismissKeyboard();
    if (!swipeActive) {
      applyDrawerProgress(open ? 1 : 0, true);
    }
  });

  const handleShellTouchStart = (e: TouchEvent) => {
    if (!store.isMobile() || hasAnyModalOpen() || e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    // Do not hijack gestures on interactive inputs or sliders
    if (target?.closest("input, textarea, select")) return;
    const t = e.touches[0];
    swipeStartX = t.clientX;
    swipeStartY = t.clientY;
    swipeLastX = t.clientX;
    swipeLastTime = performance.now();
    swipeVelX = 0;
    swipeActive = false;
    swipeLocked = false;
    swipeInitialOpen = store.leftVisible();
    swipeBase = currentDrawerProgress();
    swipeProgress = swipeBase;
  };

  const handleShellTouchMove = (e: TouchEvent) => {
    if (!store.isMobile() || hasAnyModalOpen() || swipeLocked || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - swipeStartX;
    const dy = t.clientY - swipeStartY;

    if (!swipeActive) {
      // Wait for clear directional intent
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      if (Math.abs(dy) >= Math.abs(dx) * 0.85) {
        swipeLocked = true;
        return;
      }
      // Closed -> only swipe RIGHT opens; Open -> only swipe LEFT closes
      if (!swipeInitialOpen && dx <= 0) {
        swipeLocked = true;
        return;
      }
      if (swipeInitialOpen && dx >= 0) {
        swipeLocked = true;
        return;
      }
      // Don't hijack horizontal scrolling inside code blocks / tables when closed
      if (!swipeInitialOpen) {
        let el = e.target as HTMLElement | null;
        while (el && el !== document.body) {
          if (el.scrollWidth > el.clientWidth + 4) {
            const ov = getComputedStyle(el).overflowX;
            if ((ov === "auto" || ov === "scroll") && el.scrollLeft > 0) {
              swipeLocked = true;
              return;
            }
          }
          el = el.parentElement;
        }
      }
      swipeActive = true;
      // Dismiss iOS keyboard smoothly when pulling out the sidebar
      dismissKeyboard();
      if (drawerWrapRef) drawerWrapRef.classList.add("is-swiping");
      if (drawerBackdropRef) drawerBackdropRef.classList.add("is-swiping");
    }

    if (e.cancelable) e.preventDefault();

    const now = performance.now();
    const dt = Math.max(1, now - swipeLastTime);
    swipeVelX = (t.clientX - swipeLastX) / dt;
    swipeLastX = t.clientX;
    swipeLastTime = now;

    const w = getDrawerWidth();
    swipeProgress = Math.max(0, Math.min(1, swipeBase + dx / w));
    applyDrawerProgress(swipeProgress, false);
  };

  const finishSwipe = (cancelled = false) => {
    if (!swipeActive) {
      swipeLocked = false;
      return;
    }
    swipeActive = false;
    swipeLocked = false;
    if (drawerWrapRef) drawerWrapRef.classList.remove("is-swiping");
    if (drawerBackdropRef) drawerBackdropRef.classList.remove("is-swiping");

    let shouldOpen = swipeInitialOpen;
    if (cancelled) shouldOpen = swipeInitialOpen;
    else if (swipeVelX > 0.32) shouldOpen = true;
    else if (swipeVelX < -0.32) shouldOpen = false;
    else shouldOpen = swipeProgress >= 0.36;

    store.setLeftVisible(shouldOpen);
    applyDrawerProgress(shouldOpen ? 1 : 0, true);
  };

  return (
    <div
      class="nib-shell"
      onTouchStart={handleShellTouchStart}
      onTouchMove={handleShellTouchMove}
      onTouchEnd={() => finishSwipe()}
      onTouchCancel={() => finishSwipe(true)}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
        e.preventDefault();
      }}
    >
      {/* Obsidian iOS Liquid Glass Floating Top Pills */}
      <header class="nib-ios-navbar">
        <button
          class="nib-ios-glass-circle"
          aria-label="Sidebar"
          onClick={() => {
            dismissKeyboard();
            void store.togglePanelVisibility("left");
          }}
        >
          <PanelLeft size={19} />
        </button>

        <div class="nib-ios-glass-capsule">
          <button
            class="nib-ios-nav-btn nib-ios-kbd-done-btn"
            aria-label="Done"
            onClick={dismissKeyboard}
          >
            <Check size={18} />
          </button>
          <Show when={store.vaultInfo().state.mode === "github" && store.vaultInfo().state.initialized}>
            <button
              class="nib-ios-nav-btn"
              aria-label="Sync"
              onClick={() => void store.syncNow(false)}
            >
              <RefreshCw
                size={17}
                class={store.syncStatus() === "syncing" ? "nib-spin" : ""}
              />
            </button>
          </Show>
          <button
            class="nib-ios-nav-btn"
            aria-label={`Render Mode: ${store.config().editor.render_mode}`}
            onClick={() => void store.cycleRenderMode()}
          >
            <Show
              when={store.config().editor.render_mode === "rich"}
              fallback={
                <Show
                  when={store.config().editor.render_mode === "minimal"}
                  fallback={<Code2 size={18} />}
                >
                  <Eye size={18} />
                </Show>
              }
            >
              <BookOpen size={18} />
            </Show>
          </button>
          <button
            class="nib-ios-nav-btn"
            aria-label="More Actions"
            onClick={openMobileMoreMenu}
          >
            <MoreHorizontal size={19} />
          </button>
        </div>
      </header>

      <div class="nib-dock-layout">
        {/* Left Side Panel (always mounted on both desktop & mobile for smooth slide animations) */}
        <Show
          when={store.isMobile()}
          fallback={<DockPanel store={store} panel="left" />}
        >
          <div
            ref={drawerBackdropRef}
            class={`nib-mobile-drawer-backdrop ${store.leftVisible() ? "is-open" : ""}`}
            onClick={() => store.setLeftVisible(false)}
          />
          <div
            ref={drawerWrapRef}
            class={`nib-mobile-drawer-wrap ${store.leftVisible() ? "is-open" : ""}`}
          >
            <DockPanel store={store} panel="left" />
          </div>
        </Show>

        {/* Main Panel + Bottom Panel Column */}
        <div class="nib-center-col" ref={centerColRef}>
          <div class="nib-center-main">
            <DockPanel store={store} panel="center" />
          </div>

          <Show when={!store.isMobile()}>
            <DockPanel store={store} panel="bottom" />
          </Show>
        </div>

        {/* Right Side Panel */}
        <Show when={!store.isMobile()}>
          <DockPanel store={store} panel="right" />
        </Show>

        {/* Sleek frosted drag-to-dock zones when dragging any Container tab */}
        <Show when={store.dragState()}>
          <Show when={!store.isPanelVisible("left")}>{makeDropEdge("left")}</Show>
          <Show when={!store.isPanelVisible("right")}>{makeDropEdge("right")}</Show>
          <Show when={!store.isPanelVisible("bottom")}>{makeDropEdge("bottom")}</Show>
        </Show>
      </div>

      {/* Full-width flexible StatusBar at bottom of shell (desktop only) */}
      <Show when={!store.isMobile()}>
        <StatusBar store={store} />
      </Show>

      {/* Sleek frosted floating drag chip */}
      <Show when={store.dragState()}>
        {(drag) => {
          const clampX = () =>
            drag().outsideWindow
              ? Math.max(10, Math.min(window.innerWidth - 170, drag().x))
              : drag().x + 14;
          const clampY = () =>
            drag().outsideWindow
              ? Math.max(10, Math.min(window.innerHeight - 44, drag().y))
              : drag().y + 14;
          return (
            <div
              class={`nib-drag-ghost ${drag().outsideWindow ? "is-detach" : ""}`}
              style={{
                left: `${clampX()}px`,
                top: `${clampY()}px`,
              }}
            >
              <Show
                when={drag().outsideWindow}
                fallback={
                  <>
                    {renderDragKindIcon(drag().kind)}
                    <span>{drag().title}</span>
                  </>
                }
              >
                <ExternalLink size={13} />
                <span>{drag().title} · New Window</span>
              </Show>
            </div>
          );
        }}
      </Show>

      {/* Obsidian iOS Liquid Glass Floating Bottom Pill Bar */}
      <nav class="nib-ios-tabbar" aria-label="Mobile Navigation">
        <button
          class={`nib-ios-tab-btn ${store.editorContainers().length <= 1 ? "is-muted" : ""}`}
          aria-label="Previous Tab"
          onClick={() => store.prevTab()}
        >
          <ChevronLeft size={20} />
        </button>
        <button
          class={`nib-ios-tab-btn ${store.editorContainers().length <= 1 ? "is-muted" : ""}`}
          aria-label="Next Tab"
          onClick={() => store.nextTab()}
        >
          <ChevronRight size={20} />
        </button>
        <button
          class="nib-ios-tab-btn"
          aria-label="Search"
          onClick={() => store.openSearch("omni")}
        >
          <Search size={20} />
        </button>
        <button
          class="nib-ios-tab-btn"
          aria-label="New Tab"
          onClick={() => store.openEmptyTab()}
        >
          <Plus size={22} />
        </button>
        <button
          class="nib-ios-tab-btn"
          aria-label="Tabs"
          onClick={() => store.setMobileTabsOpen(true)}
        >
          <span class="nib-ios-tab-count">{store.editorContainers().length}</span>
        </button>
        <button
          class="nib-ios-tab-btn"
          aria-label="Menu"
          onClick={() => store.openCommandPalette()}
        >
          <Menu size={20} />
        </button>
      </nav>

      {/* iOS SwiftUI-style Tab Overview Sheet (draggable handle: pull up to expand, pull down to dismiss) */}
      <Show when={tabsPresence.mounted()}>
        <div
          ref={tabsBackdropRef}
          class={`nib-modal-backdrop nib-ios-sheet-backdrop ${tabsPresence.closingClass()}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setTabsSheetExpanded(false);
              store.setMobileTabsOpen(false);
            }
          }}
        >
          <div
            ref={tabsSheetRef}
            class={`nib-ios-sheet ${tabsSheetExpanded() ? "is-expanded" : ""}`}
            role="dialog"
            aria-label="Tabs"
            onTouchStart={tabsSheetDrag.onTouchStart}
            onTouchMove={tabsSheetDrag.onTouchMove}
            onTouchEnd={tabsSheetDrag.onTouchEnd}
            onTouchCancel={tabsSheetDrag.onTouchCancel}
          >
            <div class="nib-ios-sheet-handle-zone">
              <div class="nib-ios-sheet-handle" />
            </div>
            <div class="nib-ios-sheet-header">
              <span>Tabs</span>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  class="nib-icon-btn"
                  onClick={() => {
                    store.openEmptyTab();
                    setTabsSheetExpanded(false);
                    store.setMobileTabsOpen(false);
                  }}
                >
                  <Plus size={18} />
                </button>
                <button
                  class="nib-icon-btn"
                  aria-label="Settings"
                  onClick={() => {
                    setTabsSheetExpanded(false);
                    store.setMobileTabsOpen(false);
                    store.openSettings();
                  }}
                >
                  <Settings size={17} />
                </button>
                <button
                  class="nib-icon-btn"
                  aria-label="Close"
                  onClick={() => {
                    setTabsSheetExpanded(false);
                    store.setMobileTabsOpen(false);
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            <div class="nib-ios-sheet-grid" ref={tabsGridRef}>
              <For each={store.editorContainers()}>
                {(tab) => (
                  <div
                    role="button"
                    tabIndex={0}
                    class={`nib-ios-tab-card ${tab.id === store.activeEditorId() ? "is-active" : ""}`}
                    onClick={() => {
                      void store.selectContainer(tab.id, false);
                      store.setMobileTabsOpen(false);
                    }}
                  >
                    <div class="nib-ios-tab-card-top">
                      <span class="nib-ios-tab-card-title">{tab.title}</span>
                      <button
                        class="nib-ios-card-close"
                        aria-label="Close tab"
                        onClick={(e) => {
                          e.stopPropagation();
                          void store.closeTab(tab.id);
                        }}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <div class="nib-ios-tab-card-preview">
                      {formatTabPreview(tab.content)}
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      </Show>

      <Show when={store.toast()}>
        <div class="nib-toast" role="status">
          {store.toast()}
        </div>
      </Show>

      <SearchModal store={store} />
      <CommandPalette store={store} />
      <AddContainerModal store={store} />
      <ChangeDirModal store={store} />
      <SessionModal store={store} />
      <SettingsModal store={store} />
      <ShortcutsModal store={store} />
      <VaultSetupModal store={store} />
      <ContextMenu store={store} />
    </div>
  );
}
