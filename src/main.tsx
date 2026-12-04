import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import { render } from "solid-js/web";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/editor.css";
import "./styles/mobile.css";
import { App } from "./App";
import { initKeyboardTracking } from "./utils/keyboard";
import { detectInitialMobilePlatform } from "./utils/longPress";

if (typeof window !== "undefined") {
  // Tag platform before first paint so narrow macOS windows (640-768px) stay desktop
  // while iPhone/iPad/mobile immediately render native mobile chrome.
  if (!document.documentElement.dataset.platform) {
    document.documentElement.dataset.platform = detectInitialMobilePlatform()
      ? "mobile"
      : "desktop";
  }

  // Disable WKWebView pinch-zoom on mobile while preserving normal taps (touch-action: manipulation handles double-tap zoom)
  const preventZoom = (e: Event) => {
    e.preventDefault();
  };
  document.addEventListener("gesturestart", preventZoom, { passive: false });
  document.addEventListener("gesturechange", preventZoom, { passive: false });
  document.addEventListener("gestureend", preventZoom, { passive: false });

  initKeyboardTracking();
}

const root = document.getElementById("root");
if (root) {
  render(() => <App />, root);
}
