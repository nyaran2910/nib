import { FilePlus, NotebookPen, Search, SquareChevronRight } from "lucide-solid";
import { For, Show } from "solid-js";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";

/** What an empty tab offers: tiles on phones, a list with its keys on the desktop. */
export function StartPage(props: { store: WindowStore; tabId: string }) {
  const actions: Array<{ label: string; icon: typeof Search; command?: string; run: () => void }> = [
    {
      label: "New Note",
      icon: FilePlus,
      command: "nib:new-note",
      run: () => void props.store.createNewNote(),
    },
    {
      label: "Search notes",
      icon: Search,
      command: "nib:search-omni",
      run: () => props.store.openSearch("omni"),
    },
    {
      label: "Quick memo",
      icon: NotebookPen,
      run: () => props.store.startScratchNote(props.tabId),
    },
    {
      label: "Run command",
      icon: SquareChevronRight,
      command: "nib:command-palette",
      run: () => props.store.openCommandPalette(),
    },
  ];

  return (
    <div class="nib-blank-tab">
      <div class="nib-blank-tab-inner">
        <For each={actions}>
          {(action) => (
            <button class="nib-blank-tab-action" onClick={action.run}>
              <Show when={props.store.isMobile()}>
                <action.icon size={24} stroke-width={1.8} />
              </Show>
              <span>{t(action.label)}</span>
              <Show when={!props.store.isMobile() && action.command}>
                {(command) => (
                  <span class="nib-blank-tab-kbd">
                    {formatShortcutInline(props.store.keymap.keyOf(command()))}
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
