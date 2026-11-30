import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "katex/dist/katex.min.css";
import { render } from "solid-js/web";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/editor.css";
import { App } from "./App";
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

  const syncViewportMetrics = () => {
    const vv = window.visualViewport;
    const h = vv ? Math.round(vv.height) : window.innerHeight;
    document.documentElement.style.setProperty("--nib-vh", `${h}px`);

    const isMobile =
      document.documentElement.dataset.platform === "mobile" || window.innerWidth <= 580;
    const heightDiff = vv ? window.innerHeight - vv.height : 0;
    const keyboardOpen = isMobile && heightDiff > 120;
    document.body.classList.toggle("nib-keyboard-open", keyboardOpen);

    if (isMobile && window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
  };

  syncViewportMetrics();
  window.visualViewport?.addEventListener("resize", syncViewportMetrics);
  window.visualViewport?.addEventListener("scroll", syncViewportMetrics);
  window.addEventListener("resize", syncViewportMetrics);
}

const root = document.getElementById("root");
if (root) {
  render(() => <App />, root);
}
