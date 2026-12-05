import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { connectContainerActions } from "../../containers/actions";
import type { ContainerViewProps } from "../../containers/types";
import { t } from "../../i18n";
import { allowPlugin, confirmDialog, listPlugins, readPlugin, type PluginStatus } from "../../state/ipc";
import type { WindowStore } from "../../state/store";
import { pluginRegistry } from "../registry";
import type { NibCommand, NibContainerAction, NibContainerSetting } from "../types";
import { PERMISSIONS, createPluginApi } from "./api";
import { PluginFrame, themeValues, type FromPlugin } from "./frame";
import { ViewTree, type ViewNode } from "./ViewTree";

const CHANGE_DELAY_MS = 150;
const SETTING_TYPES = new Set(["toggle", "select", "number", "text", "list"]);

interface Running {
  frame: PluginFrame;
  webFrames: Set<PluginFrame>;
  stop: () => void;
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
    const views = new Map<string, (tree: ViewNode) => void>();
    const webFrames = new Set<PluginFrame>();

    const register: Record<string, (definition: Record<string, unknown>) => void> = {
      "commands.register": (raw) => {
        const own = name(raw.id);
        const command: NibCommand = {
          id: `${id}:${own}`,
          title: label(raw.title, own),
          category: manifest.name,
          keys: raw.keys as NibCommand["keys"],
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
          const [tree, setTree] = createSignal<ViewNode | null>(null);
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
            if (raw.surface === "web") {
              const web = new PluginFrame({
                manifest,
                code,
                role: "web",
                kind: own,
                parent: host!,
                onMessage: (message, reply) => receive(message, reply, true),
              });
              webFrames.add(web);
              onCleanup(() => {
                webFrames.delete(web);
                web.destroy();
              });
              return;
            }
            const viewId = `${kind}:${++viewCount}`;
            views.set(viewId, setTree);
            frame.send({ type: "openView", viewId, kind: own });
            const redraw = pluginRegistry.on("config:change", () =>
              frame.send({ type: "redrawView", viewId }),
            );
            onCleanup(() => {
              redraw();
              views.delete(viewId);
              frame.send({ type: "closeView", viewId });
            });
          });
          return (
            <div class={`nib-plugin-container is-${raw.surface}`} ref={host} tabIndex={-1}>
              {tree() && (
                <ViewTree
                  node={tree()!}
                  call={(callback, ...args) => frame.send({ type: "callback", id: callback, args })}
                />
              )}
            </div>
          );
        };

        disposers.push(
          pluginRegistry.registerContainer({
            kind,
            title: label(raw.title, own),
            description: label(raw.description, manifest.name),
            icon: typeof raw.icon === "string" ? maskIcon(raw.icon) : undefined,
            settings,
            actions,
            component: Surface,
          }),
        );
      },
    };

    const receive = (message: FromPlugin, reply: (message: object) => void, web = false) => {
      if (message.type === "view") return views.get(message.viewId)?.(object(message.tree));
      if (message.type === "failed" || message.type === "error") return fail(id, message.error);
      if (message.type !== "call") return;
      const registration = Object.hasOwn(register, message.method) ? register[message.method] : null;
      void (async () => {
        // A container's own frame runs the same code; what it registers is known already
        if (registration) return web ? undefined : registration(object(message.args[0]));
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

    const frame = new PluginFrame({ manifest, code, role: "main", parent: document.body, onMessage: receive });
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

  const setAllowed = async (plugin: PluginStatus, on: boolean) => {
    const vault = store.rootDir();
    if (!vault || !plugin.manifest) return;
    if (on) {
      const { name: title, permissions } = plugin.manifest;
      const rights = permissions.map((p) => `• ${t(PERMISSIONS[p] ?? p)}`).join("\n");
      const question = t("Allow “{name}” on this device?", { name: title });
      const ok = await confirmDialog(
        rights ? `${question}\n\n${t("It can:")}\n${rights}` : question,
        t("Allow"),
      );
      if (!ok) return;
    }
    stop(plugin.id);
    fail(plugin.id, null);
    await allowPlugin(vault, plugin.id, on ? plugin.hash : null);
    await refresh();
  };

  createEffect(
    on(
      () => store.rootDir(),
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

  return { plugins, failures, refresh, setAllowed };
}

export type PluginManager = ReturnType<typeof createPluginManager>;
