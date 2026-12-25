import {
  Archive,
  ArchiveRestore,
  BookOpen,
  Check,
  Command,
  Copy,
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
import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { ChangeDirModal } from "./components/ChangeDirModal";
import { CommandPalette } from "./components/CommandPalette";
import { ContextMenu, type ContextMenuItem } from "./components/ContextMenu";
import { DockPanel } from "./components/DockPanel";
import { WindowControls } from "./components/WindowControls";
import { QuickPick } from "./components/QuickPick";
import { SearchModal } from "./components/SearchModal";
import { SettingsModal } from "./components/SettingsModal";
import { PathPrompt } from "./components/PathPrompt";
import { Onboarding } from "./components/Onboarding";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { StatusBar } from "./components/StatusBar";
import { VaultSetupModal } from "./components/VaultSetupModal";
import { ContainerIcon } from "./containers/ContainerIcon";
import { registerBuiltinContainers } from "./containers/builtin";
import { registerGitContainer } from "./containers/git";
import { language, t } from "./i18n";
import { RENDER_MODE_LABELS } from "./editor/renderModes";
import { KeyHints } from "./keymap/KeyHints";
import { createKeyDispatcher } from "./keymap/dispatcher";
import { currentKeyFocus } from "./keymap/focus";
import { BottomBar } from "./mobile/BottomBar";
import { createLeavingNote } from "./mobile/PageChange";
import { EditorToolbar } from "./mobile/EditorToolbar";
import { SideDrawers } from "./mobile/SideDrawers";
import { TabOverview } from "./mobile/TabOverview";
import { pluginRegistry } from "./plugins/registry";
import { createPluginManager } from "./plugins/sandbox/manager";
import {
  getConfig,
  isTauriRuntime,
  listenEvent,
  setMenuLanguage,
  unwatchDirectory,
  type AppConfig,
} from "./state/ipc";
import { ARCHIVE_TAG } from "./state/noteCommands";
import { createWindowStore, type PanelId } from "./state/store";
import { hasTag } from "./utils/frontmatter";
import { dismissKeyboard } from "./utils/keyboard";
import { isWindowsPlatform } from "./utils/platform";

export function App() {
  onCleanup(registerBuiltinContainers());
  const store = createWindowStore();
  const usesWindowsChrome = () => isWindowsPlatform() && isTauriRuntime() && !store.isMobile();
  const gitSynced = createMemo(store.gitSynced);
  createEffect(() => {
    if (gitSynced()) onCleanup(registerGitContainer(() => store.focusKind("git")));
  });
  const [booted, setBooted] = createSignal(false);
  const plugins = createPluginManager(store);
  const leavingNote = createLeavingNote(store);

  // Keep the window's state at hand for when it closes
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
    store.scheduleWindowStateSync();
  });

  createEffect(() => void setMenuLanguage(language()).catch(() => {}));

  // Sync runs only while a window has a vault open at its root. GitHub: a full sync every few
  // minutes. R2 (like Obsidian Sync): edits go out a few seconds after saving, and a cheap check
  // for other devices' changes runs every r2_poll_sec while the window is in front.
  createEffect(() => {
    const info = store.vaultInfo();
    const v = info.state;
    if (!store.isVaultWindow()) return;
    const timers: number[] = [];
    const minutes = v.sync_interval_min ?? 5;
    if (minutes > 0) timers.push(window.setInterval(() => void store.syncNow(true), minutes * 60_000));
    // The desktop app watches R2 in the background and says when to pull ("vault:remote-changed");
    // the phone checks while it is open
    if (v.mode === "r2" && (v.r2_poll_sec ?? 3) > 0 && info.platform === "mobile") {
      timers.push(
        window.setInterval(() => {
          if (document.visibilityState === "visible") void store.pollRemote();
        }, Math.max(2, v.r2_poll_sec ?? 3) * 1000),
      );
    }
    if (v.mode === "r2" && v.history_mode === "periodic") {
      timers.push(window.setInterval(() => void store.historyTick(), Math.max(1, v.history_check_min) * 60_000));
      void store.historyTick();
    }
    onCleanup(() => timers.forEach((id) => window.clearInterval(id)));
  });

  onMount(async () => {
    const disposeCommands = store.registerBuiltinCommands();
    const disposeHost = store.attachPluginHost();
    // Transitions start a moment after the first paint, so nothing fades in from the default look
    await store.bootstrap().finally(() => window.setTimeout(() => setBooted(true), 300));
    store.publishCommands();
    let publishTimer: number | undefined;
    const unsubscribeCommands = pluginRegistry.onChange(() => {
      window.clearTimeout(publishTimer);
      publishTimer = window.setTimeout(() => store.publishCommands(), 500);
    });

    const keys = createKeyDispatcher({
      rules: store.keymap.rulesAt,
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
      if (!store.isVaultWindow() || !v.sync_on_startup) return;
      if (v.mode === "r2") {
        void store.pollRemote();
        return;
      }
      if (Date.now() - lastResumeSyncAt < 60_000) return;
      lastResumeSyncAt = Date.now();
      void store.syncNow(true);
    };
    document.addEventListener("visibilitychange", handleVisibilityResume);
    // Coming back to the window checks R2 for other devices' changes at once
    let lastFocusPoll = 0;
    const handleFocusPoll = () => {
      if (store.vaultInfo().state.mode !== "r2" || Date.now() - lastFocusPoll < 5_000) return;
      lastFocusPoll = Date.now();
      void store.pollRemote();
    };
    window.addEventListener("focus", handleFocusPoll);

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
      listenEvent("plugins:updated", () => void plugins.refresh()),
      listenEvent("vault:updated", () => {
        void store.refreshVaultInfo();
      }),
      listenEvent("vault:remote-changed", () => void store.pollRemote()),
      listenEvent<{ root: string; paths: string[] }>("fs:changed", (payload) => {
        // What a plugin stores is its own business, and telling it about that would never end
        const onlyPluginData = payload.paths.every((path) =>
          /\/\.nib\/plugins\/[^/]+\/data\.json$/.test(path),
        );
        if (payload.root === store.rootDir() && !onlyPluginData) {
          if (fsRefreshTimer !== undefined) window.clearTimeout(fsRefreshTimer);
          fsRefreshTimer = window.setTimeout(() => {
            void store.refreshTree();
            void store.reconcileOpenNotes();
            void plugins.refresh();
            // Edits made outside the app (the `nib` command, other editors) go out too
            store.scheduleVaultPush();
          }, 250);
        }
      }),
      listenEvent("intents:pending", () => void store.runIntents()),
      listenEvent("menu:new-note", () => void store.createNewNote()),
      listenEvent("menu:open-folder", () => void store.openFolderPicker()),
      listenEvent("menu:open-note", () => void store.openNotePicker()),
      listenEvent("menu:open-vault", () => store.openVaultPicker()),
      listenEvent("menu:shortcuts", () => store.openShortcuts()),
      listenEvent<{ command: string }>("control:run", (payload) => {
        void pluginRegistry.runCommand(payload.command, {
          getEditorView: store.activeEditorView,
          getActiveFilePath: store.activeFilePath,
        });
      }),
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
    // Shortcuts may have asked for something before the window was up
    void store.runIntents();

    onCleanup(() => {
      window.removeEventListener("keydown", keys.handle, true);
      window.removeEventListener("pointerdown", keys.cancel, true);
      window.removeEventListener("blur", keys.cancel);
      document.removeEventListener("visibilitychange", handleVisibilityResume);
      window.removeEventListener("focus", handleFocusPoll);
      unsubscribeCommands();
      window.clearTimeout(publishTimer);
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
        onSelect: () => store.focusKind("properties"),
      },
      {
        label: t("Display: {mode}", { mode: t(RENDER_MODE_LABELS[store.config().editor.render_mode] ?? "Rich") }),
        icon: () => <BookOpen size={18} />,
        onSelect: () => void store.cycleRenderMode(),
      },
      {
        label: t("Show Tabs"),
        icon: () => <Copy size={18} />,
        onSelect: () => store.setMobileTabsOpen(true),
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

  let centerColRef: HTMLDivElement | undefined;

  const hasAnyModalOpen = () =>
    store.mobileTabsOpen() ||
    store.settingsOpen() ||
    store.searchModalOpen() ||
    store.commandPaletteOpen() ||
    store.vaultSetupOpen() ||
    store.changeDirModalOpen() ||
    store.shortcutsOpen() ||
    Boolean(store.quickPick()) ||
    Boolean(store.contextMenu());

  return (
    <div
      class={`nib-shell ${booted() ? "" : "is-booting"} ${usesWindowsChrome() ? "is-windows-chrome" : ""}`}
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
            <div class="nib-glass nib-topbar-actions">
              <Show when={store.cloudSynced()}>
                <button aria-label={t("Sync")} onClick={() => void store.syncNow(false)}>
                  <RefreshCw size={19} class={store.syncStatus() === "syncing" ? "nib-spin" : ""} />
                </button>
              </Show>
              <button aria-label={t("Run command")} onClick={() => store.openCommandPalette()}>
                <Command size={19} />
              </button>
            </div>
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
          <SideDrawers store={store} blocked={hasAnyModalOpen} />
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

        <Show when={usesWindowsChrome()}>
          <WindowControls showError={store.showToast} />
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
        <BottomBar store={store} page={() => centerColRef} leaving={leavingNote} onMenu={openNoteMenu} />
        <EditorToolbar store={store} />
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
      <SettingsModal store={store} plugins={plugins} />
      <ShortcutsModal store={store} />
      <VaultSetupModal store={store} />
      <PathPrompt store={store} />
      <Onboarding store={store} />
      <ContextMenu store={store} />
    </div>
  );
}
