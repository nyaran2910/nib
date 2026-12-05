import { For } from "solid-js";
import { t } from "../i18n";
import type { NibKeymapPreset } from "../plugins/types";
import type { AppConfig } from "../state/ipc";
import { KEYMAP_PRESETS } from "./presets";
import { globalPreset, ownPreset } from "./resolve";

/** A preset and, for the editor, whether notes are edited the Vim way. */
export function withPreset(
  config: AppConfig,
  preset: NibKeymapPreset,
  container?: string,
): AppConfig {
  const vim = KEYMAP_PRESETS.find((p) => p.id === preset)?.vim ?? config.editor.vim_mode;
  const editorFollows = container === "editor" || (!container && !ownPreset(config, "editor"));
  return {
    ...config,
    editor: editorFollows ? { ...config.editor, vim_mode: vim } : config.editor,
  };
}

/** The global preset, as cards. */
export function PresetPicker(props: { config: AppConfig; onChange: (next: AppConfig) => void }) {
  return (
    <div class="nib-preset-picker" role="radiogroup" aria-label={t("Preset")}>
      <For each={KEYMAP_PRESETS}>
        {(preset) => (
          <button
            type="button"
            role="radio"
            data-setting-row
            aria-checked={globalPreset(props.config) === preset.id}
            class={`nib-preset ${globalPreset(props.config) === preset.id ? "is-selected" : ""}`}
            onClick={() =>
              props.onChange(
                withPreset(
                  { ...props.config, keymap: { ...props.config.keymap, preset: preset.id } },
                  preset.id,
                ),
              )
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
