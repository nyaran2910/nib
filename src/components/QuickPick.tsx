import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import { createListCursor, isComposingKey } from "../utils/listCursor";
import { createPresence } from "../utils/presence";

/** One-off list to choose from, opened with `store.setQuickPick`. */
export function QuickPick(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => Boolean(props.store.quickPick()));
  const [query, setQuery] = createSignal("");
  // Keeps the list on screen while the window animates out
  const request = createMemo<ReturnType<typeof props.store.quickPick>>(
    (last) => props.store.quickPick() ?? last,
    null,
  );

  const matches = createMemo(() => {
    const words = query().trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (request()?.items ?? []).filter((item) => {
      const text = `${item.label} ${item.detail ?? ""} ${item.keywords ?? ""}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  });

  const close = () => {
    props.store.setQuickPick(null);
    props.store.focusEditor();
  };
  const cursor = createListCursor(props.store.keymap, () => matches().length, close);
  const choose = (id: string | undefined) => {
    const pick = request()?.onPick;
    if (!id || !pick) return;
    props.store.setQuickPick(null);
    pick(id);
  };

  createEffect(() => {
    if (!props.store.quickPick()) return;
    setQuery("");
    queueMicrotask(() => inputRef?.focus());
  });
  createEffect(() => {
    matches();
    cursor.reset();
  });

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => e.target === e.currentTarget && close()}
      >
        <div
          class="nib-palette"
          role="dialog"
          aria-label={request()?.placeholder}
          onKeyDown={(e) => {
            if (isComposingKey(e) || cursor.handleKey(e)) return;
            if (e.key !== "Enter") return;
            e.preventDefault();
            choose(matches()[cursor.index()]?.id);
          }}
        >
          <div class="nib-palette-input-row">
            <input
              ref={inputRef}
              class="nib-palette-input"
              type="text"
              placeholder={request()?.placeholder}
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              enterkeyhint="go"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button type="button" class="nib-mobile-cancel-btn nib-mobile-only" onClick={close}>
              {t("Cancel")}
            </button>
          </div>
          <div class="nib-palette-list" ref={cursor.listRef}>
            <For
              each={matches()}
              fallback={<div class="nib-palette-empty">{t("Nothing found")}</div>}
            >
              {(item, index) => (
                <div
                  class={`nib-palette-item ${index() === cursor.index() ? "is-active" : ""}`}
                  onMouseMove={() => cursor.hover(index())}
                  onClick={() => choose(item.id)}
                >
                  <div class="nib-palette-item-top">
                    <span class="nib-palette-title nib-quick-pick-title">
                      <Show when={item.icon}>
                        {(icon) => <span class="nib-quick-pick-icon">{icon()()}</span>}
                      </Show>
                      <span>{item.label}</span>
                    </span>
                    <span class="nib-palette-sub">{item.detail}</span>
                  </div>
                </div>
              )}
            </For>
          </div>
        </div>
      </div>
    </Show>
  );
}
