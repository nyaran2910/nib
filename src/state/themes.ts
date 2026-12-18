import { invoke } from "@tauri-apps/api/core";
import type { AppConfig } from "./ipc";

type Palette = Record<string, string>;
type Theme = { name: string; light?: Palette; dark?: Palette };
const builtins: Record<string, Theme> = {
  "kanagawa-wave": { name: "Kanagawa Wave", dark: {
    bg: "#1f1f28", "sidebar-bg": "#16161d", "bg-elevated": "#2a2a37",
    text: "#dcd7ba", "text-secondary": "#c8c093", "text-tertiary": "#99998a",
    accent: "#7e9cd8", cursor: "#c8c093", selection: "#2d4f67", "code-bg": "#16161d",
    "syn-keyword": "#957fb8", "syn-string": "#98bb6c", "syn-comment": "#929285",
    "syn-number": "#d27e99", "syn-type": "#7aa89f", "syn-fn": "#7e9cd8", "syn-meta": "#e6c384",
  }},
  "github-dark": { name: "GitHub Dark", dark: {
    bg: "#0d1117", "sidebar-bg": "#010409", "bg-elevated": "#161b22",
    text: "#e6edf3", "text-secondary": "#b1bac4", "text-tertiary": "#9198a1",
    accent: "#58a6ff", cursor: "#58a6ff", selection: "#264f78", "code-bg": "#161b22",
    "syn-keyword": "#ff7b72", "syn-string": "#a5d6ff", "syn-comment": "#8b949e",
    "syn-number": "#79c0ff", "syn-type": "#ffa657", "syn-fn": "#d2a8ff", "syn-meta": "#7ee787",
  }},
};

export async function themes() {
  const custom = await invoke<Record<string, Theme>>("custom_themes").catch(() => ({}));
  return Object.fromEntries(Object.entries({ ...custom, ...builtins }).filter(([id,v]) => id !== "default" &&
    typeof v?.name === "string" && (v.dark || v.light)));
}

let generation = 0;
export async function applyPalettes(cfg: AppConfig["appearance"]) {
  const revision = ++generation;
  const all = await themes();
  if (revision !== generation) return;
  let style = document.querySelector<HTMLStyleElement>("#nib-palettes");
  if (!style) {
    style = document.createElement("style");
    style.id = "nib-palettes";
    document.head.append(style);
  }
  style.textContent = (["light", "dark"] as const).map(mode => {
    const palette = all[mode === "dark" ? cfg.dark_theme : cfg.light_theme]?.[mode];
    if (!palette) return "";
    const values = Object.entries(palette)
      .filter(([k,v]) => /^[a-z][a-z0-9-]*$/.test(k) && typeof v === "string" && /^#(?:[\da-f]{6}|[\da-f]{8})$/i.test(v))
      .map(([k,v]) => "--nib-" + k + ":" + v + ";").join("");
    const css = "--nib-sidebar-active-text:var(--nib-text);--nib-glass-bg:color-mix(in srgb,var(--nib-bg) 90%,transparent);--nib-cursor-block:var(--nib-cursor);" + values;
    return ':root:root:root[data-theme="' + mode + '"]{' + css + '}@media(prefers-color-scheme:' + mode + '){:root:root:root:not([data-theme]){' + css + '}}';
  }).join("");
}
