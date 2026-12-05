import runtimeHash from "./runtime.js?csp-hash";
import runtime from "./runtime.js?raw";
import type { PluginManifest } from "../../state/ipc";

export type FromPlugin =
  | { type: "call"; id: number; method: string; args: unknown[] }
  | { type: "view"; viewId: string; tree: unknown }
  | { type: "ready" }
  | { type: "failed" | "error"; error: string };

export interface PluginFrameOptions {
  manifest: PluginManifest;
  code: string;
  /** "main" runs commands and draws views; "web" is one visible container drawing itself */
  role: "main" | "web";
  kind?: string;
  parent: HTMLElement;
  onMessage: (message: FromPlugin, reply: (message: object) => void) => void;
}

const THEME = [
  "--nib-bg",
  "--nib-sidebar-bg",
  "--nib-bg-elevated",
  "--nib-surface-control",
  "--nib-border",
  "--nib-border-strong",
  "--nib-text",
  "--nib-text-secondary",
  "--nib-text-tertiary",
  "--nib-font-sans",
  "--nib-font-mono",
];

export function themeValues(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(THEME.map((name) => [name, style.getPropertyValue(name).trim()]));
}

/**
 * The walls around a plugin. `sandbox` without `allow-same-origin` gives it an origin of its own, so
 * it cannot touch Nib's page; the policy keeps it off the network unless the user allowed that. The
 * `frame-src` rule in index.html keeps it from leaving for another address.
 */
function page(network: boolean): string {
  const policy = [
    "default-src 'none'",
    // Only the runtime may be inline, so that no frame can be made inside that has not run it
    `script-src '${runtimeHash}' 'unsafe-eval' blob:`,
    "style-src 'unsafe-inline'",
    "worker-src blob:",
    `img-src data: blob:${network ? " https:" : ""}`,
    "font-src data:",
    "media-src data: blob:",
    `connect-src ${network ? "https:" : "'none'"}`,
    "form-action 'none'",
  ].join("; ");
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{height:100%;margin:0;background:transparent;color:var(--nib-text);font:14px/1.5 var(--nib-font-sans)}</style>
</head><body><script>${runtime}</script></body></html>`;
}

export class PluginFrame {
  private frame = document.createElement("iframe");
  private channel = new MessageChannel();

  constructor(options: PluginFrameOptions) {
    const { manifest, code, role, kind } = options;
    const { frame, channel } = this;
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = manifest.name;
    frame.className = `nib-plugin-frame is-${role}`;
    channel.port1.onmessage = ({ data }) => options.onMessage(data as FromPlugin, (m) => this.send(m));
    frame.srcdoc = page(manifest.permissions.includes("network"));
    frame.addEventListener(
      "load",
      () =>
        frame.contentWindow?.postMessage({ code, role, kind, theme: themeValues() }, "*", [
          channel.port2,
        ]),
      { once: true },
    );
    options.parent.append(frame);
  }

  send(message: object): void {
    this.channel.port1.postMessage(message);
  }

  destroy(): void {
    this.channel.port1.close();
    this.frame.remove();
  }
}
