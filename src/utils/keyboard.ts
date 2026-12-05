import { createSignal } from "solid-js";
import { EditorView } from "@codemirror/view";
import { isMobileUI } from "./longPress";

/**
 * Software keyboard tracking for mobile.
 *
 * Publishes `--nib-kb` (covered height) and `--nib-kb-ms` (animation length) on <html>, plus
 * `body.nib-keyboard-open`, and keeps the focused field or caret above the keyboard.
 *
 * On iOS `src-tauri/src/ios_keyboard.rs` sends `nib:keyboard` as the keyboard starts moving.
 * Elsewhere the height is derived from `visualViewport`, which only reports it afterwards.
 */

const REVEAL_MARGIN = 16;
const FALLBACK_MIN_HEIGHT = 120;
const FALLBACK_MS = 250;
/** Moving between fields makes iOS drop the suggestion bar for a moment and bring it back */
const SHRINK_SETTLE_MS = 120;
const SHRINK_MS = 200;

let keyboardHeight = 0;
let nativeBridge = false;
let followFrame: number | undefined;
let shrinkTimer: number | undefined;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

function focusedRect(el: HTMLElement): { top: number; bottom: number } | null {
  const view = EditorView.findFromDOM(el);
  if (view) return view.coordsAtPos(view.state.selection.main.head);
  return (el.closest("label") ?? el).getBoundingClientRect();
}

function revealFocused(behavior: ScrollBehavior): void {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !el.matches("input, textarea, select, .cm-content")) return;
  const scroller = scrollParent(el);
  const rect = scroller && focusedRect(el);
  if (!scroller || !rect) return;

  const box = scroller.getBoundingClientRect();
  const below = rect.bottom + REVEAL_MARGIN - box.bottom;
  const above = box.top - rect.top;
  if (below > 0) scroller.scrollBy({ top: below, behavior });
  else if (above > 0) scroller.scrollBy({ top: -above, behavior });
}

/** Re-checks every frame so the field rides up with the shrinking layout instead of jumping. */
function followKeyboard(durationMs: number): void {
  if (followFrame !== undefined) cancelAnimationFrame(followFrame);
  const until = performance.now() + durationMs + 50;
  const step = () => {
    revealFocused("instant");
    followFrame = performance.now() < until ? requestAnimationFrame(step) : undefined;
  };
  followFrame = requestAnimationFrame(step);
}

function applyKeyboard(height: number, durationMs: number): void {
  const next = Math.max(0, Math.round(height));
  window.clearTimeout(shrinkTimer);
  if (next === keyboardHeight) return;
  if (next > 0 && next < keyboardHeight) {
    // Only follow a shrink that lasts, otherwise everything above the keyboard twitches
    shrinkTimer = window.setTimeout(
      () => commitKeyboard(next, Math.max(durationMs, SHRINK_MS)),
      SHRINK_SETTLE_MS,
    );
    return;
  }
  commitKeyboard(next, durationMs);
}

function commitKeyboard(next: number, durationMs: number): void {
  keyboardHeight = next;

  const root = document.documentElement;
  root.style.setProperty("--nib-kb-ms", `${Math.round(durationMs)}ms`);
  root.style.setProperty("--nib-kb", `${next}px`);
  document.body.classList.toggle("nib-keyboard-open", next > 0);
  setKeyboardOpen(next > 0);
  if (next > 0) followKeyboard(durationMs);
}

const [keyboardOpen, setKeyboardOpen] = createSignal(false);
export { keyboardOpen };

export function dismissKeyboard(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

export function initKeyboardTracking(): void {
  window.addEventListener("nib:keyboard", (e) => {
    const { height, duration } = (e as CustomEvent<{ height: number; duration: number }>).detail;
    nativeBridge = true;
    applyKeyboard(height, duration);
  });

  const viewport = window.visualViewport;
  const syncFromViewport = () => {
    if (!isMobileUI()) return;
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    if (nativeBridge || !viewport) return;
    const covered = window.innerHeight - viewport.height;
    applyKeyboard(covered > FALLBACK_MIN_HEIGHT ? covered : 0, FALLBACK_MS);
  };
  viewport?.addEventListener("resize", syncFromViewport);
  viewport?.addEventListener("scroll", syncFromViewport);
  window.addEventListener("scroll", syncFromViewport);

  // Moving between fields while the keyboard is already up sends no keyboard event
  document.addEventListener("focusin", () => {
    if (keyboardHeight > 0) requestAnimationFrame(() => revealFocused("smooth"));
  });
}
