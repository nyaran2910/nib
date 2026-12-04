import { Plus, RotateCcw, X } from "lucide-solid";
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { containerCatalog } from "../containers/catalog";
import { t } from "../i18n";
import type { NibCommand } from "../plugins/types";
import type { AppConfig } from "../state/ipc";
import { eventToChord, formatKeyCaps, matchesKeybindQuery, splitSequence } from "../utils/keybinds";
import { isComposingKey } from "../utils/listCursor";
import { defaultKeys, effectiveKeys, effectiveWhen, keyOverride, withKeyOverride } from "./resolve";

/** A pause this long ends the recording of a sequence like "Ctrl-x Ctrl-s" */
const RECORD_IDLE_MS = 900;

const WHEN_OPTIONS = [
  { value: "", label: "Anywhere" },
  { value: "editor", label: "In the editor" },
  { value: "!editor", label: "Outside the editor" },
  { value: "vim.normal", label: "Vim normal mode" },
  { value: "vim.insert", label: "Vim insert mode" },
];

export function matchesCommandQuery(config: AppConfig, command: NibCommand, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const words = [command.category, command.title, command.id, t(command.category ?? ""), t(command.title)];
  return (
    words.join(" ").toLowerCase().includes(q) ||
    effectiveKeys(config, command).some((keys) => matchesKeybindQuery(keys, q))
  );
}

export function KeyCaps(props: { keys: string }) {
  return (
    <For each={splitSequence(props.keys)}>
      {(chord) => (
        <span class="nib-keycap-group">
          <For each={formatKeyCaps(chord)}>{(cap) => <kbd class="nib-keycap">{cap}</kbd>}</For>
        </span>
      )}
    </For>
  );
}

/** Commands with their keys, each of which can be recorded again, added to, limited to a place or
 *  reset. Used for the app's commands and for the actions of a single container. */
export function KeybindList(props: {
  config: AppConfig;
  commands: NibCommand[];
  allCommands: NibCommand[];
  onChange: (next: AppConfig) => void;
  onMessage: (text: string) => void;
  showCategory?: boolean;
}) {
  const [recording, setRecording] = createSignal<{ id: string; at: number } | null>(null);
  const [chords, setChords] = createSignal<string[]>([]);
  let idle: number | undefined;

  const commandById = (id: string) => props.allCommands.find((c) => c.id === id);

  const setKeys = (command: NibCommand, keys: string[]) =>
    props.onChange(withKeyOverride(props.config, command, { keys: [...new Set(keys)] }));

  const stopRecording = () => {
    window.clearTimeout(idle);
    setRecording(null);
    setChords([]);
  };

  const finishRecording = () => {
    const target = recording();
    const command = target && commandById(target.id);
    const keys = chords().join(" ");
    stopRecording();
    if (!command || !keys) return;

    const rival = props.allCommands.find(
      (other) =>
        other.id !== command.id &&
        (!other.container || !command.container || other.container === command.container) &&
        effectiveKeys(props.config, other).some((k) => k.toLowerCase() === keys.toLowerCase()),
    );
    const next = [...effectiveKeys(props.config, command)];
    next[target.at] = keys;
    setKeys(command, next);
    if (rival) props.onMessage(t("Also used by “{name}”", { name: t(rival.title) }));
  };

  createEffect(() => {
    if (!recording()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && chords().length === 0) {
        stopRecording();
        return;
      }
      const chord = eventToChord(e);
      if (!chord) return;
      setChords((prev) => [...prev, chord]);
      window.clearTimeout(idle);
      idle = window.setTimeout(finishRecording, RECORD_IDLE_MS);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", stopRecording);
    onCleanup(() => {
      window.clearTimeout(idle);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", stopRecording);
    });
  });

  const whenOptions = (current: string) => {
    const options = [
      ...WHEN_OPTIONS,
      ...containerCatalog()
        .filter((c) => c.kind !== "editor")
        .map((c) => ({ value: c.kind, label: c.title })),
    ];
    return options.some((o) => o.value === current)
      ? options
      : [...options, { value: current, label: current }];
  };

  const Recorder = () => (
    <span class="nib-keybind-recording">
      <Show when={chords().length > 0} fallback={t("Press keys…")}>
        <KeyCaps keys={chords().join(" ")} />
      </Show>
    </span>
  );

  return (
    <div class="nib-keybinds-list">
      <For each={props.commands}>
        {(command) => {
          const keys = () => effectiveKeys(props.config, command);
          const when = () => effectiveWhen(props.config, command) ?? "";
          const isRecording = (at: number) =>
            recording()?.id === command.id && recording()?.at === at;
          const changed = () => Boolean(keyOverride(props.config, command.id));

          return (
            <div data-setting-row class="nib-setting-row nib-keybind-row">
              <div class="nib-shortcut-info">
                <Show when={props.showCategory && command.category}>
                  <span class="nib-shortcut-cat">{t(command.category!)}</span>
                </Show>
                <span class="nib-shortcut-title">{t(command.title)}</span>
              </div>

              <div class="nib-keybind-controls">
                <Show when={changed()}>
                  <button
                    type="button"
                    class="nib-row-btn"
                    title={`${t("Reset")}${defaultKeys(props.config, command)[0] ? ` (${defaultKeys(props.config, command).join(", ")})` : ""}`}
                    onClick={() => props.onChange(withKeyOverride(props.config, command, null))}
                  >
                    <RotateCcw size={12} />
                  </button>
                </Show>
                <Show when={!command.container && (keys().length > 0 || when())}>
                  <select
                    class="nib-keybind-when"
                    aria-label={t("Where it applies")}
                    value={when()}
                    onChange={(e) =>
                      props.onChange(
                        withKeyOverride(props.config, command, {
                          keys: keys(),
                          when: e.currentTarget.value,
                        }),
                      )
                    }
                  >
                    <For each={whenOptions(when())}>
                      {(option) => (
                        <option value={option.value} selected={option.value === when()}>
                          {t(option.label)}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <For each={keys()}>
                  {(sequence, at) => (
                    <span class="nib-keybind-pill">
                      <button
                        type="button"
                        title={t("Change")}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => {
                          setChords([]);
                          setRecording({ id: command.id, at: at() });
                        }}
                      >
                        <Show when={!isRecording(at())} fallback={<Recorder />}>
                          <KeyCaps keys={sequence} />
                        </Show>
                      </button>
                      <button
                        type="button"
                        class="nib-keybind-remove"
                        title={t("Remove")}
                        onClick={() => setKeys(command, keys().filter((_, i) => i !== at()))}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  )}
                </For>
                <Show
                  when={!isRecording(keys().length)}
                  fallback={
                    <span class="nib-keybind-pill">
                      <Recorder />
                    </span>
                  }
                >
                  <button
                    type="button"
                    class="nib-row-btn nib-keybind-add"
                    title={t("Add keys")}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => {
                      setChords([]);
                      setRecording({ id: command.id, at: keys().length });
                    }}
                  >
                    <Plus size={12} />
                  </button>
                </Show>
              </div>
            </div>
          );
        }}
      </For>
    </div>
  );
}
