import { Search, X } from "lucide-solid";
import { Show, createEffect, createMemo, createSignal } from "solid-js";
import { commandCatalog } from "../containers/catalog";
import { t } from "../i18n";
import { KeybindList, matchesCommandQuery } from "../keymap/KeybindList";
import type { WindowStore } from "../state/store";
import { createPresence } from "../utils/presence";

/** All keys at a glance, editable in place. */
export function ShortcutsModal(props: { store: WindowStore }) {
  const presence = createPresence(() => props.store.shortcutsOpen());
  let searchRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");

  createEffect(() => {
    if (!props.store.shortcutsOpen()) return;
    setQuery("");
    if (!props.store.isMobile()) queueMicrotask(() => searchRef?.focus());
  });

  const commands = createMemo(() =>
    commandCatalog().filter((c) => matchesCommandQuery(props.store.config(), c, query())),
  );
  const close = () => {
    props.store.setShortcutsOpen(false);
    props.store.focusEditor();
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => e.target === e.currentTarget && close()}
      >
        <div
          class="nib-palette nib-shortcuts-modal"
          role="dialog"
          aria-label={t("Keyboard Shortcuts")}
          tabIndex={-1}
          onKeyDown={(e) => {
            const again = (e.metaKey || e.ctrlKey) && e.code === "Slash";
            if (!again && props.store.keymap.actionFor("list", e) !== "close") return;
            e.preventDefault();
            close();
          }}
        >
          <div class="nib-palette-input-row">
            <Search size={14} class="nib-container-picker-ico" />
            <input
              ref={searchRef}
              class="nib-palette-input"
              type="text"
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              placeholder={t("Filter by command or key…")}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button class="nib-icon-btn" title={t("Close")} onClick={close}>
              <X size={15} />
            </button>
          </div>
          <div class="nib-palette-list nib-shortcuts-list">
            <Show
              when={commands().length > 0}
              fallback={<div class="nib-palette-empty">{t("Nothing found")}</div>}
            >
              <KeybindList
                showCategory
                config={props.store.config()}
                commands={commands()}
                allCommands={commandCatalog()}
                onChange={(next) => void props.store.updateConfig(next)}
                onMessage={props.store.showToast}
              />
            </Show>
          </div>
        </div>
      </div>
    </Show>
  );
}
