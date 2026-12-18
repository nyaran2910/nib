import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, Trash2 } from "lucide-solid";
import { For, Show, onMount, createSignal } from "solid-js";
import { t } from "../../i18n";
import type { PluginManifest, PluginStatus } from "../../state/ipc";
import { PERMISSIONS, manifestText } from "./api";
import type { PluginManager } from "./manager";

const summary = (manifest: PluginManifest): string =>
  [
    manifestText(manifest, "description"),
    manifest.permissions.map((p) => t(PERMISSIONS[p] ?? p)).join(" · "),
  ]
    .filter(Boolean)
    .join(" — ");

function PluginRow(props: { manager: PluginManager; plugin: PluginStatus }) {
  const title = () =>
    props.plugin.manifest ? manifestText(props.plugin.manifest, "name") : props.plugin.id;
  const note = () => {
    const { plugin, manager } = props;
    const problem = plugin.error ?? manager.failures()[plugin.id];
    if (problem) return problem;
    if (plugin.status === "changed") return t("Changed since you allowed it. Turn on to allow it again");
    return plugin.manifest ? summary(plugin.manifest) : "";
  };
  return (
    <div data-setting-row class="nib-setting-row nib-plugin-row">
      <div class="nib-plugin-info">
        <span>{title()}</span>
        <span class="nib-plugin-note">{note()}</span>
      </div>
      <div class="nib-plugin-controls">
        <Show when={props.plugin.outdated}>
          <button
            type="button"
            class="nib-secondary-btn"
            onClick={() => void props.manager.addIncluded(props.plugin.id)}
          >
            {t("Update")}
          </button>
        </Show>
        <Show when={props.plugin.status !== "on"}>
          <button
            type="button"
            class="nib-plugin-remove"
            aria-label={t("Delete “{name}”", { name: title() })}
            onClick={() => void props.manager.remove(props.plugin)}
          >
            <Trash2 size={15} />
          </button>
        </Show>
        <input
          type="checkbox"
          aria-label={title()}
          disabled={!props.plugin.manifest}
          checked={props.plugin.status === "on"}
          onChange={(e) => {
            const box = e.currentTarget;
            const { id } = props.plugin;
            void props.manager.setAllowed(props.plugin, box.checked).finally(() => {
              // Cancelled: show what is really the case
              box.checked = props.manager.plugins().find((p) => p.id === id)?.status === "on";
            });
          }}
        />
      </div>
    </div>
  );
}

export function PluginSettings(props: { manager: PluginManager }) {
  type Entry = { manifest: PluginManifest; sha256: string };
  const [entries, setEntries] = createSignal<Entry[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [query, setQuery] = createSignal("");
  const browse = async (entry?: Entry) => {
    if (loading()) return;
    setLoading(true);
    setError("");
    try {
      if (entry) {
        const rootPath = props.manager.rootDir();
        if (!rootPath) return;
        await invoke("install_community_plugin", { rootPath, id: entry.manifest.id, sha256: entry.sha256 });
        await props.manager.refresh();
      } else {
        setEntries(await invoke<Entry[]>("community_plugins"));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };
  onMount(() => void props.manager.refresh());
  const notAdded = () =>
    props.manager
      .included()
      .filter((manifest) => !props.manager.plugins().some((p) => p.id === manifest.id));
  return (
    <section class="nib-settings-section">
      <For each={props.manager.plugins()}>
        {(plugin) => <PluginRow manager={props.manager} plugin={plugin} />}
      </For>
      <Show when={notAdded().length > 0}>
        <div class="nib-plugin-heading">{t("Comes with Nib")}</div>
        <For each={notAdded()}>
          {(manifest) => (
            <div data-setting-row class="nib-setting-row nib-plugin-row">
              <div class="nib-plugin-info">
                <span>{manifestText(manifest, "name")}</span>
                <span class="nib-plugin-note">{summary(manifest)}</span>
              </div>
              <button
                type="button"
                class="nib-secondary-btn"
                aria-label={t("Add “{name}”", { name: manifestText(manifest, "name") })}
                onClick={() => void props.manager.addIncluded(manifest.id)}
              >
                {t("Add")}
              </button>
            </div>
          )}
        </For>
      </Show>
      <div class="nib-setting-row">
        <span>{t("Community plugins")}</span>
        <button type="button" class="nib-secondary-btn" disabled={loading()} onClick={() => void browse()}>
          {loading() ? "…" : t("Browse plugins")}
        </button>
      </div>
      <Show when={error()}><div class="nib-plugin-note">{error()}</div></Show>
      <Show when={entries().length}>
        <input class="nib-input" type="search" placeholder={t("Search plugins")} onInput={e => setQuery(e.currentTarget.value)} />
        <For each={entries().filter(({manifest: m}) =>
          [m.id, m.name, m.author, summary(m)].join(" ").toLowerCase().includes(query().trim().toLowerCase()))}>
          {entry => (
            <div data-setting-row class="nib-setting-row nib-plugin-row">
              <div class="nib-plugin-info">
                <span>{manifestText(entry.manifest, "name")} · {entry.manifest.version}</span>
                <span class="nib-plugin-note">{entry.manifest.author} · {summary(entry.manifest)}</span>
              </div>
              <Show when={!props.manager.plugins().some(p => p.id === entry.manifest.id)} fallback={<span>{t("Installed")}</span>}>
                <button type="button" class="nib-secondary-btn" disabled={loading() || !props.manager.rootDir()} onClick={() => void browse(entry)}>
                  {t("Add")}
                </button>
              </Show>
            </div>
          )}
        </For>
      </Show>
      <div class="nib-plugin-footer">
        <span class="nib-setting-hint">{t("Your own go into .nib/plugins in your vault")}</span>
        <button type="button" class="nib-secondary-btn" onClick={() => void props.manager.refresh()}>
          <RefreshCw size={13} />
          <span>{t("Look again")}</span>
        </button>
      </div>
    </section>
  );
}
