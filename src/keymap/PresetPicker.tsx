import { For } from "solid-js";
import { t } from "../i18n";
import type { AppConfig } from "../state/ipc";
import { KEYMAP_PRESETS } from "./presets";
import { activePreset } from "./resolve";

export function PresetPicker(props: { config: AppConfig; onChange: (next: AppConfig) => void }) {
  return (
    <div class="nib-preset-picker" role="radiogroup" aria-label={t("Preset")}>
      <For each={KEYMAP_PRESETS}>
        {(preset) => (
          <button
            type="button"
            role="radio"
            data-setting-row
            aria-checked={activePreset(props.config) === preset.id}
            class={`nib-preset ${activePreset(props.config) === preset.id ? "is-selected" : ""}`}
            onClick={() =>
              props.onChange({
                ...props.config,
                keymap: { ...props.config.keymap, preset: preset.id },
                editor: { ...props.config.editor, vim_mode: preset.vim },
              })
            }
          >
            <span class="nib-preset-label">{t(preset.label)}</span>
            <span class="nib-preset-description">{t(preset.description)}</span>
          </button>
        )}
      </For>
    </div>
  );
}
