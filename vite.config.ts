import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import solidPlugin from "vite-plugin-solid";

const host = process.env.TAURI_DEV_HOST;

/** `file.js?csp-hash` is the file's hash as a content security policy names it. */
const cspHash: Plugin = {
  name: "csp-hash",
  enforce: "pre",
  load(id) {
    if (!id.endsWith("?csp-hash")) return;
    const file = id.slice(0, -"?csp-hash".length);
    this.addWatchFile(file);
    const hash = createHash("sha256").update(readFileSync(file)).digest("base64");
    return `export default "sha256-${hash}"`;
  },
};

export default defineConfig({
  plugins: [solidPlugin(), cspHash],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari16",
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
