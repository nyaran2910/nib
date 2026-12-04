import { createSignal } from "solid-js";
import type { Keymap } from "../keymap";

// Rows sliding under a resting pointer also fire mouse events; only a pointer that really moved
// may take the selection over from the keyboard.
let lastPointer = "";
let pointerMoved = false;
if (typeof window !== "undefined") {
  window.addEventListener(
    "mousemove",
    (e) => {
      const at = `${e.screenX},${e.screenY}`;
      pointerMoved = at !== lastPointer;
      lastPointer = at;
    },
    { capture: true, passive: true },
  );
}

const MOVES = new Set(["next", "previous", "page-down", "page-up", "close"]);

/** Whether the mouse event being handled comes from a pointer that really moved. */
export const pointerTook = (): boolean => pointerMoved;

/** True while an IME is converting, when Enter and the arrow keys belong to the IME. */
export const isComposingKey = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229;

/** Selected row of a keyboard-driven list (search, palettes, pickers), kept scrolled into view. */
export function createListCursor(keymap: Keymap, count: () => number, onClose?: () => void) {
  let listEl: HTMLElement | undefined;
  const [index, setIndex] = createSignal(0);

  const moveTo = (next: number) => {
    setIndex(next);
    queueMicrotask(() =>
      listEl?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" }),
    );
  };

  const rowHeight = () =>
    (listEl?.querySelector(".is-active") as HTMLElement | null)?.offsetHeight || 40;

  return {
    index,
    listRef: (el: HTMLElement) => {
      listEl = el;
    },
    /** Back to the first row, with the list scrolled to its top. */
    reset: () => {
      setIndex(0);
      if (listEl) listEl.scrollTop = 0;
    },
    clamp: () => {
      const max = Math.max(0, count() - 1);
      if (index() > max) setIndex(max);
    },
    hover: (row: number) => {
      if (pointerTook()) setIndex(row);
    },
    /** Handles the keys set for lists in Settings and returns whether this was one of them. */
    handleKey: (e: KeyboardEvent): boolean => {
      const action = keymap.actionFor("list", e);
      if (!action || !MOVES.has(action)) return false;
      e.preventDefault();
      const total = count();
      const page = Math.max(1, Math.floor((listEl?.clientHeight ?? 0) / rowHeight()) - 1);
      if (action === "close") onClose?.();
      else if (total === 0) return true;
      else if (action === "next") moveTo((index() + 1) % total);
      else if (action === "previous") moveTo((index() + total - 1) % total);
      else if (action === "page-down") moveTo(Math.min(total - 1, index() + page));
      else if (action === "page-up") moveTo(Math.max(0, index() - page));
      return true;
    },
  };
}
