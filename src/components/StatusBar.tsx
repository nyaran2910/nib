import {
  Command,
  CopyPlus,
  Folder,
  GitBranch,
  Keyboard,
  Layers,
  PanelBottom,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Terminal,
} from "lucide-solid";
import { For, Show, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import { DEFAULT_CONFIG, type StatusBarItemConfig } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";

export const STATUSBAR_ITEM_META: Record<string, { label: string; description: string }> = {
  session: { label: "Session", description: "Current tmux-style session switcher" },
  folder: { label: "Folder", description: "Active workspace directory picker" },
  sync: { label: "Git Sync", description: "GitHub sync status (shown when Git sync is active)" },
  vim_mode: { label: "Vim Mode", description: "NORMAL / INSERT / VISUAL / STANDARD indicator" },
  cursor: { label: "Cursor Position", description: "Current line and column (Ln, Col)" },
  word_count: { label: "Word & Char Count", description: "Word and character counts" },
  search: { label: "Omni Search", description: "Open Omni Search button" },
  command_palette: { label: "Command Palette", description: "Open Command Palette button" },
  new_window: { label: "New Window", description: "Spawn a new window button" },
  render_mode: { label: "Render Mode", description: "Cycle Rich / Minimal / Raw Markdown button" },
  vim_toggle: { label: "Vim Toggle", description: "Enable / disable Vim mode button" },
  shortcuts: { label: "Keybinds", description: "Open keyboard shortcuts modal" },
  panel_left: { label: "Left Panel", description: "Toggle Left Side Panel" },
  panel_bottom: { label: "Bottom Panel", description: "Toggle Bottom Panel" },
  panel_right: { label: "Right Panel", description: "Toggle Right Side Panel" },
  settings: { label: "Settings", description: "Open Settings modal" },
};

export function StatusBar(props: { store: WindowStore }) {
  const sc = (id: string, fallback: string) =>
    formatShortcutInline(props.store.config().keybindings[id] ?? fallback);
  const [pluginVer, setPluginVer] = createSignal(0);
  const [hoverRevealed, setHoverRevealed] = createSignal(false);
  let hideHoverTimer: number | undefined;

  const unsub = pluginRegistry.onChange(() => setPluginVer((v) => v + 1));
  onCleanup(() => {
    unsub();
    if (hideHoverTimer !== undefined) window.clearTimeout(hideHoverTimer);
  });

  const sbConfig = () => props.store.config().statusbar ?? DEFAULT_CONFIG.statusbar;
  const visibilityMode = () => sbConfig().visibility || "always";

  const leftPluginItems = createMemo(() => {
    pluginVer();
    return pluginRegistry.getStatusBarItems().filter((i) => i.align !== "right");
  });

  const rightPluginItems = createMemo(() => {
    pluginVer();
    return pluginRegistry.getStatusBarItems().filter((i) => i.align === "right");
  });

  const rootFolderName = createMemo(() => {
    const dir = props.store.rootDir();
    if (!dir) return null;
    const parts = dir.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? dir;
  });

  const modeClass = () => {
    if (!props.store.config().editor.vim_mode) return "nib-mode-badge";
    const m = props.store.vimMode();
    if (m === "INSERT") return "nib-mode-badge mode-insert";
    if (m === "VISUAL" || m === "V-LINE" || m === "V-BLOCK") return "nib-mode-badge mode-visual";
    return "nib-mode-badge";
  };

  const modeLabel = () =>
    props.store.config().editor.vim_mode ? props.store.vimMode() : "STANDARD";

  const renderMode = () => props.store.config().editor.render_mode;

  const visibleItemsByAlign = (align: "left" | "center" | "right"): StatusBarItemConfig[] =>
    (sbConfig().items ?? DEFAULT_CONFIG.statusbar.items).filter(
      (item) => item.visible && (item.align || "left") === align,
    );

  const renderBuiltinItem = (id: string): JSX.Element | null => {
    switch (id) {
      case "session":
        return (
          <button
            class="nib-status-session-btn"
            title={`Sessions (${sc("nib:sessions", "Mod-Shift-l")})`}
            onClick={() => props.store.openSessionModal()}
          >
            <Layers size={13} />
            <span>{props.store.currentSessionName()}</span>
          </button>
        );
      case "folder":
        return (
          <button
            class="nib-status-folder-btn"
            title={props.store.rootDir() ?? `Open Folder (${sc("nib:open-folder", "Mod-o")})`}
            onClick={() => void props.store.openFolderPicker()}
          >
            <Folder size={13} />
            <span>{rootFolderName() ?? "No Folder"}</span>
          </button>
        );
      case "sync":
        return (
          <Show
            when={
              props.store.vaultInfo().state.mode === "github" &&
              props.store.vaultInfo().state.initialized
            }
          >
            <button
              class={`nib-status-sync-btn ${props.store.syncStatus() === "error" ? "is-error" : ""}`}
              title={
                props.store.syncMessage() ??
                `Sync ${props.store.vaultInfo().state.github_repo ?? "GitHub"} (${sc("nib:sync-now", "Mod-Shift-g")})`
              }
              onClick={() => void props.store.syncNow(false)}
            >
              <Show
                when={props.store.syncStatus() === "syncing"}
                fallback={<GitBranch size={13} />}
              >
                <RefreshCw size={13} class="nib-spin" />
              </Show>
              <span>
                {props.store.syncStatus() === "syncing"
                  ? "Syncing"
                  : props.store.syncStatus() === "error"
                    ? "Sync error"
                    : "Synced"}
              </span>
            </button>
          </Show>
        );
      case "vim_mode":
        return <span class={modeClass()}>{modeLabel()}</span>;
      case "cursor":
        return (
          <span class="nib-status-meta">
            Ln {props.store.cursor().line}, Col {props.store.cursor().col}
          </span>
        );
      case "word_count":
        return (
          <span class="nib-status-meta">
            {props.store.cursor().words}w · {props.store.cursor().chars}c
          </span>
        );
      case "search":
        return (
          <button
            class="nib-status-icon-btn"
            title={`Omni Search (${sc("nib:search-omni", "Mod-k")})`}
            onClick={() => props.store.openSearch("omni")}
          >
            <Search size={15} />
          </button>
        );
      case "command_palette":
        return (
          <button
            class="nib-status-icon-btn"
            title={`Command Palette (${sc("nib:command-palette", "Mod-Shift-p")})`}
            onClick={() => props.store.openCommandPalette()}
          >
            <Command size={15} />
          </button>
        );
      case "new_window":
        return (
          <button
            class="nib-status-icon-btn"
            title={`New Window (${sc("nib:new-window", "Mod-Shift-n")})`}
            onClick={() => void props.store.openAnotherWindow()}
          >
            <CopyPlus size={15} />
          </button>
        );
      case "render_mode":
        return (
          <button
            class={`nib-status-icon-btn ${renderMode() !== "raw" ? "is-on" : ""}`}
            title={`Render Mode: ${renderMode()} (${sc("nib:cycle-render-mode", "Mod-Shift-m")})`}
            onClick={() => void props.store.cycleRenderMode()}
          >
            <Sparkles size={15} />
          </button>
        );
      case "vim_toggle":
        return (
          <button
            class={`nib-status-icon-btn ${props.store.config().editor.vim_mode ? "is-on" : ""}`}
            title={`Toggle Vim Mode (${sc("nib:toggle-vim", "Mod-Shift-v")})`}
            onClick={() => void props.store.toggleVimMode()}
          >
            <Terminal size={15} />
          </button>
        );
      case "shortcuts":
        return (
          <button
            class={`nib-status-icon-btn ${props.store.shortcutsOpen() ? "is-on" : ""}`}
            title={`Keybinds (${sc("nib:shortcuts", "Mod-/")})`}
            onClick={() => props.store.openShortcuts()}
          >
            <Keyboard size={15} />
          </button>
        );
      case "panel_left":
        return (
          <button
            class={`nib-status-icon-btn ${props.store.leftVisible() ? "is-on" : ""}`}
            title={`Toggle Left Side Panel (${sc("nib:toggle-left-panel", "Mod-Shift-s")})`}
            onClick={() => void props.store.togglePanelVisibility("left")}
          >
            <PanelLeft size={15} />
          </button>
        );
      case "panel_bottom":
        return (
          <button
            class={`nib-status-icon-btn ${props.store.bottomVisible() ? "is-on" : ""}`}
            title={`Toggle Bottom Panel (${sc("nib:toggle-bottom-panel", "Mod-Shift-b")})`}
            onClick={() => void props.store.togglePanelVisibility("bottom")}
          >
            <PanelBottom size={15} />
          </button>
        );
      case "panel_right":
        return (
          <button
            class={`nib-status-icon-btn ${props.store.rightVisible() ? "is-on" : ""}`}
            title={`Toggle Right Side Panel (${sc("nib:toggle-right-panel", "Mod-Shift-.")})`}
            onClick={() => void props.store.togglePanelVisibility("right")}
          >
            <PanelRight size={15} />
          </button>
        );
      case "settings":
        return (
          <button
            class="nib-status-icon-btn"
            title={`Settings (${sc("nib:open-settings", "Mod-,")})`}
            onClick={() => props.store.openSettings()}
          >
            <Settings size={15} />
          </button>
        );
      default:
        return null;
    }
  };

  const handleHoverEnter = () => {
    if (hideHoverTimer !== undefined) {
      window.clearTimeout(hideHoverTimer);
      hideHoverTimer = undefined;
    }
    setHoverRevealed(true);
  };

  const handleHoverLeave = () => {
    if (hideHoverTimer !== undefined) window.clearTimeout(hideHoverTimer);
    hideHoverTimer = window.setTimeout(() => {
      setHoverRevealed(false);
    }, 180);
  };

  const isOverlayMode = () => visibilityMode() === "hover" || visibilityMode() === "command";
  const isRevealed = () => {
    const mode = visibilityMode();
    if (mode === "always") return true;
    if (mode === "hidden") return false;
    if (mode === "hover") return hoverRevealed() || props.store.statusbarCommandShown();
    if (mode === "command") return props.store.statusbarCommandShown();
    return true;
  };

  const renderBar = () => (
    <footer
      class={`nib-statusbar ${isOverlayMode() ? "is-overlay" : ""} ${isRevealed() ? "is-revealed" : "is-collapsed"}`}
      onMouseEnter={visibilityMode() === "hover" ? handleHoverEnter : undefined}
      onMouseLeave={visibilityMode() === "hover" ? handleHoverLeave : undefined}
    >
      <div class="nib-status-group nib-status-left">
        <For each={visibleItemsByAlign("left")}>{(item) => renderBuiltinItem(item.id)}</For>
        <For each={leftPluginItems()}>
          {(item) => (
            <span
              class={item.onClick ? "nib-status-plugin-btn" : ""}
              title={item.title}
              onClick={() => item.onClick?.()}
            >
              {item.text}
            </span>
          )}
        </For>
      </div>

      <div class="nib-status-group nib-status-center">
        <For each={visibleItemsByAlign("center")}>{(item) => renderBuiltinItem(item.id)}</For>
      </div>

      <div class="nib-status-group nib-status-right">
        <For each={rightPluginItems()}>
          {(item) => (
            <span
              class={item.onClick ? "nib-status-plugin-btn" : ""}
              title={item.title}
              onClick={() => item.onClick?.()}
            >
              {item.text}
            </span>
          )}
        </For>
        <For each={visibleItemsByAlign("right")}>{(item) => renderBuiltinItem(item.id)}</For>
      </div>
    </footer>
  );

  return (
    <Show when={visibilityMode() !== "hidden"}>
      <Show when={visibilityMode() === "hover"}>
        <div
          class="nib-statusbar-hover-zone"
          onMouseEnter={handleHoverEnter}
          onMouseLeave={handleHoverLeave}
        />
      </Show>
      {renderBar()}
    </Show>
  );
}
