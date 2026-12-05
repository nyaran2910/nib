import { ChevronDown, ChevronUp, X } from "lucide-solid";
import { For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commandCatalog } from "../containers/catalog";
import { t } from "../i18n";
import { DEFAULT_CONFIG, type AppConfig, type MobileConfig } from "../state/ipc";
import { toolbarIcon } from "./toolbarIcons";

/** Settings that only exist on phones: side panels and the editing toolbar. */
export function MobileSettings(props: { config: AppConfig; onChange: (next: AppConfig) => void }) {
  const mobile = () => props.config.mobile;
  const set = (change: Partial<MobileConfig>) =>
    props.onChange({ ...props.config, mobile: { ...mobile(), ...change } });
  const commandOf = (id: string) => commandCatalog().find((command) => command.id === id);
  const title = (id: string) => t(commandOf(id)?.title ?? id);

  const move = (from: number, to: number) => {
    const next = [...mobile().toolbar];
    next.splice(to, 0, ...next.splice(from, 1));
    set({ toolbar: next });
  };
  const available = () =>
    commandCatalog().filter((c) => !c.container && !c.desktopOnly && !mobile().toolbar.includes(c.id));

  return (
    <section class="nib-settings-section">
      <div data-setting-row class="nib-setting-row">
        <span>{t("Right panel")}</span>
        <input
          type="checkbox"
          checked={mobile().right_panel}
          onChange={(e) => set({ right_panel: e.currentTarget.checked })}
        />
      </div>
      <div data-setting-row class="nib-setting-row">
        <span>{t("Editing toolbar")}</span>
        <input
          type="checkbox"
          checked={mobile().toolbar_enabled}
          onChange={(e) => set({ toolbar_enabled: e.currentTarget.checked })}
        />
      </div>

      <Show when={mobile().toolbar_enabled}>
        <div class="nib-setting-block">
          <div class="nib-setting-block-header">
            <span>{t("Toolbar buttons")}</span>
            <button
              type="button"
              class="nib-secondary-btn"
              onClick={() => set({ toolbar: [...DEFAULT_CONFIG.mobile.toolbar] })}
            >
              {t("Reset")}
            </button>
          </div>
          <div class="nib-toolbar-editor">
            <For each={mobile().toolbar}>
              {(id, at) => (
                <div class="nib-toolbar-editor-row">
                  <Dynamic component={toolbarIcon(id)} size={19} />
                  <span>{title(id)}</span>
                  <button
                    type="button"
                    aria-label={t("Move Up")}
                    disabled={at() === 0}
                    onClick={() => move(at(), at() - 1)}
                  >
                    <ChevronUp size={19} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("Move Down")}
                    disabled={at() === mobile().toolbar.length - 1}
                    onClick={() => move(at(), at() + 1)}
                  >
                    <ChevronDown size={19} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("Remove {name}", { name: title(id) })}
                    onClick={() => set({ toolbar: mobile().toolbar.filter((other) => other !== id) })}
                  >
                    <X size={18} />
                  </button>
                </div>
              )}
            </For>
          </div>
          <select
            class="nib-input"
            aria-label={t("Add button…")}
            onChange={(e) => {
              if (e.currentTarget.value) set({ toolbar: [...mobile().toolbar, e.currentTarget.value] });
              e.currentTarget.value = "";
            }}
          >
            <option value="">{t("Add button…")}</option>
            <For each={available()}>
              {(command) => (
                <option value={command.id}>
                  {command.category ? `${t(command.category)}: ` : ""}
                  {t(command.title)}
                </option>
              )}
            </For>
          </select>
        </div>
      </Show>
    </section>
  );
}
