import { RefreshCw } from "lucide-solid";
import { For, Show, onMount } from "solid-js";
import { t } from "../../i18n";
import { PERMISSIONS } from "./api";
import type { PluginManager } from "./manager";

export function PluginSettings(props: { manager: PluginManager }) {
  onMount(() => void props.manager.refresh());
  return (
    <section class="nib-settings-section">
      <Show
        when={props.manager.plugins().length > 0}
        fallback={<div class="nib-setting-hint">{t("Put plugins in .nib/plugins in your vault")}</div>}
      >
        <For each={props.manager.plugins()}>
          {(plugin) => (
            <div data-setting-row class="nib-setting-row nib-plugin-row">
              <div class="nib-plugin-info">
                <span>{plugin.manifest?.name ?? plugin.id}</span>
                <span class="nib-plugin-note">
                  {plugin.error ??
                    props.manager.failures()[plugin.id] ??
                    (plugin.status === "changed"
                      ? t("Changed since you allowed it. Turn on to allow it again")
                      : [
                          plugin.manifest?.description,
                          plugin.manifest?.permissions.map((p) => t(PERMISSIONS[p] ?? p)).join(" · "),
                        ]
                          .filter(Boolean)
                          .join(" — "))}
                </span>
              </div>
              <input
                type="checkbox"
                aria-label={plugin.manifest?.name ?? plugin.id}
                disabled={!plugin.manifest}
                checked={plugin.status === "on"}
                onChange={(e) => {
                  const box = e.currentTarget;
                  void props.manager.setAllowed(plugin, box.checked).finally(() => {
                    // Cancelled: show what is really the case
                    box.checked =
                      props.manager.plugins().find((p) => p.id === plugin.id)?.status === "on";
                  });
                }}
              />
            </div>
          )}
        </For>
      </Show>
      <button
        type="button"
        class="nib-secondary-btn nib-plugin-refresh"
        onClick={() => void props.manager.refresh()}
      >
        <RefreshCw size={13} />
        <span>{t("Look again")}</span>
      </button>
    </section>
  );
}
