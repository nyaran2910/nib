import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import { KeyCaps } from "./KeybindList";
import type { KeyRule } from "./resolve";

const SHOW_AFTER_MS = 350;

/** After the first key of a sequence, lists what the next one can be. */
export function KeyHints(props: { store: WindowStore }) {
  const [visible, setVisible] = createSignal(false);
  const pending = () => props.store.keymap.pending();

  createEffect(() => {
    if (!pending()) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setVisible(true), SHOW_AFTER_MS);
    onCleanup(() => window.clearTimeout(timer));
  });

  const options = createMemo(() => {
    const depth = pending()?.chords.length ?? 0;
    const byChord = new Map<string, KeyRule[]>();
    for (const rule of pending()?.next ?? []) {
      const chord = rule.chords[depth];
      byChord.set(chord, [...(byChord.get(chord) ?? []), rule]);
    }
    return [...byChord].map(([chord, rules]) => {
      const last = rules.find((rule) => rule.chords.length === depth + 1);
      const categories = new Set(rules.map((rule) => t(rule.command.category ?? "")));
      return { chord, title: last ? t(last.command.title) : `${[...categories].join(", ")}…` };
    });
  });

  return (
    <Show when={visible() && pending()}>
      {(keys) => (
        <div class="nib-key-hints" role="status">
          <div class="nib-key-hints-typed">
            <KeyCaps keys={keys().chords.join(" ")} />
          </div>
          <div class="nib-key-hints-list">
            <For each={options()}>
              {(option) => (
                <div class="nib-key-hint">
                  <KeyCaps keys={option.chord} />
                  <span>{option.title}</span>
                </div>
              )}
            </For>
          </div>
        </div>
      )}
    </Show>
  );
}
