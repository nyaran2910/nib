import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  Command,
  CopyPlus,
  ExternalLink,
  FolderInput,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Pencil,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from "lucide-solid";
import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { ChangeDirModal } from "./components/ChangeDirModal";
import { CommandPalette } from "./components/CommandPalette";
import { ContextMenu, type ContextMenuItem } from "./components/ContextMenu";
import { DockPanel } from "./components/DockPanel";
import { QuickPick } from "./components/QuickPick";
import { SearchModal } from "./components/SearchModal";
import { SessionModal } from "./components/SessionModal";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { StatusBar } from "./components/StatusBar";
import { VaultSetupModal } from "./components/VaultSetupModal";
import { ContainerIcon } from "./containers/ContainerIcon";
import { registerBuiltinContainers } from "./containers/builtin";
import { language, t } from "./i18n";
import { RENDER_MODE_LABELS } from "./editor/renderModes";
import { KeyHints } from "./keymap/KeyHints";
import { createKeyDispatcher } from "./keymap/dispatcher";
import { currentKeyFocus } from "./keymap/focus";
import { BottomBar } from "./mobile/BottomBar";
import { Drawer } from "./mobile/Drawer";
import { TabOverview } from "./mobile/TabOverview";
import { pluginRegistry } from "./plugins/registry";
import {
  getConfig,
  listenEvent,
  setMenuLanguage,
  unwatchDirectory,
  type AppConfig,
  type SessionStoreData,
  type VaultInfo,
} from "./state/ipc";
import { ARCHIVE_TAG } from "./state/noteCommands";
import { createWindowStore, type PanelId } from "./state/store";
import { hasTag } from "./utils/frontmatter";
import { dismissKeyboard } from "./utils/keyboard";
import { areAnimationsEnabled } from "./utils/longPress";

export function App() {
  onCleanup(registerBuiltinContainers());
  const store = createWindowStore();
  const [booted, setBooted] = createSignal(false);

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

  createEffect(() => void setMenuLanguage(language()).catch(() => {}));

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
    await store.bootstrap().finally(() => setBooted(true));

    const keys = createKeyDispatcher({
      rules: store.keymap.rules,
      focus: () => currentKeyFocus(store),
      run: (command) =>
        void pluginRegistry.runCommand(command.id, {
          getEditorView: store.activeEditorView,
          getActiveFilePath: store.activeFilePath,
        }),
      onPending: store.keymap.setPending,
    });
    window.addEventListener("keydown", keys.handle, true);
    window.addEventListener("pointerdown", keys.cancel, true);
    window.addEventListener("blur", keys.cancel);

    let lastResumeSyncAt = 0;
    const handleVisibilityResume = () => {
      if (document.visibilityState !== "visible") return;
      void store.refreshTree();
      void store.reconcileOpenNotes();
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
            void store.reconcileOpenNotes();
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
      window.removeEventListener("keydown", keys.handle, true);
      window.removeEventListener("pointerdown", keys.cancel, true);
      window.removeEventListener("blur", keys.cancel);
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

  const openNoteMenu = (anchor: DOMRect) => {
    const note = store.activeEditorContainer();
    const items: ContextMenuItem[] = [
      {
        label: t("Properties"),
        icon: () => <SlidersHorizontal size={18} />,
        disabled: !note || note.isBlank,
        onSelect: () => {
          store.focusKind("properties");
          store.setLeftVisible(true);
        },
      },
      {
        label: t("Display: {mode}", { mode: t(RENDER_MODE_LABELS[store.config().editor.render_mode] ?? "Rich") }),
        icon: () => <BookOpen size={18} />,
        onSelect: () => void store.cycleRenderMode(),
      },
      {
        label: t("Commands…"),
        icon: () => <Command size={18} />,
        onSelect: () => store.openCommandPalette(),
      },
    ];
    if (note?.path && !note.missing) {
      const path = note.path;
      const archived = hasTag(note.content ?? "", ARCHIVE_TAG);
      items.push(
        { type: "separator" },
        {
          label: t("Rename"),
          icon: () => <Pencil size={18} />,
          onSelect: () => store.editActiveTitle(),
        },
        {
          label: t("Move to Folder…"),
          icon: () => <FolderInput size={18} />,
          onSelect: () => store.noteCommands.moveNote(),
        },
        {
          label: t("Duplicate"),
          icon: () => <CopyPlus size={18} />,
          onSelect: () => store.noteCommands.duplicateNote(),
        },
        {
          label: archived ? t("Unarchive") : t("Archive"),
          icon: () => (archived ? <ArchiveRestore size={18} /> : <Archive size={18} />),
          onSelect: () => void store.setArchived([path], !archived),
        },
        {
          label: t("Delete"),
          danger: true,
          icon: () => <Trash2 size={18} />,
          onSelect: () => store.noteCommands.deleteNote(),
        },
      );
    }
    store.openContextMenu(anchor.left, anchor.top - 10, items, "above");
  };

  // Obsidian iOS-style interactive finger-tracking swipe drawer (swipe right from anywhere, swipe left to close)
  let drawerWrapRef: HTMLDivElement | undefined;
  let drawerBackdropRef: HTMLDivElement | undefined;
  let centerColRef: HTMLDivElement | undefined;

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
    Boolean(store.quickPick()) ||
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
      class={`nib-shell ${booted() ? "" : "is-booting"}`}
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
      <Show when={store.isMobile()}>
        <header class="nib-topbar">
          <button
            class="nib-glass nib-round-btn"
            aria-label={t("Sidebar")}
            onClick={() => {
              dismissKeyboard();
              void store.togglePanelVisibility("left");
            }}
          >
            <PanelLeft size={20} />
          </button>
          <div class="nib-topbar-right">
            <Show
              when={
                store.vaultInfo().state.mode === "github" && store.vaultInfo().state.initialized
              }
            >
              <button
                class="nib-glass nib-round-btn nib-topbar-sync"
                aria-label={t("Sync")}
                onClick={() => void store.syncNow(false)}
              >
                <RefreshCw size={18} class={store.syncStatus() === "syncing" ? "nib-spin" : ""} />
              </button>
            </Show>
            <button
              class="nib-round-btn is-done nib-topbar-done"
              aria-label={t("Done")}
              onClick={dismissKeyboard}
            >
              <Check size={21} />
            </button>
          </div>
        </header>
      </Show>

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
            inert={!store.leftVisible()}
            class={`nib-mobile-drawer-wrap ${store.leftVisible() ? "is-open" : ""}`}
          >
            <Drawer store={store} />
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
                    <ContainerIcon kind={drag().kind} size={13} />
                    <span>{drag().title}</span>
                  </>
                }
              >
                <ExternalLink size={13} />
                <span>{drag().title} {t("· New Window")}</span>
              </Show>
            </div>
          );
        }}
      </Show>

      <Show when={store.isMobile()}>
        <BottomBar store={store} page={() => centerColRef} onMenu={openNoteMenu} />
        <TabOverview store={store} page={() => centerColRef} />
      </Show>

      <Show when={store.toast()}>
        <div class="nib-toast" role="status">
          {store.toast()}
        </div>
      </Show>

      <SearchModal store={store} />
      <CommandPalette store={store} />
      <QuickPick store={store} />
      <KeyHints store={store} />
      <ChangeDirModal store={store} />
      <SessionModal store={store} />
      <SettingsModal store={store} />
      <ShortcutsModal store={store} />
      <VaultSetupModal store={store} />
      <ContextMenu store={store} />
    </div>
  );
}
