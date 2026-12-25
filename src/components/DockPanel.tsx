import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Columns2,
  CopyPlus,
  FolderOpen,
  Plus,
  Rows2,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { ContainerIcon } from "../containers/ContainerIcon";
import { ContainerView } from "../containers/ContainerView";
import { containerCatalog, containerDefinition } from "../containers/catalog";
import { t } from "../i18n";
import { isTauriRuntime } from "../state/ipc";
import type {
  CenterLayoutNode,
  ContainerTab,
  PanelId,
  WindowStore,
} from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";
import { createListCursor, isComposingKey } from "../utils/listCursor";
import { isMobileUI } from "../utils/longPress";
import { isWindowsPlatform } from "../utils/platform";
import type { ContextMenuItem } from "./ContextMenu";

/** Shown in an empty pane: choose what goes in it. */
function ContainerPicker(props: { store: WindowStore; paneId: string; isFocused: () => boolean }) {
  let inputRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");

  const matches = createMemo(() => {
    const q = query().trim().toLowerCase();
    return containerCatalog().filter((c) =>
      [c.title, t(c.title), ...(c.keywords ?? [])].join(" ").toLowerCase().includes(q),
    );
  });
  const cursor = createListCursor(
    props.store.keymap,
    () => matches().length,
    () => (query() ? setQuery("") : props.store.focusMainPanel()),
  );
  createEffect(() => {
    matches();
    cursor.reset();
  });
  createEffect(() => {
    if (props.isFocused() && document.activeElement !== inputRef) {
      queueMicrotask(() => inputRef?.focus());
    }
  });

  const choose = (kind: string | undefined) => {
    if (kind) props.store.openContainerKindInPane(props.paneId, kind);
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
            placeholder={t("Container…")}
            value={query()}
            onFocus={() => {
              if (props.store.activePaneId() !== props.paneId) {
                props.store.focusPane(props.paneId, false);
              }
            }}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (isComposingKey(e) || cursor.handleKey(e)) return;
              if (e.key !== "Enter") return;
              e.preventDefault();
              choose(matches()[cursor.index()]?.kind);
            }}
          />
        </div>
        <div class="nib-container-picker-list" ref={cursor.listRef}>
          <For each={matches()}>
            {(item, idx) => (
              <button
                class={`nib-container-picker-item ${idx() === cursor.index() ? "is-active" : ""}`}
                onMouseMove={() => cursor.hover(idx())}
                onClick={() => choose(item.kind)}
              >
                <ContainerIcon kind={item.kind} size={14} />
                <span>{t(item.title)}</span>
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
  isTopEdge: () => boolean;
  isTopRight: () => boolean;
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
  const windowsChrome = () => isWindowsPlatform() && isTauriRuntime() && !props.store.isMobile();
  const hasWindowControls = () => windowsChrome() && props.isTopRight() && (
    (panel() === "right" && props.store.isPanelVisible("right")) ||
    (panel() === "center" && !props.store.isPanelVisible("right"))
  );
  const showTabs = () =>
    panel() === "center" ? ui().show_topbar :
      tabIds().length > 1 || props.totalPanes() > 1 ||
      (windowsChrome() && props.isTopEdge());
  const showHeader = () => showTabs() || hasWindowControls();
  const isVerticalTabs = () => panel() === "bottom" && showHeader();
  const canSplitHere = () => props.store.canSplitPanel(panel());
  const needsTrafficLightPad = () =>
    !isWindowsPlatform() && props.paneIndex() === 0 &&
    (panel() === "left" || (panel() === "center" && !props.store.isPanelVisible("left")));
  const allowWindowDrag = () => windowsChrome()
    ? props.isTopEdge()
    : panel() === "center" || (props.paneIndex() === 0 && (panel() === "left" || panel() === "right"));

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

  const openTabContextMenu = (e: MouseEvent, tab: ContainerTab) => {
    e.preventDefault();
    e.stopPropagation();
    const sc = (id: string) => formatShortcutInline(props.store.keymap.keyOf(id));

    if (tab.kind === "editor") {
      const samePaneTabs = tabIds();
      const tabIdx = samePaneTabs.indexOf(tab.id);
      const hasOthers = samePaneTabs.length > 1;
      const hasRight = tabIdx >= 0 && tabIdx < samePaneTabs.length - 1;
      const items: ContextMenuItem[] = [
        {
          label: t("Close"),
          shortcut: sc("nib:close-tab"),
          icon: () => <X size={13} />,
          onSelect: () => void props.store.closeTab(tab.id),
        },
        {
          label: t("Close Other Tabs"),
          disabled: !hasOthers,
          onSelect: () => void props.store.closeOtherTabs(tab.id),
        },
        {
          label: t("Close Tabs to the Right"),
          disabled: !hasRight,
          onSelect: () => void props.store.closeTabsToRight(tab.id),
        },
        { type: "separator" },
        {
          label: t("Split Right"),
          shortcut: sc("nib:split-pane"),
          icon: () => <Columns2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "horizontal"),
        },
        {
          label: t("Split Down"),
          shortcut: sc("nib:split-pane-vertical"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
        {
          label: t("Open in New Window"),
          icon: () => <CopyPlus size={13} />,
          onSelect: () => void props.store.openAnotherWindow(props.store.rootDir(), tab.path ?? null),
        },
      ];
      if (tab.path) {
        const p = tab.path;
        items.push(
          { type: "separator" },
          {
            label: t("Copy Path"),
            onSelect: () => void props.store.copyToClipboard(p, t("Copied path")),
          },
          {
            label: t("Copy Relative Path"),
            onSelect: () =>
              void props.store.copyToClipboard(props.store.toRelativePath(p), t("Copied relative path")),
          },
          {
            label: t("Reveal in Finder"),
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
      { id: "left", label: t("Move to Left Panel") },
      { id: "center", label: t("Move to Main Panel") },
      { id: "right", label: t("Move to Right Panel") },
      { id: "bottom", label: t("Move to Bottom Panel") },
    ];
    const items: ContextMenuItem[] = [
      {
        label: t("Add Container…"),
        icon: () => <Plus size={13} />,
        onSelect: () => props.store.openAddContainer(props.paneId),
      },
      { type: "separator" },
      ...targets
        .filter((x) => x.id !== curPanel)
        .map((x) => ({
          label: x.label,
          onSelect: () => props.store.moveContainerToPanel(tab.id, x.id),
        })),
    ];
    if (canSplitHere()) {
      items.push(
        { type: "separator" },
        {
          label: t("Split Stacked Pane"),
          shortcut: sc("nib:split-pane"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
      );
    }
    if (props.totalPanes() > 1) {
      items.push({
        label: t("Close Pane"),
        shortcut: sc("nib:close-pane"),
        icon: () => <X size={13} />,
        onSelect: () => void props.store.closePane(props.paneId),
      });
    }
    const definition = containerDefinition(tab.kind);
    if (definition?.settings?.length || definition?.actions?.length) {
      items.push(
        { type: "separator" },
        {
          label: t("{name} Settings…", { name: t(definition.title) }),
          icon: () => <Settings2 size={13} />,
          onSelect: () => props.store.openSettings({ container: tab.kind }),
        },
      );
    }
    items.push(
      { type: "separator" },
      {
        label: t("Remove Container"),
        danger: true,
        icon: () => <Trash2 size={13} />,
        onSelect: () => void props.store.removeContainer(tab.id),
      },
    );
    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const openHeaderContextMenu = (e: MouseEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("[role='tab']")) return;
    e.preventDefault();
    e.stopPropagation();
    const sc = (id: string) => formatShortcutInline(props.store.keymap.keyOf(id));
    const items: ContextMenuItem[] = [];

    if (panel() === "center") {
      items.push(
        {
          label: t("New Tab"),
          shortcut: sc("nib:new-tab"),
          icon: () => <Plus size={13} />,
          onSelect: () => props.store.openEmptyTab(props.paneId),
        },
        { type: "separator" },
        {
          label: t("Split Right"),
          shortcut: sc("nib:split-pane"),
          icon: () => <Columns2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "horizontal"),
        },
        {
          label: t("Split Down"),
          shortcut: sc("nib:split-pane-vertical"),
          icon: () => <Rows2 size={13} />,
          onSelect: () => props.store.splitPane(props.paneId, "vertical"),
        },
      );
    } else {
      items.push({
        label: t("Add Container…"),
        icon: () => <Plus size={13} />,
        onSelect: () => props.store.openAddContainer(props.paneId),
      });
      if (canSplitHere()) {
        items.push(
          { type: "separator" },
          {
            label: t("Split Stacked Pane"),
            shortcut: sc("nib:split-pane"),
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
          label: t("Close Pane"),
          shortcut: sc("nib:close-pane"),
          icon: () => <X size={13} />,
          onSelect: () => void props.store.closePane(props.paneId),
        },
      );
    }

    props.store.openContextMenu(e.clientX, e.clientY, items);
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
      <Show when={!windowsChrome() && !showHeader() && panel() === "left" && props.paneIndex() === 0}>
        <div
          class="nib-left-traffic-pad nib-desktop-only"
          data-tauri-drag-region=""
          onMouseDown={handleWindowDragMouseDown}
        />
      </Show>

      <Show when={showHeader()}>
        <header
          class={`nib-dock-header ${needsTrafficLightPad() ? "is-left-chrome" : ""} ${isVerticalTabs() ? "is-vertical-tabs" : ""} ${hasWindowControls() ? "has-window-controls" : ""}`}
          data-tauri-drag-region={allowWindowDrag() && !windowsChrome() ? "" : undefined}
          onMouseDown={handleWindowDragMouseDown}
          onContextMenu={openHeaderContextMenu}
        >
          <div class="nib-tabs-strip" role="tablist" ref={tabStripRef}>
            <For each={showTabs() ? tabIds() : []}>
              {(tabId) => {
                const entry = () => getTab(tabId);
                const isActive = () => activeTab()?.id === tabId;
                const isEditor = () => entry()?.kind === "editor";
                const isBeingDragged = () => props.store.dragState()?.containerId === tabId;
                return (
                  <Show when={entry()}>
                    {(tab) => (
                      <div
                        role="tab"
                        data-tab-id={tabId}
                        aria-selected={isActive()}
                        class={`nib-tab ${isEditor() && !isVerticalTabs() ? "nib-tab-editor" : "nib-tab-icon-only"} ${isActive() ? "is-active" : ""} ${isBeingDragged() ? "is-dragging" : ""} ${tab().missing ? "is-missing" : ""}`}
                        onContextMenu={(e) => openTabContextMenu(e, tab())}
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
                        title={tab().path ?? t(tab().title)}
                      >
                        <Show
                          when={isEditor() && !isVerticalTabs()}
                          fallback={
                            <ContainerIcon kind={tab().kind} size={15} />
                          }
                        >
                          <span class="nib-tab-title">{tab().title}</span>
                          <Show when={tab().dirty}>
                            <span class="nib-dirty-dot" />
                          </Show>
                          <button
                            class="nib-tab-close"
                            title={t("Close")}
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
              data-tauri-drag-region={allowWindowDrag() && !windowsChrome() ? "" : undefined}
            />
          </div>

          <Show when={showTabs() && panel() === "center" && tabIds().length > 0}>
            <button
              class="nib-icon-btn nib-tab-new"
              title={t("New Tab")}
              onClick={(e) => {
                e.stopPropagation();
                props.store.openEmptyTab(props.paneId);
              }}
            >
              <Plus size={14} />
            </button>
          </Show>
          {/* Keep a small draggable target outside the overflowing editor tabs. */}
          <Show when={windowsChrome() && props.isTopEdge() && panel() === "center"}>
            <div class="nib-window-drag-grip" aria-hidden="true" />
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
          {(tab) => <ContainerView store={props.store} paneId={props.paneId} tab={tab} />}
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
  isTopEdge: () => boolean;
  isTopRight: () => boolean;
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
          isTopEdge={props.isTopEdge}
          isTopRight={props.isTopRight}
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
                  isTopEdge={() => props.isTopEdge() && (split().direction === "horizontal" || idx() === 0)}
                  isTopRight={() => props.isTopRight() && (
                    split().direction === "horizontal" ? idx() === split().children.length - 1 : idx() === 0
                  )}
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
      props.store.scheduleWindowStateSync();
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
                      isTopEdge={() => props.panel !== "bottom" && idx() === 0}
                      isTopRight={() => props.panel === "right" && idx() === 0}
                      totalPanes={() => paneIds().length}
                    />
                  )}
                </For>
              </div>
            </div>
          </div>
        }
      >
        <CenterLayoutView
          store={props.store}
          node={props.store.centerLayout()}
          isTopLeft={() => true}
          isTopEdge={() => true}
          isTopRight={() => true}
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
