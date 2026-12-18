import { Search, X } from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { Show, createEffect, createSignal } from "solid-js";
import { t } from "../i18n";
import { ScopedKeybinds } from "../keymap/KeymapSettings";
import type { WindowStore } from "../state/store";
import { createPresence } from "../utils/presence";
import { matchesKeybinding } from "../utils/keybinds";

/** All keys at a glance, global ones first and then each panel's and container's, editable in place. */
export function ShortcutsModal(props: { store: WindowStore }) {
  const presence = createPresence(() => props.store.shortcutsOpen());
  let searchRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");

  createEffect(() => {
    if (!props.store.shortcutsOpen()) return;
    setQuery("");
    if (!props.store.isMobile()) queueMicrotask(() => searchRef?.focus());
  });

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
        <ModalDragStrip />
        <div
          class="nib-palette nib-shortcuts-modal"
          role="dialog"
          aria-label={t("Keyboard Shortcuts")}
          tabIndex={-1}
          onKeyDown={(e) => {
            // The key that opened the list closes it again, whatever it is bound to
            const own = props.store.keymap.keyOf("nib:shortcuts");
            const again = own !== "" && matchesKeybinding(e, own.split(" ")[0]);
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
            <ScopedKeybinds
              config={props.store.config()}
              query={query()}
              onChange={(next) => void props.store.updateConfig(next)}
              onMessage={props.store.showToast}
            />
          </div>
        </div>
      </div>
    </Show>
  );
}
