import { isWindowsPlatform } from "./platform";

export function isMobileUI(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.dataset.platform === "mobile") return true;
  if (typeof window !== "undefined" && window.innerWidth <= 580) return true;
  return false;
}

export function areAnimationsEnabled(): boolean {
  if (typeof document === "undefined") return true;
  if (document.documentElement.dataset.animations === "off") return false;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return false;
  }
  return true;
}

export function detectInitialMobilePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  // A Windows touchscreen still uses desktop chrome.
  if (isWindowsPlatform()) return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  // iPadOS / iOS WKWebView may report MacIntel with multi-touch points
  if (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) return true;
  if (
    typeof window !== "undefined" &&
    navigator.maxTouchPoints > 0 &&
    window.matchMedia?.("(pointer: coarse)").matches &&
    Math.min(window.innerWidth, window.innerHeight) <= 900
  ) {
    return true;
  }
  return false;
}

export interface LongPressHandlers {
  onTouchStart: (e: TouchEvent) => void;
  onTouchMove: (e: TouchEvent) => void;
  onTouchEnd: () => void;
  onTouchCancel: () => void;
  wasLongPress: () => boolean;
}

/**
 * Touch long-press recognizer (450ms hold, cancels if finger moves > 10px).
 * Triggers `onTrigger(clientX, clientY)` cleanly for iOS Action Sheets.
 */
export function createLongPress(
  onTrigger: (x: number, y: number, e: TouchEvent) => void,
  delayMs = 450,
): LongPressHandlers {
  let timer: number | undefined;
  let startX = 0;
  let startY = 0;
  let triggered = false;

  const cancel = () => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  };

  return {
    onTouchStart(e: TouchEvent) {
      triggered = false;
      if (e.touches.length !== 1) {
        cancel();
        return;
      }
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      cancel();
      timer = window.setTimeout(() => {
        timer = undefined;
        triggered = true;
        onTrigger(startX, startY, e);
      }, delayMs);
    },
    onTouchMove(e: TouchEvent) {
      if (timer === undefined || e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > 10) {
        cancel();
      }
    },
    onTouchEnd() {
      cancel();
    },
    onTouchCancel() {
      cancel();
      triggered = false;
    },
    wasLongPress() {
      if (!triggered) return false;
      triggered = false;
      return true;
    },
  };
}
