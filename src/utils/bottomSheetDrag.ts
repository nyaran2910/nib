import { dismissKeyboard } from "./keyboard";
import { areAnimationsEnabled } from "./longPress";

export interface BottomSheetDragOptions {
  /** Called when user drags past dismiss threshold or flicks down */
  onDismiss: () => void;
  /** Optional expandable sheet support (e.g. medium <-> tall height on pull-up) */
  expandable?: boolean;
  onExpandChange?: (expanded: boolean) => void;
  /** Optional scroll container inside the sheet; downward drag activates when scrollTop <= 0 */
  getScrollEl?: () => HTMLElement | null | undefined;
  /** Optional backdrop whose dimming (`--nib-dim`) fades proportionally while dragging down */
  getBackdropEl?: () => HTMLElement | null | undefined;
  /** Disable dragging (e.g. fullscreen onboarding or busy state) */
  isDisabled?: () => boolean;
}

export interface BottomSheetDragBinding {
  onTouchStart: (e: TouchEvent) => void;
  onTouchMove: (e: TouchEvent) => void;
  onTouchEnd: (e: TouchEvent) => void;
  onTouchCancel: () => void;
}

/**
 * Native iOS UISheetPresentationController-style interactive drag controller.
 * - Dragging down tracks finger 1:1, fades backdrop, and dismisses on threshold/flick.
 * - Dragging up expands expandable sheets or applies subtle iOS rubber-band resistance.
 */
export function createBottomSheetDrag(
  getSheetEl: () => HTMLElement | null | undefined,
  opts: BottomSheetDragOptions,
): BottomSheetDragBinding {
  let tracking = false;
  let dragging = false;
  let fromHandle = false;
  let expanded = false;
  let startX = 0;
  let startY = 0;
  let lastY = 0;
  let lastTime = 0;
  let velocityY = 0;
  let currentOffset = 0;

  const resetVisuals = (animate: boolean) => {
    const shouldAnimate = animate && areAnimationsEnabled();
    const sheet = getSheetEl();
    const backdrop = opts.getBackdropEl?.();
    if (sheet) {
      sheet.style.transition = shouldAnimate
        ? "transform 280ms cubic-bezier(0.32, 0.72, 0, 1), height 280ms cubic-bezier(0.32, 0.72, 0, 1)"
        : "none";
      sheet.style.transform = "translate3d(0, 0, 0)";
    }
    if (backdrop) {
      backdrop.style.transition = shouldAnimate ? "background-color 280ms ease" : "none";
      backdrop.style.removeProperty("--nib-dim");
    }
  };

  return {
    onTouchStart(e: TouchEvent) {
      if (opts.isDisabled?.() || e.touches.length !== 1) return;
      const target = e.target as HTMLElement | null;
      fromHandle = Boolean(
        target?.closest(
          ".nib-ios-sheet-handle-zone, .nib-ios-sheet-handle, .nib-ios-sheet-header, .nib-settings-mobile-topbar, .nib-setup-header, .nib-setup-nav",
        ),
      );
      // Leave caret placement and text selection to the field
      if (target?.closest("input, textarea, select, [contenteditable='true']")) {
        tracking = false;
        return;
      }
      const scrollEl = opts.getScrollEl?.();
      const atTop = !scrollEl || scrollEl.scrollTop <= 1;
      if (!fromHandle && !atTop) {
        tracking = false;
        return;
      }
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      lastY = t.clientY;
      lastTime = performance.now();
      velocityY = 0;
      currentOffset = 0;
      tracking = true;
      dragging = false;
    },

    onTouchMove(e: TouchEvent) {
      if (!tracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;

      if (!dragging) {
        // Cancel if user is primarily scrolling horizontally
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
          tracking = false;
          return;
        }
        // Only activate drag from body when pulling DOWN (dy > 8) at scrollTop === 0.
        // From the handle/header bar, both UP and DOWN activate immediately!
        if (fromHandle) {
          if (Math.abs(dy) < 6) return;
        } else {
          if (dy < 8) {
            if (dy < -8) tracking = false;
            return;
          }
          const scrollEl = opts.getScrollEl?.();
          if (scrollEl && scrollEl.scrollTop > 1) {
            tracking = false;
            return;
          }
        }
        dragging = true;
        dismissKeyboard();
      }

      if (e.cancelable) e.preventDefault();

      const now = performance.now();
      const dt = Math.max(1, now - lastTime);
      velocityY = (t.clientY - lastY) / dt;
      lastY = t.clientY;
      lastTime = now;

      const sheet = getSheetEl();
      const backdrop = opts.getBackdropEl?.();
      if (!sheet) return;

      let offset = dy;
      if (dy < 0) {
        // Pulling UP: allow smooth travel for expandable sheets, rubber-band otherwise
        if (opts.expandable && !expanded) {
          offset = Math.max(-160, dy * 0.72);
        } else {
          offset = -Math.min(34, Math.pow(-dy, 0.65) * 1.35);
        }
      }
      currentOffset = offset;

      sheet.style.transition = "none";
      sheet.style.transform = `translate3d(0, ${offset}px, 0)`;

      if (backdrop && offset > 0) {
        const h = Math.max(260, sheet.offsetHeight || 400);
        const progress = Math.min(1, offset / h);
        backdrop.style.transition = "none";
        backdrop.style.setProperty("--nib-dim", String(1 - progress));
      }
    },

    onTouchEnd() {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;

      const sheet = getSheetEl();
      const backdrop = opts.getBackdropEl?.();
      const h = Math.max(260, sheet?.offsetHeight || 400);

      // Expand when pulled UP on expandable sheet
      if (opts.expandable && !expanded && (currentOffset < -46 || velocityY < -0.42)) {
        expanded = true;
        opts.onExpandChange?.(true);
        resetVisuals(true);
        return;
      }

      // Collapse from expanded -> medium when gently pulled down (fast flick still dismisses)
      if (
        opts.expandable &&
        expanded &&
        currentOffset > 54 &&
        currentOffset < Math.max(180, h * 0.42) &&
        velocityY < 0.75
      ) {
        expanded = false;
        opts.onExpandChange?.(false);
        resetVisuals(true);
        return;
      }

      // Dismiss when dragged down past threshold or flicked down
      if (currentOffset > Math.min(130, h * 0.28) || (currentOffset > 28 && velocityY > 0.45)) {
        const shouldAnimate = areAnimationsEnabled();
        if (sheet) {
          sheet.style.transition = shouldAnimate
            ? "transform 220ms cubic-bezier(0.32, 0.72, 0, 1)"
            : "none";
          sheet.style.transform = `translate3d(0, ${h + 40}px, 0)`;
        }
        if (backdrop) {
          backdrop.style.transition = shouldAnimate ? "background-color 200ms ease" : "none";
          backdrop.style.setProperty("--nib-dim", "0");
        }
        expanded = false;
        opts.onExpandChange?.(false);
        // The slide above replaces the exit animation from utils/presence.ts
        if (sheet) sheet.dataset.dragDismissed = "";
        opts.onDismiss();
        // Reopened before it unmounted: bring the same element back on screen
        window.setTimeout(() => {
          if (!sheet?.isConnected) return;
          delete sheet.dataset.dragDismissed;
          resetVisuals(true);
        }, 300);
        return;
      }

      resetVisuals(true);
    },

    onTouchCancel() {
      tracking = false;
      if (dragging) {
        dragging = false;
        resetVisuals(true);
      }
    },
  };
}
