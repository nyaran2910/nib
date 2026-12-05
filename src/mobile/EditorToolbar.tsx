import { Settings2 } from "lucide-solid";
import { For, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Dynamic } from "solid-js/web";
import { commandCatalog } from "../containers/catalog";
import { t } from "../i18n";
import { pluginRegistry } from "../plugins/registry";
import type { WindowStore } from "../state/store";
import { dismissKeyboard } from "../utils/keyboard";
import { toolbarIcon } from "./toolbarIcons";

type Field = "note" | "other" | null;

function fieldOf(el: EventTarget | null): Field {
  if (!(el instanceof HTMLElement)) return null;
  if (el.closest(".nib-dock-center .cm-content")) return "note";
  // Search and the command palette close as a whole
  return el.closest(".nib-palette") ? null : "other";
}

const HideKeyboardIcon = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <rect x="2" y="2.5" width="20" height="13" rx="2.5" />
    <path d="M6 6.5h.01M10 6.5h.01M14 6.5h.01M18 6.5h.01M7.5 11.5h9M9 19l3 2.5 3-2.5" />
  </svg>
);

/** Above the keyboard: a key to put it away, and while writing in a note the editing commands. */
export function EditorToolbar(props: { store: WindowStore }) {
  const [field, setField] = createSignal<Field>(null);

  onMount(() => {
    const onFocus = (e: FocusEvent) => setField(fieldOf(e.target));
    const onBlur = (e: FocusEvent) => setField(fieldOf(e.relatedTarget));
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    onCleanup(() => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
    });
  });

  const shown = () => field() === "note" && props.store.config().mobile.toolbar_enabled;
  createEffect(() => document.body.classList.toggle("nib-toolbar-on", shown()));
  onCleanup(() => document.body.classList.remove("nib-toolbar-on"));

  const commands = createMemo(() => {
    const all = new Map(commandCatalog().map((command) => [command.id, command]));
    return props.store.config().mobile.toolbar.flatMap((id) => all.get(id) ?? []);
  });
  const unavailable = (id: string) =>
    (id === "nib:undo" && !props.store.cursor().canUndo) ||
    (id === "nib:redo" && !props.store.cursor().canRedo);

  return (
    // A press must not take the focus, or the keyboard would go down
    <div
      class={`nib-toolbar ${field() ? "is-shown" : ""}`}
      role="toolbar"
      aria-label={t("Editing")}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div class="nib-glass nib-toolbar-items">
        <For each={commands()}>
          {(command) => (
            <button
              aria-label={t(command.title)}
              disabled={unavailable(command.id)}
              onClick={() =>
                void pluginRegistry.runCommand(command.id, {
                  getEditorView: props.store.activeEditorView,
                  getActiveFilePath: props.store.activeFilePath,
                })
              }
            >
              <Dynamic component={toolbarIcon(command.id)} size={21} stroke-width={1.9} />
            </button>
          )}
        </For>
        <button
          aria-label={t("Customize toolbar")}
          onClick={() => props.store.openSettings({ section: "mobile" })}
        >
          <Settings2 size={20} />
        </button>
      </div>
      <button
        class="nib-glass nib-toolbar-hide"
        aria-label={t("Hide Keyboard")}
        onClick={dismissKeyboard}
      >
        <HideKeyboardIcon />
      </button>
    </div>
  );
}
