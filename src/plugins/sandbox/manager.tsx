import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { connectContainerActions } from "../../containers/actions";
import type { ContainerViewProps } from "../../containers/types";
import { language, t } from "../../i18n";
import {
  addIncludedPlugin,
  allowPlugin,
  confirmDialog,
  listIncludedPlugins,
  listPlugins,
  readPlugin,
  removePlugin,
  type PluginManifest,
  type PluginStatus,
} from "../../state/ipc";
import type { WindowStore } from "../../state/store";
import { pluginRegistry } from "../registry";
import type { NibBlock, NibCommand, NibContainerAction, NibContainerSetting } from "../types";
import { PERMISSIONS, createPluginApi, manifestText, readPropertyValues } from "./api";
import { PluginFrame, themeValues, type FromPlugin, type SurfaceTarget } from "./frame";
import { mountView } from "./ViewTree";

const CHANGE_DELAY_MS = 150;
const BLOCK_HEIGHT = { min: 24, max: 4000 };
const SETTING_TYPES = new Set(["toggle", "select", "number", "text", "list"]);

interface Running {
  frame: PluginFrame;
  webFrames: Set<PluginFrame>;
  stop: () => void;
}

/** One place on screen where a plugin draws */
interface Surface {
  draw?: (tree: unknown) => void;
  resize?: (height: number) => void;
  /** Replaces the text of the code block it stands for */
  write?: (text: string) => void;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const name = (value: unknown): string => {
  if (typeof value !== "string" || !/^[\w-]{1,64}$/.test(value)) {
    throw new Error(`Not a valid ID: ${String(value)}`);
  }
  return value;
};
const label = (value: unknown, fallback: string): string =>
  typeof value === "string" && value ? value.slice(0, 120) : fallback;

/** A plugin's icon as a mask: drawn in the text colour, and never as live markup in Nib's page. */
const maskIcon = (svg: string) => (props: { size?: number }) => {
  const image = `url("data:image/svg+xml,${encodeURIComponent(svg)}") center / contain no-repeat`;
  return (
    <span
      class="nib-mask-icon"
      style={{
        width: `${props.size ?? 16}px`,
        height: `${props.size ?? 16}px`,
        "-webkit-mask": image,
        mask: image,
      }}
    />
  );
};

/** Finds the open vault's plugins and runs the ones allowed on this device. */
export function createPluginManager(store: WindowStore) {
  const [plugins, setPlugins] = createSignal<PluginStatus[]>([]);
  const [included, setIncluded] = createSignal<PluginManifest[]>([]);
  const [failures, setFailures] = createSignal<Record<string, string>>({});
  const running = new Map<string, Running>();
  let viewCount = 0;

  const fail = (id: string, error: string | null) =>
    setFailures((prev) => {
      const next = { ...prev };
      if (error) next[id] = error;
      else delete next[id];
      return next;
    });

  const stop = (id: string) => {
    running.get(id)?.stop();
    running.delete(id);
  };

  const start = async (plugin: PluginStatus, vault: string) => {
    const { id, manifest } = plugin;
    if (!manifest) return;
    const code = await readPlugin(vault, id);
    if (store.rootDir() !== vault || running.has(id)) return;
    fail(id, null);

    const api = createPluginApi(store, manifest, vault);
    const disposers: Array<() => void> = [];
    const surfaces = new Map<string, Surface>();
    const webFrames = new Set<PluginFrame>();

    /** Lets the plugin draw in an element: by describing it, or with a frame of its own. */
    const openSurface = (
      parent: HTMLElement,
      how: unknown,
      target: Omit<SurfaceTarget, "viewId">,
      surface: Surface & { ready?: () => void } = {},
    ) => {
      const viewId = `${id}:${++viewCount}`;
      if (how === "web") {
        const web = new PluginFrame({
          manifest,
          code,
          language: language(),
          target: { viewId, ...target },
          parent,
          onMessage: (message, reply) => receive(message, reply, true),
        });
        webFrames.add(web);
        surfaces.set(viewId, {
          ...surface,
          resize: (height) => {
            if (!target.lang) return;
            web.setHeight(Math.min(BLOCK_HEIGHT.max, Math.max(BLOCK_HEIGHT.min, Math.ceil(height))));
            surface.ready?.();
          },
        });
        return {
          redraw: () => {},
          close: () => {
            webFrames.delete(web);
            surfaces.delete(viewId);
            web.destroy();
          },
        };
      }
      const view = mountView(parent, (callback, ...args) =>
        frame.send({ type: "callback", id: callback, args }),
      );
      surfaces.set(viewId, {
        ...surface,
        draw: (tree) => {
          view.draw(tree);
          surface.ready?.();
        },
      });
      frame.send({ type: "openView", viewId, ...target });
      return {
        redraw: (block?: object) => frame.send({ type: "redrawView", viewId, block }),
        close: () => {
          surfaces.delete(viewId);
          frame.send({ type: "closeView", viewId });
          view.dispose();
        },
      };
    };

    /** What a plugin learns about its block. Where the note is counts as reading notes. */
    const describeBlock = ({ text, path }: NibBlock) => ({
      text,
      properties: readPropertyValues(text),
      path:
        path && manifest.permissions.includes("notes:read") ? store.toRelativePath(path) : null,
    });

    const register: Record<string, (definition: Record<string, unknown>) => void> = {
      "commands.register": (raw) => {
        const own = name(raw.id);
        const command: NibCommand = {
          id: `${id}:${own}`,
          title: label(raw.title, own),
          category: manifestText(manifest, "name"),
          keys: raw.keys as NibCommand["keys"],
          scope: typeof raw.scope === "string" ? raw.scope : undefined,
          when: typeof raw.when === "string" ? raw.when : undefined,
          run: () => frame.send({ type: "run", id: own }),
        };
        disposers.push(pluginRegistry.registerCommand(command));
      },
      "containers.register": (raw) => {
        const own = name(raw.kind);
        const kind = `${id}:${own}`;
        const actions = (Array.isArray(raw.actions) ? raw.actions : []).map(
          (item): NibContainerAction => {
            const action = object(item);
            const actionId = name(action.id);
            return {
              id: actionId,
              title: label(action.title, actionId),
              keys: action.keys as NibContainerAction["keys"],
            };
          },
        );
        const settings = (Array.isArray(raw.settings) ? raw.settings : []).filter((item) => {
          const field = object(item);
          return SETTING_TYPES.has(String(field.type)) && name(field.key);
        }) as NibContainerSetting[];

        const Surface = (props: ContainerViewProps) => {
          let host: HTMLDivElement | undefined;
          onCleanup(
            connectContainerActions(
              kind,
              props.paneId,
              Object.fromEntries(
                actions.map((action) => [
                  action.id,
                  () => frame.send({ type: "action", kind: own, id: action.id }),
                ]),
              ),
            ),
          );
          onMount(() => {
            const surface = openSurface(host!, raw.surface, { kind: own });
            onCleanup(pluginRegistry.on("config:change", () => surface.redraw()));
            onCleanup(surface.close);
          });
          return <div class={`nib-plugin-container is-${raw.surface}`} ref={host} tabIndex={-1} />;
        };

        disposers.push(
          pluginRegistry.registerContainer({
            kind,
            title: label(raw.title, own),
            description: label(raw.description, manifestText(manifest, "name")),
            icon: typeof raw.icon === "string" ? maskIcon(raw.icon) : undefined,
            settings,
            actions,
            component: Surface,
          }),
        );
      },
      "blocks.register": (raw) => {
        const lang = name(raw.lang).toLowerCase();
        if (LanguageDescription.matchLanguageName(languages, lang, false)) {
          throw new Error(`"${lang}" is a language of its own and stays code`);
        }
        disposers.push(
          pluginRegistry.registerBlock({
            lang,
            mount: (el, { write, ready, ...first }) => {
              const block = describeBlock(first);
              const open = () => openSurface(el, raw.surface, { lang, block }, surface);
              const surface: Surface & { ready: () => void } = {
                ready,
                write: (next) => {
                  const before = block.text;
                  const text = next.replace(/\r\n?/g, "\n");
                  // Known before the note changes, so that a frame does not start over for its own words
                  Object.assign(block, describeBlock({ text, path: first.path }));
                  try {
                    write(text);
                  } catch (error) {
                    Object.assign(block, describeBlock({ text: before, path: first.path }));
                    throw error;
                  }
                },
              };
              let current = open();
              return {
                update: (next) => {
                  const same = next.text === block.text;
                  first.path = next.path;
                  Object.assign(block, describeBlock(next));
                  if (raw.surface !== "web") return current.redraw(block);
                  if (same) return;
                  current.close();
                  current = open();
                },
                destroy: () => current.close(),
              };
            },
          }),
        );
      },
    };

    const receive = (message: FromPlugin, reply: (message: object) => void, web = false) => {
      if (message.type === "view") return surfaces.get(message.viewId)?.draw?.(message.tree);
      if (message.type === "size") return surfaces.get(message.viewId)?.resize?.(Number(message.height) || 0);
      if (message.type === "failed" || message.type === "error") return fail(id, message.error);
      if (message.type !== "call") return;
      const registration = Object.hasOwn(register, message.method) ? register[message.method] : null;
      void (async () => {
        // A container's own frame runs the same code; what it registers is known already
        if (registration) return web ? undefined : registration(object(message.args[0]));
        if (message.method === "blocks.write") {
          const [viewId, text] = message.args;
          const write = surfaces.get(String(viewId))?.write;
          if (!write) throw new Error("The block is no longer on screen");
          return write(String(text));
        }
        return api(message.method, message.args);
      })().then(
        (value) => reply({ type: "result", id: message.id, value }),
        (error: unknown) =>
          reply({
            type: "result",
            id: message.id,
            error: error instanceof Error ? error.message : String(error),
          }),
      );
    };

    const frame = new PluginFrame({
      manifest,
      code,
      language: language(),
      parent: document.body,
      onMessage: receive,
    });
    running.set(id, {
      frame,
      webFrames,
      stop: () => {
        disposers.reverse().forEach((dispose) => dispose());
        frame.destroy();
      },
    });
  };

  /** Looks at the vault again: starts what is allowed, stops what no longer is. */
  const refresh = async () => {
    const vault = store.rootDir();
    const found = vault ? await listPlugins(vault).catch(() => []) : [];
    if (store.rootDir() !== vault) return;
    setPlugins(found);
    const allowed = new Set(found.filter((p) => p.status === "on").map((p) => p.id));
    for (const id of [...running.keys()]) if (!allowed.has(id)) stop(id);
    for (const plugin of found) {
      if (!allowed.has(plugin.id) || running.has(plugin.id) || !vault) continue;
      await start(plugin, vault).catch((error) => fail(plugin.id, String(error)));
    }
  };

  const confirmAllow = (manifest: PluginManifest): Promise<boolean> => {
    const rights = manifest.permissions.map((p) => `• ${t(PERMISSIONS[p] ?? p)}`).join("\n");
    const question = t("Allow “{name}” on this device?", { name: manifestText(manifest, "name") });
    return confirmDialog(rights ? `${question}\n\n${t("It can:")}\n${rights}` : question, t("Allow"));
  };

  /** Starts the plugin as it is now in the vault, or stops it with `hash` null. */
  const allow = async (vault: string, id: string, hash: string | null) => {
    stop(id);
    fail(id, null);
    await allowPlugin(vault, id, hash);
    await refresh();
  };

  const setAllowed = async (plugin: PluginStatus, on: boolean) => {
    const vault = store.rootDir();
    if (!vault || !plugin.manifest) return;
    if (on && !(await confirmAllow(plugin.manifest))) return;
    await allow(vault, plugin.id, on ? plugin.hash : null);
  };

  /** Adds a plugin that comes with Nib, or brings the one in the vault up to date. */
  const addIncluded = async (id: string) => {
    const vault = store.rootDir();
    const manifest = included().find((p) => p.id === id);
    if (!vault || !manifest) return;
    const before = plugins().find((p) => p.id === id);
    const knownRights = before?.status === "on" ? (before.manifest?.permissions ?? []) : null;
    const asksMore = !knownRights || manifest.permissions.some((p) => !knownRights.includes(p));
    if (asksMore && !(await confirmAllow(manifest))) return;
    try {
      await addIncludedPlugin(vault, id);
      const added = (await listPlugins(vault)).find((p) => p.id === id);
      if (added?.manifest) await allow(vault, id, added.hash);
    } catch (error) {
      store.showToast(String(error));
    }
  };

  const remove = async (plugin: PluginStatus) => {
    const vault = store.rootDir();
    const name = plugin.manifest ? manifestText(plugin.manifest, "name") : plugin.id;
    const question = t("Delete “{name}” and what it has stored?", { name });
    if (!vault || !(await confirmDialog(question, t("Delete")))) return;
    try {
      await removePlugin(vault, plugin.id);
    } catch (error) {
      store.showToast(String(error));
    }
    await allow(vault, plugin.id, null);
  };

  void listIncludedPlugins().then(setIncluded, () => {});

  createEffect(
    on(
      // Plugins learn the language when they start
      () => [store.rootDir(), language()],
      () => {
        for (const id of [...running.keys()]) stop(id);
        setFailures({});
        void refresh();
      },
    ),
  );

  // Plugins hear once that something changed, not once per file
  let changeTimer: number | undefined;
  const announce = () => {
    window.clearTimeout(changeTimer);
    changeTimer = window.setTimeout(() => {
      for (const { frame, webFrames } of running.values()) {
        for (const target of [frame, ...webFrames]) target.send({ type: "changed" });
      }
    }, CHANGE_DELAY_MS);
  };
  onCleanup(pluginRegistry.on("notes:change", announce));
  createEffect(on(() => store.activeFilePath(), announce, { defer: true }));

  const updateTheme = () =>
    requestAnimationFrame(() => {
      const values = themeValues();
      for (const { frame, webFrames } of running.values()) {
        for (const target of [frame, ...webFrames]) target.send({ type: "theme", values });
      }
    });
  onCleanup(pluginRegistry.on("config:change", updateTheme));
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", updateTheme);
  onCleanup(() => {
    dark.removeEventListener("change", updateTheme);
    window.clearTimeout(changeTimer);
    for (const id of [...running.keys()]) stop(id);
  });

  return { rootDir: store.rootDir, plugins, included, failures, refresh, setAllowed, addIncluded, remove };
}

export type PluginManager = ReturnType<typeof createPluginManager>;
