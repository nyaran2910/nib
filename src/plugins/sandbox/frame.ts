import runtimeHash from "./runtime.js?csp-hash";
import runtime from "./runtime.js?raw";
import type { PluginManifest } from "../../state/ipc";

export type FromPlugin =
  | { type: "call"; id: number; method: string; args: unknown[] }
  | { type: "view"; viewId: string; tree: unknown }
  | { type: "size"; viewId: string; height: number }
  | { type: "ready" }
  | { type: "failed" | "error"; error: string };

/** A container, or a code block in a note, that a plugin draws */
export interface SurfaceTarget {
  viewId: string;
  kind?: string;
  lang?: string;
  block?: object;
}

export interface PluginFrameOptions {
  manifest: PluginManifest;
  code: string;
  language: string;
  /** What the frame is the screen of. The plugin's main frame has none: it runs commands and views */
  target?: SurfaceTarget;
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
function page(network: boolean, style: string): string {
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
<style>body{margin:0;background:transparent;color:var(--nib-text);font:14px/1.5 var(--nib-font-sans)}${style}</style>
</head><body><script>${runtime}</script></body></html>`;
}

export class PluginFrame {
  private frame!: HTMLIFrameElement;
  private channel!: MessageChannel;

  constructor(private options: PluginFrameOptions) {
    this.open();
    options.parent.append(this.frame);
  }

  private open(): void {
    const { manifest, code, language, target, parent, onMessage } = this.options;
    const frame = document.createElement("iframe");
    const channel = new MessageChannel();
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = manifest.name;
    frame.className = `nib-plugin-frame is-${target ? "web" : "main"}`;
    channel.port1.onmessage = ({ data }) => onMessage(data as FromPlugin, (m) => this.send(m));
    frame.srcdoc = page(
      manifest.permissions.includes("network"),
      // A block is as tall as what is in it
      target?.lang ? "body{display:flow-root}" : "html,body{height:100%}",
    );
    let loaded = false;
    frame.addEventListener("load", () => {
      if (loaded) return target && this.reopen();
      loaded = true;
      const fontSize = target?.lang ? getComputedStyle(parent).fontSize : undefined;
      frame.contentWindow?.postMessage(
        { code, language, target, fontSize, theme: themeValues() },
        "*",
        [channel.port2],
      );
    });
    this.frame = frame;
    this.channel = channel;
  }

  /** Browsers load a frame again from nothing when the editor moves it, so it has to start over. */
  private reopen(): void {
    const { frame, channel } = this;
    channel.port1.close();
    this.open();
    this.frame.style.height = frame.style.height;
    frame.replaceWith(this.frame);
  }

  send(message: object): void {
    this.channel.port1.postMessage(message);
  }

  setHeight(height: number): void {
    this.frame.style.height = `${height}px`;
  }

  destroy(): void {
    this.channel.port1.close();
    this.frame.remove();
  }
}
