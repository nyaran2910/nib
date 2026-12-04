import { Check } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import type { WindowStore } from "../state/store";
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
  /** Grow upwards from the point instead of downwards */
  side?: "above" | "below";
}

export function ContextMenu(props: { store: WindowStore }) {
  let menuRef: HTMLDivElement | undefined;
  const [pos, setPos] = createSignal({ x: 0, y: 0, origin: "0 0" });
  const [activeIdx, setActiveIdx] = createSignal<number>(-1);

  const menu = () => props.store.contextMenu();
  const presence = createPresence(() => Boolean(menu()));
  // Keeps the items on screen while the menu fades away
  const shownMenu = createMemo<ContextMenuState | null>((prev) => menu() ?? prev, null);

  createEffect(() => {
    const m = menu();
    if (!m) return;
    setActiveIdx(-1);
    // Placed once its size is known: inside the window, growing out of the point that was pressed
    queueMicrotask(() => {
      if (!menuRef) return;
      const { offsetWidth: width, offsetHeight: height } = menuRef;
      const style = getComputedStyle(menuRef);
      const inset = (side: string) => parseFloat(style.getPropertyValue(`scroll-margin-${side}`)) || 8;
      const top = m.side === "above" ? m.y - height : m.y;
      const x = Math.max(inset("left"), Math.min(m.x, window.innerWidth - width - inset("right")));
      const y = Math.max(inset("top"), Math.min(top, window.innerHeight - height - inset("bottom")));
      setPos({ x, y, origin: `${m.x - x}px ${m.y - y}px` });
    });

    const close = () => props.store.closeContextMenu();
    const onPointerDown = (e: PointerEvent) => {
      if (isMobileUI()) return;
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
                <Show when={act.shortcut && !isMobileUI()}>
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
        <>
          {/* Catches the tap that closes the menu, so it does not also press what is underneath */}
          <Show when={isMobileUI()}>
            <div class="nib-context-catcher" onClick={() => props.store.closeContextMenu()} />
          </Show>
          <div
            ref={menuRef}
            class={`nib-context-menu ${presence.closingClass()}`}
            role="menu"
            style={{
              left: `${pos().x}px`,
              top: `${pos().y}px`,
              "transform-origin": pos().origin,
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            {renderItems(m().items)}
          </div>
        </>
      )}
    </Show>
  );
}
