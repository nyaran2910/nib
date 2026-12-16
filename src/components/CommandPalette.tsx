import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import ModalDragStrip from "./ModalDragStrip";
import { commandCatalog } from "../containers/catalog";
import { t } from "../i18n";
import { KeyCaps } from "../keymap/KeybindList";
import { pluginRegistry } from "../plugins/registry";
import type { NibCommand } from "../plugins/types";
import type { WindowStore } from "../state/store";
import { createListCursor, isComposingKey } from "../utils/listCursor";
import { createPresence } from "../utils/presence";

const RECENT_KEY = "nib:recent-commands";
const RECENT_LIMIT = 6;

/** Commands run lately on this device, newest first. Only a convenience, so losing it is fine. */
function recentCommands(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function rememberCommand(id: string): string[] {
  const next = [id, ...recentCommands().filter((other) => other !== id)].slice(0, RECENT_LIMIT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable; the list then starts empty next time
  }
  return next;
}

function fuzzyMatch(query: string, target: string): boolean {
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!q) return true;
  const t = target.toLowerCase();
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

export function CommandPalette(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.commandPaletteOpen());
  const [query, setQuery] = createSignal("");
  const [recent, setRecent] = createSignal(recentCommands());

  const filteredCommands = createMemo<NibCommand[]>(() => {
    const q = query();
    const matches = commandCatalog().filter(
      (cmd) =>
        !(cmd.desktopOnly && props.store.isMobile()) &&
        // A container's own actions need its cursor, so they stay on its keys
        !cmd.container &&
        (fuzzyMatch(q, `${cmd.category ?? ""} ${cmd.title} ${cmd.id}`) ||
          fuzzyMatch(q, `${t(cmd.category ?? "")} ${t(cmd.title)}`)),
    );
    const used = (cmd: NibCommand) => {
      const at = recent().indexOf(cmd.id);
      return at < 0 ? Infinity : at;
    };
    // Array sorting is stable, so the rest keep their order
    return [...matches].sort((a, b) => (used(a) === used(b) ? 0 : used(a) - used(b)));
  });

  const close = () => {
    props.store.setCommandPaletteOpen(false);
    props.store.focusEditor();
  };
  const cursor = createListCursor(props.store.keymap, () => filteredCommands().length, close);

  createEffect(() => {
    if (props.store.commandPaletteOpen()) {
      setQuery("");
      cursor.reset();
      queueMicrotask(() => inputRef?.focus());
    }
  });

  createEffect(() => {
    filteredCommands();
    cursor.reset();
  });

  const execute = async (cmd: NibCommand) => {
    props.store.setCommandPaletteOpen(false);
    setRecent(rememberCommand(cmd.id));
    await pluginRegistry.runCommand(cmd.id, {
      getEditorView: () => props.store.activeEditorView(),
      getActiveFilePath: () => props.store.activeFilePath(),
    });
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isComposingKey(e) || cursor.handleKey(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const cmd = filteredCommands()[cursor.index()];
      if (cmd) void execute(cmd);
    }
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) props.store.setCommandPaletteOpen(false);
        }}
      >
        <ModalDragStrip />
        <div
          class="nib-palette"
          role="dialog"
          aria-label={t("Command Palette")}
          onKeyDown={handleKeyDown}
        >
          <div class="nib-palette-input-row">
            <span class="nib-palette-prompt">&gt;</span>
            <input
              ref={inputRef}
              class="nib-palette-input"
              type="text"
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              enterkeyhint="go"
              placeholder={t("Run any command...")}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              type="button"
              class="nib-mobile-cancel-btn nib-mobile-only"
              onClick={() => {
                props.store.setCommandPaletteOpen(false);
              }}
            >
              {t("Cancel")}
            </button>
          </div>

          <div class="nib-palette-list" ref={cursor.listRef}>
            <Show
              when={filteredCommands().length > 0}
              fallback={<div class="nib-palette-empty">{t("No matching commands.")}</div>}
            >
              <For each={filteredCommands()}>
                {(cmd, idx) => {
                  const isRecent = () => recent().includes(cmd.id);
                  const heading = () => {
                    if (idx() === 0 && isRecent()) return t("Recent");
                    const previous = filteredCommands()[idx() - 1];
                    return previous && recent().includes(previous.id) && !isRecent()
                      ? t("All Commands")
                      : null;
                  };
                  const binding = () => props.store.keymap.keyOf(cmd.id);
                  return (
                    <>
                    <Show when={heading()}>
                      {(text) => <div class="nib-palette-heading">{text()}</div>}
                    </Show>
                    <div
                      class={`nib-palette-item ${idx() === cursor.index() ? "is-active" : ""}`}
                      onMouseMove={() => cursor.hover(idx())}
                      onClick={() => void execute(cmd)}
                    >
                      <div class="nib-palette-item-top">
                        <span class="nib-palette-title">
                          <Show when={cmd.category}>
                            <span class="nib-cmd-cat">{t(cmd.category!)}: </span>
                          </Show>
                          {t(cmd.title)}
                        </span>
                        <Show when={binding()}>
                          <span class="nib-palette-keys">
                            <KeyCaps keys={binding()} />
                          </span>
                        </Show>
                      </div>
                    </div>
                    </>
                  );
                }}
              </For>
            </Show>
          </div>

          <div class="nib-palette-footer">
            <span>{t("Every keybinding is also runnable as a command")}</span>
            <span>{t("Enter: run · Esc: close")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
