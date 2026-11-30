import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Columns2,
  CopyPlus,
  FilePlus,
  FileText,
  Files,
  FolderOpen,
  FolderPlus,
  Plus,
  Puzzle,
  Rows2,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import { isTauriRuntime } from "../state/ipc";
import type {
  CenterLayoutNode,
  ContainerKind,
  ContainerTab,
  PanelId,
  WindowStore,
} from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";
import { isMobileUI } from "../utils/longPress";
import type { ContextMenuItem } from "./ContextMenu";
import { EditorView } from "./EditorView";
import { ExplorerPane } from "./ExplorerPane";
import { PropertiesPanel } from "./PropertiesPanel";

const BUILTIN_CONTAINERS: Array<{ kind: ContainerKind; title: string; keywords: string }> = [
  { kind: "editor", title: "Editor", keywords: "editor markdown note write text" },
  { kind: "explorer", title: "Explorer", keywords: "explorer files folder tree sidebar" },
  { kind: "properties", title: "Properties", keywords: "properties frontmatter yaml metadata tags" },
];

function PluginContainerView(props: { tab: () => ContainerTab; paneId: string }) {
  let hostEl: HTMLDivElement | undefined;
  let cleanup: (() => void) | void;

  onMount(() => {
    const def = pluginRegistry.getContainer(props.tab().kind);
    if (hostEl && def) {
      cleanup = def.mount(hostEl, {
        containerId: props.tab().id,
        paneId: props.paneId,
        api: pluginRegistry.createAPI(`container:${props.tab().kind}`),
      });
    }
    onCleanup(() => {
      if (typeof cleanup === "function") cleanup();
    });
  });

  return <div class="nib-plugin-container" ref={hostEl} />;
}

function ContainerPicker(props: { store: WindowStore; paneId: string; isFocused: () => boolean }) {
  let inputRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [pluginVer, setPluginVer] = createSignal(0);
  const unsub = pluginRegistry.onChange(() => setPluginVer((v) => v + 1));
  onCleanup(unsub);

  const allContainers = createMemo(() => {
    pluginVer();
    const custom = pluginRegistry.getContainers().map((c) => ({
      kind: c.kind as ContainerKind,
      title: c.title,
      keywords: (c.keywords ?? [c.title, c.kind]).join(" "),
    }));
    return [...BUILTIN_CONTAINERS, ...custom];
  });

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    const list = allContainers();
    if (!q) return list;
    return list.filter((c) => `${c.title} ${c.keywords}`.toLowerCase().includes(q));
  });

  createEffect(() => {
    filtered();
    setSelectedIdx(0);
  });

  createEffect(() => {
    if (props.isFocused() && document.activeElement !== inputRef) {
      queueMicrotask(() => inputRef?.focus());
    }
  });

  const openChosen = (kind?: ContainerKind) => {
    const chosen = kind ?? filtered()[selectedIdx()]?.kind;
    if (!chosen) return;
    props.store.openContainerKindInPane(props.paneId, chosen);
  };

  const renderIcon = (kind: ContainerKind) => {
    if (kind === "editor") return <FileText size={14} />;
    if (kind === "explorer") return <Files size={14} />;
    if (kind === "properties") return <SlidersHorizontal size={14} />;
    return <Puzzle size={14} />;
  };

  return (
    <div class="nib-empty-pane">
      <div class="nib-container-picker">
        <div class="nib-container-picker-input-row">
          <Search size={13} class="nib-container-picker-ico" />
          <input
            ref={inputRef}
            class="nib-container-picker-input"
            type="text"
            placeholder="Container…"
            value={query()}
            onFocus={() => {
              if (props.store.activePaneId() !== props.paneId) {
                props.store.focusPane(props.paneId, false);
              }
            }}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              const list = filtered();
              if (e.key === "Escape") {
                e.preventDefault();
                if (query().length > 0) setQuery("");
                else props.store.focusMainPanel();
                return;
              }
              if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
                e.preventDefault();
                if (list.length > 0) setSelectedIdx((i) => (i + 1) % list.length);
                return;
              }
              if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
                e.preventDefault();
                if (list.length > 0) setSelectedIdx((i) => (i - 1 + list.length) % list.length);
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                openChosen();
              }
            }}
          />
        </div>
        <div class="nib-container-picker-list">
          <For each={filtered()}>
            {(item, idx) => (
              <button
                class={`nib-container-picker-item ${idx() === selectedIdx() ? "is-active" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx())}
                onClick={() => openChosen(item.kind)}
              >
                {renderIcon(item.kind)}
                <span>{item.title}</span>
              </button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

function PaneView(props: {
  store: WindowStore;
  paneId: string;
  paneIndex: () => number;
  totalPanes: () => number;
}) {
  const panel = createMemo(() => props.store.panelOfPane(props.paneId));
  const tabIds = createMemo(() =>
    props.store.containersInPane(props.paneId).map((c) => c.id),
  );
  const getTab = (id: string) => props.store.containers().find((c) => c.id === id);
  const activeTab = createMemo<ContainerTab | undefined>(() =>
    props.store.activeContainerInPane(props.paneId),
  );
  const isPaneFocused = () => props.store.activePaneId() === props.paneId;
  const isDragTarget = () => props.store.dragState()?.hoverPaneId === props.paneId;
  const dropPosition = () => (isDragTarget() ? props.store.dragState()?.dropPosition ?? null : null);
  const ui = () => props.store.config().ui;
  const showHeader = () =>
    panel() === "center" ? ui().show_topbar : tabIds().length > 1 || props.totalPanes() > 1;
  const isVerticalTabs = () => panel() === "bottom" && showHeader();
  const canSplitHere = () => props.store.canSplitPanel(panel());
  const needsTrafficLightPad = () =>
    props.paneIndex() === 0 &&
    (panel() === "left" || (panel() === "center" && !props.store.isPanelVisible("left")));
  const allowWindowDrag = () =>
    panel() === "center" || (props.paneIndex() === 0 && (panel() === "left" || panel() === "right"));

  const handleWindowDragMouseDown = (e: MouseEvent) => {
    if (!allowWindowDrag() || !isTauriRuntime() || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, [role='tab'], input, select")) return;
    e.preventDefault();
    if (e.detail === 2) {
      void getCurrentWindow().toggleMaximize().catch(() => {});
    } else {
      void getCurrentWindow().startDragging().catch(() => {});
    }
  };

  let tabStripRef: HTMLDivElement | undefined;

  createEffect(() => {
    const curId = activeTab()?.id;
    if (!curId || !tabStripRef) return;
    queueMicrotask(() => {
      const el = tabStripRef?.querySelector(`[data-tab-id="${curId}"]`) as HTMLElement | null;
      el?.scrollIntoView({ inline: "nearest", block: "nearest" });
    });
  });

  const openTabContextMenu = (e: MouseEvent, t: ContainerTab) => {
    e.preventDefault();
    e.stopPropagation();
    const kb = props.store.config().keybindings;
    const sc = (id: string, fallback: string) => formatShortcutInline(kb[id] ?? fallback);

    if (t.kind === "editor") {
      const samePaneTabs = tabIds();
      const tabIdx = samePaneTabs.indexOf(t.id);
      const hasOthers = samePaneTabs.length > 1;
      const hasRight = tabIdx >= 0 && tabIdx < samePaneTabs.length - 1;
      const items: ContextMenuItem[] = [
        {
          label: "Close",
          shortcut: sc("nib:close-tab", "Mod-w"),
          icon: () => <X size={13} />,
          onSelect: () => void props.store.closeTab(t.id),
        },
        {
          label: "Close Other Tabs",
          disabled: !hasOthers,
          onSelect: () => void props.store.closeOtherTabs(t.id),
        },
        {
          label: "Close Tabs to the Right",
          disabled: !hasRight,
          onSelect: () => void props.store.closeTabsToRight(t.id),
        },
        { type: "separator" },
        {
          label: "Split Right",
          shortcut: sc("nib:split-pane", "Mod-\\"),
          icon: () => <Columns2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "horizontal"),
        },
        {
          label: "Split Down",
          shortcut: sc("nib:split-pane-vertical", "Mod-Alt-\\"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
        {
          label: "Open in New Window",
          icon: () => <CopyPlus size={13} />,
          onSelect: () => void props.store.openAnotherWindow(props.store.rootDir(), t.path ?? null),
        },
      ];
      if (t.path) {
        const p = t.path;
        items.push(
          { type: "separator" },
          {
            label: "Copy Path",
            onSelect: () => void props.store.copyToClipboard(p, "Copied path"),
          },
          {
            label: "Copy Relative Path",
            onSelect: () =>
              void props.store.copyToClipboard(props.store.toRelativePath(p), "Copied relative path"),
          },
          {
            label: "Reveal in Finder",
            icon: () => <FolderOpen size={13} />,
            onSelect: () => void props.store.revealItem(p),
          },
        );
      }
      props.store.openContextMenu(e.clientX, e.clientY, items);
      return;
    }

    const curPanel = panel();
    const targets: Array<{ id: PanelId; label: string }> = [
      { id: "left", label: "Move to Left Panel" },
      { id: "center", label: "Move to Main Panel" },
      { id: "right", label: "Move to Right Panel" },
      { id: "bottom", label: "Move to Bottom Panel" },
    ];
    const items: ContextMenuItem[] = [
      {
        label: "Add Container…",
        icon: () => <Plus size={13} />,
        onSelect: () => props.store.openAddContainerModal(props.paneId),
      },
      { type: "separator" },
      ...targets
        .filter((x) => x.id !== curPanel)
        .map((x) => ({
          label: x.label,
          onSelect: () => props.store.moveContainerToPanel(t.id, x.id),
        })),
    ];
    if (canSplitHere()) {
      items.push(
        { type: "separator" },
        {
          label: "Split Stacked Pane",
          shortcut: sc("nib:split-pane", "Mod-\\"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
      );
    }
    if (props.totalPanes() > 1) {
      items.push({
        label: "Close Pane",
        shortcut: sc("nib:close-pane", "Mod-Shift-\\"),
        icon: () => <X size={13} />,
        onSelect: () => void props.store.closePane(props.paneId),
      });
    }
    items.push(
      { type: "separator" },
      {
        label: "Remove Container",
        danger: true,
        icon: () => <Trash2 size={13} />,
        onSelect: () => void props.store.removeContainer(t.id),
      },
    );
    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const openHeaderContextMenu = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("[role='tab']")) return;
    e.preventDefault();
    e.stopPropagation();
    const kb = props.store.config().keybindings;
    const sc = (id: string, fallback: string) => formatShortcutInline(kb[id] ?? fallback);
    const items: ContextMenuItem[] = [];

    if (panel() === "center") {
      items.push(
        {
          label: "New Tab",
          shortcut: sc("nib:new-tab", "Mod-t"),
          icon: () => <Plus size={13} />,
          onSelect: () => props.store.openEmptyTab(props.paneId),
        },
        { type: "separator" },
        {
          label: "Split Right",
          shortcut: sc("nib:split-pane", "Mod-\\"),
          icon: () => <Columns2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "horizontal"),
        },
        {
          label: "Split Down",
          shortcut: sc("nib:split-pane-vertical", "Mod-Alt-\\"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
      );
    } else {
      items.push({
        label: "Add Container…",
        icon: () => <Plus size={13} />,
        onSelect: () => props.store.openAddContainerModal(props.paneId),
      });
      if (canSplitHere()) {
        items.push(
          { type: "separator" },
          {
            label: "Split Stacked Pane",
            shortcut: sc("nib:split-pane", "Mod-\\"),
            icon: () => <Rows2 size={13} />,
            onSelect: () => props.store.splitPane(props.paneId, "vertical"),
          },
        );
      }
    }

    if (props.totalPanes() > 1) {
      items.push(
        { type: "separator" },
        {
          label: "Close Pane",
          shortcut: sc("nib:close-pane", "Mod-Shift-\\"),
          icon: () => <X size={13} />,
          onSelect: () => void props.store.closePane(props.paneId),
        },
      );
    }

    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const renderNonEditorIcon = (kind: ContainerTab["kind"]) => {
    if (kind === "explorer") return <Files size={15} />;
    if (kind === "properties") return <SlidersHorizontal size={15} />;
    return <Puzzle size={15} />;
  };

  return (
    <div
      data-drop-pane={props.paneId}
      class={`nib-pane ${isPaneFocused() ? "is-pane-focused" : ""} ${isDragTarget() ? "is-drag-over" : ""} ${isVerticalTabs() ? "is-vertical-tabs" : ""}`}
      style={{ flex: `${props.store.paneWeight(props.paneId)} 1 0%` }}
      onMouseDown={() => {
        if (isMobileUI()) return;
        if (props.store.activePaneId() !== props.paneId) {
          props.store.focusPane(props.paneId, false);
        }
      }}
    >
      <Show when={!showHeader() && panel() === "left" && props.paneIndex() === 0}>
        <div
          class="nib-left-traffic-pad nib-desktop-only"
          data-tauri-drag-region=""
          onMouseDown={handleWindowDragMouseDown}
        />
      </Show>

      <Show when={showHeader()}>
        <header
          class={`nib-dock-header ${needsTrafficLightPad() ? "is-left-chrome" : ""} ${isVerticalTabs() ? "is-vertical-tabs" : ""}`}
          data-tauri-drag-region={allowWindowDrag() ? "" : undefined}
          onMouseDown={handleWindowDragMouseDown}
          onContextMenu={openHeaderContextMenu}
        >
          <div class="nib-tabs-strip" role="tablist" ref={tabStripRef}>
            <For each={tabIds()}>
              {(tabId) => {
                const tab = () => getTab(tabId);
                const isActive = () => activeTab()?.id === tabId;
                const isEditor = () => tab()?.kind === "editor";
                const isBeingDragged = () => props.store.dragState()?.containerId === tabId;
                return (
                  <Show when={tab()}>
                    {(t) => (
                      <div
                        role="tab"
                        data-tab-id={tabId}
                        aria-selected={isActive()}
                        class={`nib-tab ${isEditor() && !isVerticalTabs() ? "nib-tab-editor" : "nib-tab-icon-only"} ${isActive() ? "is-active" : ""} ${isBeingDragged() ? "is-dragging" : ""}`}
                        onContextMenu={(e) => openTabContextMenu(e, t())}
                        onPointerDown={(e) => props.store.startContainerDrag(tabId, e)}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (props.store.wasJustDragged()) return;
                          void props.store.selectContainer(tabId, true);
                        }}
                        onMouseDown={(e) => {
                          if (e.button === 1 && isEditor()) {
                            e.preventDefault();
                            e.stopPropagation();
                            void props.store.closeTab(tabId);
                          }
                        }}
                        title={t().path ?? t().title}
                      >
                        <Show
                          when={isEditor() && !isVerticalTabs()}
                          fallback={
                            isEditor() ? (
                              <FileText size={15} />
                            ) : (
                              renderNonEditorIcon(t().kind)
                            )
                          }
                        >
                          <span class="nib-tab-title">{t().title}</span>
                          <Show when={t().dirty}>
                            <span class="nib-dirty-dot" />
                          </Show>
                          <button
                            class="nib-tab-close"
                            title="Close"
                            onClick={(e) => {
                              e.stopPropagation();
                              void props.store.closeTab(tabId);
                            }}
                          >
                            <X size={12} />
                          </button>
                        </Show>
                      </div>
                    )}
                  </Show>
                );
              }}
            </For>

            {/* Dedicated window drag spacer so macOS titlebar dragging NEVER hijacks container tabs */}
            <div
              class="nib-drag-spacer"
              data-tauri-drag-region={allowWindowDrag() ? "" : undefined}
            />
          </div>

          <Show when={panel() === "center" && tabIds().length > 0}>
            <button
              class="nib-icon-btn nib-tab-new"
              title="New Tab"
              onClick={(e) => {
                e.stopPropagation();
                props.store.openEmptyTab(props.paneId);
              }}
            >
              <Plus size={14} />
            </button>
          </Show>
        </header>
      </Show>

      <div class="nib-dock-body">
        <Show
          when={activeTab()}
          fallback={
            <ContainerPicker
              store={props.store}
              paneId={props.paneId}
              isFocused={isPaneFocused}
            />
          }
        >
          {(tab) => (
            <Show
              when={tab().kind === "editor"}
              fallback={
                <Show
                  when={tab().kind === "explorer"}
                  fallback={
                    <Show
                      when={tab().kind === "properties"}
                      fallback={<PluginContainerView tab={tab} paneId={props.paneId} />}
                    >
                      <PropertiesPanel store={props.store} paneId={props.paneId} />
                    </Show>
                  }
                >
                  <ExplorerPane store={props.store} paneId={props.paneId} />
                </Show>
              }
            >
              <EditorView store={props.store} tab={tab} />
            </Show>
          )}
        </Show>
      </div>

      <Show when={dropPosition()}>
        {(pos) => <div class={`nib-drop-zone-overlay is-${pos()}`} />}
      </Show>
    </div>
  );
}

function CenterLayoutView(props: {
  store: WindowStore;
  node: CenterLayoutNode;
  isTopLeft: () => boolean;
  totalPanes: () => number;
}) {
  return (
    <Show
      when={props.node.type === "split"}
      fallback={
        <PaneView
          store={props.store}
          paneId={(props.node as { type: "leaf"; paneId: string }).paneId}
          paneIndex={() => (props.isTopLeft() ? 0 : 1)}
          totalPanes={props.totalPanes}
        />
      }
    >
      {(() => {
        const split = () => props.node as Extract<CenterLayoutNode, { type: "split" }>;
        return (
          <div
            class={`nib-panel-panes ${split().direction === "horizontal" ? "is-horizontal" : "is-vertical"}`}
            style={{ flex: "1 1 0%" }}
          >
            <For each={split().children}>
              {(child, idx) => (
                <CenterLayoutView
                  store={props.store}
                  node={child}
                  isTopLeft={() => props.isTopLeft() && idx() === 0}
                  totalPanes={props.totalPanes}
                />
              )}
            </For>
          </div>
        );
      })()}
    </Show>
  );
}

export function DockPanel(props: { store: WindowStore; panel: PanelId }) {
  const paneIds = createMemo(() =>
    props.store.panesInPanel(props.panel).map((p) => p.id),
  );
  const isPanelFocused = () => props.store.focusedPanel() === props.panel;
  const isCollapsed = () =>
    !props.store.isMobile() && props.panel !== "center" && !props.store.isPanelVisible(props.panel);
  const [resizing, setResizing] = createSignal(false);
  let sectionRef: HTMLElement | undefined;

  createEffect(() => {
    if (sectionRef) {
      sectionRef.inert = isCollapsed();
    }
  });

  const panelStyle = () => {
    if (props.panel === "left") {
      return { width: isCollapsed() ? "0px" : `${props.store.leftPanelWidth()}px` };
    }
    if (props.panel === "right") {
      return { width: isCollapsed() ? "0px" : `${props.store.rightPanelWidth()}px` };
    }
    if (props.panel === "bottom") {
      return { height: isCollapsed() ? "0px" : `${props.store.bottomPanelHeight()}px` };
    }
    return undefined;
  };

  const innerStyle = () => {
    if (props.store.isMobile() || props.panel === "center") return undefined;
    if (props.panel === "left") {
      const w = `${props.store.leftPanelWidth()}px`;
      return { width: w, "min-width": w };
    }
    if (props.panel === "right") {
      const w = `${props.store.rightPanelWidth()}px`;
      return { width: w, "min-width": w };
    }
    if (props.panel === "bottom") {
      const h = `${props.store.bottomPanelHeight()}px`;
      return { height: h, "min-height": h };
    }
    return undefined;
  };

  const startResize = (e: PointerEvent) => {
    if (e.button !== 0 || props.panel === "center") return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const initW =
      props.panel === "left"
        ? props.store.leftPanelWidth()
        : props.panel === "right"
          ? props.store.rightPanelWidth()
          : 0;
    const initH = props.panel === "bottom" ? props.store.bottomPanelHeight() : 0;

    setResizing(true);
    document.body.classList.add(
      props.panel === "bottom" ? "nib-resizing-row" : "nib-resizing-col",
    );

    const onMove = (ev: PointerEvent) => {
      if (props.panel === "left") {
        const next = Math.min(540, Math.max(160, Math.round(initW + (ev.clientX - startX))));
        props.store.setLeftPanelWidth(next);
      } else if (props.panel === "right") {
        const next = Math.min(540, Math.max(160, Math.round(initW - (ev.clientX - startX))));
        props.store.setRightPanelWidth(next);
      } else if (props.panel === "bottom") {
        const next = Math.min(520, Math.max(100, Math.round(initH - (ev.clientY - startY))));
        props.store.setBottomPanelHeight(next);
      }
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setResizing(false);
      document.body.classList.remove("nib-resizing-col", "nib-resizing-row");
      props.store.scheduleLiveSessionSync();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <section
      ref={sectionRef}
      aria-hidden={isCollapsed() ? "true" : undefined}
      class={`nib-dock nib-dock-${props.panel} ${isPanelFocused() ? "is-zone-focused" : ""} ${resizing() ? "is-resizing" : ""} ${isCollapsed() ? "is-collapsed" : ""}`}
      style={panelStyle()}
    >
      <Show
        when={props.panel === "center"}
        fallback={
          <div class="nib-dock-clip">
            <div class="nib-dock-inner" style={innerStyle()}>
              <div
                class={`nib-panel-panes ${props.panel === "left" || props.panel === "right" ? "is-vertical" : "is-horizontal"}`}
              >
                <For each={paneIds()}>
                  {(paneId, idx) => (
                    <PaneView
                      store={props.store}
                      paneId={paneId}
                      paneIndex={idx}
                      totalPanes={() => paneIds().length}
                    />
                  )}
                </For>
              </div>

              {/* Mobile-only quick actions in slide-over drawer (desktop controls live cleanly in StatusBar) */}
              <Show when={props.panel === "left"}>
                <div class="nib-sidebar-footer nib-mobile-only">
                  <div class="nib-sidebar-footer-group">
                    <button
                      class="nib-icon-btn"
                      title="New Note"
                      onClick={() => props.store.setSidebarCreateMode("note")}
                    >
                      <FilePlus size={17} />
                    </button>
                    <button
                      class="nib-icon-btn"
                      title="New Folder"
                      onClick={() => props.store.setSidebarCreateMode("folder")}
                    >
                      <FolderPlus size={17} />
                    </button>
                    <button
                      class="nib-icon-btn"
                      title="Search"
                      onClick={() => props.store.openSearch("omni")}
                    >
                      <Search size={17} />
                    </button>
                  </div>

                  <div class="nib-sidebar-footer-group">
                    <button
                      class="nib-icon-btn"
                      title="Settings"
                      onClick={() => props.store.openSettings()}
                    >
                      <Settings size={17} />
                    </button>
                  </div>
                </div>
              </Show>
            </div>
          </div>
        }
      >
        <CenterLayoutView
          store={props.store}
          node={props.store.centerLayout()}
          isTopLeft={() => true}
          totalPanes={() => paneIds().length}
        />
      </Show>

      {/* Interactive drag-to-resize boundary sash */}
      <Show when={props.panel !== "center" && !isCollapsed()}>
        <div
          class={`nib-resize-sash nib-resize-sash-${props.panel} ${resizing() ? "is-active" : ""}`}
          onPointerDown={startResize}
        />
      </Show>
    </section>
  );
}
