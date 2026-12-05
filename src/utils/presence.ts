import { createComputed, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { dismissKeyboard } from "./keyboard";
import { areAnimationsEnabled, isMobileUI } from "./longPress";

/** Matches `--nib-ms-sheet-out` in tokens.css */
const EXIT_MS = 260;

export interface Presence {
  mounted: Accessor<boolean>;
  /** Add to the backdrop: "is-closing" while the exit animation plays, otherwise "" */
  closingClass: Accessor<string>;
}

/**
 * Keeps a mobile sheet mounted while its exit animation plays. Desktop modals close at once.
 */
export function createPresence(isOpen: Accessor<boolean>): Presence {
  const [mounted, setMounted] = createSignal(false);
  const [closing, setClosing] = createSignal(false);
  let timer: number | undefined;

  // Computed, not an effect: the modal must be in the DOM before its own open effects run
  createComputed(() => {
    const open = isOpen();
    window.clearTimeout(timer);
    if (open || !untrack(mounted) || !isMobileUI() || !areAnimationsEnabled()) {
      setClosing(false);
      setMounted(open);
      return;
    }
    setClosing(true);
    // The field outlives the close, so let the keyboard leave together with the sheet, unless
    // writing already goes on in the note
    if (!document.activeElement?.closest(".nib-dock-center")) dismissKeyboard();
    timer = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, EXIT_MS);
  });
  onCleanup(() => window.clearTimeout(timer));

  return { mounted, closingClass: () => (closing() ? "is-closing" : "") };
}
