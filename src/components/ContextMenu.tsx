import { Check } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import { isMobileUI } from "../utils/longPress";
import { createPresence } from "../utils/presence";

export type ContextMenuItem =
  | { type: "separator" }
  | {
      type?: "item";
      label: string;
      shortcut?: string;
      icon?: () => JSX.Element;
      checked?: boolean;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export function ContextMenu(props: { store: WindowStore }) {
  let menuRef: HTMLDivElement | undefined;
  let backdropRef: HTMLDivElement | undefined;
  let groupRef: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal<{ x: number; y: number }>({ x: 0, y: 0 });
  const [activeIdx, setActiveIdx] = createSignal<number>(-1);

  const menu = () => props.store.contextMenu();
  const isSheet = () => isMobileUI();
  const presence = createPresence(() => Boolean(menu()));
  // Keeps the items on screen while the sheet slides away
  const shownMenu = createMemo<ContextMenuState | null>((prev) => menu() ?? prev, null);

  const sheetDrag = createBottomSheetDrag(() => menuRef, {
    onDismiss: () => props.store.closeContextMenu(),
    getScrollEl: () => groupRef,
    getBackdropEl: () => backdropRef,
    isDisabled: () => !isSheet(),
  });

  createEffect(() => {
    const m = menu();
    if (!m) return;
    setActiveIdx(-1);
    setPos({ x: m.x, y: m.y });

    if (!isSheet()) {
      // Clamp desktop popover inside viewport after render
      queueMicrotask(() => {
        if (!menuRef) return;
        const rect = menuRef.getBoundingClientRect();
        const pad = 8;
        const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
        const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
        setPos({
          x: Math.max(pad, Math.min(m.x, maxX)),
          y: Math.max(pad, Math.min(m.y, maxY)),
        });
      });
    }

    const close = () => props.store.closeContextMenu();
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef && !menuRef.contains(e.target as Node)) {
        close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const current = menu();
      if (!current) return;
      const selectable = current.items
        .map((item, idx) => ({ item, idx }))
        .filter((x) => x.item.type !== "separator" && !x.item.disabled);
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === "ArrowDown" && selectable.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const curPos = selectable.findIndex((s) => s.idx === activeIdx());
        setActiveIdx(selectable[(curPos + 1) % selectable.length].idx);
      } else if (e.key === "ArrowUp" && selectable.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const curPos = selectable.findIndex((s) => s.idx === activeIdx());
        setActiveIdx(selectable[(curPos - 1 + selectable.length) % selectable.length].idx);
      } else if (e.key === "Enter") {
        const chosen = current.items[activeIdx()];
        if (chosen && chosen.type !== "separator" && !chosen.disabled) {
          e.preventDefault();
          e.stopPropagation();
          close();
          chosen.onSelect();
        }
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);

    onCleanup(() => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    });
  });

  const renderItems = (items: ContextMenuItem[]) => (
    <For each={items}>
      {(item, idx) => (
        <Show
          when={item.type !== "separator"}
          fallback={<div class="nib-context-sep" role="separator" />}
        >
          {(() => {
            const act = item as Exclude<ContextMenuItem, { type: "separator" }>;
            return (
              <button
                type="button"
                role="menuitem"
                disabled={act.disabled}
                class={`nib-context-item ${act.danger ? "is-danger" : ""} ${activeIdx() === idx() ? "is-active" : ""}`}
                onMouseEnter={() => setActiveIdx(idx())}
                onClick={(e) => {
                  e.stopPropagation();
                  if (act.disabled) return;
                  props.store.closeContextMenu();
                  act.onSelect();
                }}
              >
                <span class="nib-context-ico">
                  <Show
                    when={act.checked !== undefined}
                    fallback={act.icon ? act.icon() : null}
                  >
                    <Show when={act.checked}>
                      <Check size={14} />
                    </Show>
                  </Show>
                </span>
                <span class="nib-context-label">{act.label}</span>
                <Show when={act.shortcut && !isSheet()}>
                  <span class="nib-context-shortcut">{act.shortcut}</span>
                </Show>
              </button>
            );
          })()}
        </Show>
      )}
    </For>
  );

  return (
    <Show when={presence.mounted() && shownMenu()}>
      {(m) => (
        <Show
          when={isSheet()}
          fallback={
            <div
              ref={menuRef}
              class="nib-context-menu"
              role="menu"
              style={{ left: `${pos().x}px`, top: `${pos().y}px` }}
              onContextMenu={(e) => e.preventDefault()}
            >
              {renderItems(m().items)}
            </div>
          }
        >
          <div
            ref={backdropRef}
            class={`nib-action-sheet-backdrop ${presence.closingClass()}`}
            onClick={(e) => {
              if (e.target === e.currentTarget) props.store.closeContextMenu();
            }}
          >
            <div
              ref={menuRef}
              class="nib-action-sheet-wrap"
              role="menu"
              onContextMenu={(e) => e.preventDefault()}
              onTouchStart={sheetDrag.onTouchStart}
              onTouchMove={sheetDrag.onTouchMove}
              onTouchEnd={sheetDrag.onTouchEnd}
              onTouchCancel={sheetDrag.onTouchCancel}
            >
              <div class="nib-action-sheet-group" ref={groupRef}>
                <div class="nib-ios-sheet-handle-zone">
                  <div class="nib-ios-sheet-handle" />
                </div>
                {renderItems(m().items)}
              </div>
              <button
                type="button"
                class="nib-action-sheet-cancel"
                onClick={() => props.store.closeContextMenu()}
              >
                Cancel
              </button>
            </div>
          </div>
        </Show>
      )}
    </Show>
  );
}
