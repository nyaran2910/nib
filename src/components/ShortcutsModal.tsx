import { Keyboard, RotateCcw, Search, X } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import { DEFAULT_CONFIG } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { eventToBindingString, formatKeyCaps, matchesKeybindQuery } from "../utils/keybinds";
import { createPresence } from "../utils/presence";

export function ShortcutsModal(props: { store: WindowStore }) {
  const presence = createPresence(() => props.store.shortcutsOpen());
  let searchRef: HTMLInputElement | undefined;
  const [query, setQuery] = createSignal("");
  const [selectedIdx, setSelectedIdx] = createSignal(0);
  const [recordingId, setRecordingId] = createSignal<string | null>(null);
  const [cmdVer, setCmdVer] = createSignal(0);

  const unsub = pluginRegistry.onChange(() => setCmdVer((v) => v + 1));
  onCleanup(unsub);

  createEffect(() => {
    if (props.store.shortcutsOpen()) {
      setQuery("");
      setSelectedIdx(0);
      setRecordingId(null);
      if (typeof window === "undefined" || window.innerWidth > 768) {
        queueMicrotask(() => searchRef?.focus());
      }
    }
  });

  const rows = createMemo(() => {
    cmdVer();
    const q = query().trim().toLowerCase();
    const bindings = props.store.config().keybindings;
    return pluginRegistry
      .getCommands()
      .map((cmd) => ({
        cmd,
        binding: bindings[cmd.id] ?? "",
        defaultBinding: DEFAULT_CONFIG.keybindings[cmd.id] ?? cmd.defaultKeybinding ?? "",
      }))
      .filter((r) => {
        if (!q) return true;
        return (
          `${r.cmd.category ?? ""} ${r.cmd.title} ${r.cmd.id}`.toLowerCase().includes(q) ||
          matchesKeybindQuery(r.binding, q)
        );
      });
  });

  createEffect(() => {
    const max = Math.max(0, rows().length - 1);
    if (selectedIdx() > max) setSelectedIdx(max);
  });

  const saveBinding = async (cmdId: string, nextBinding: string) => {
    const current = props.store.config();
    // Persist explicit "" so cleared defaults stay cleared across restarts
    const nextBindings = { ...current.keybindings, [cmdId]: nextBinding.trim() };
    await props.store.updateConfig({
      ...current,
      keybindings: nextBindings,
    });
  };

  const closeModal = () => {
    setRecordingId(null);
    props.store.setShortcutsOpen(false);
    props.store.focusEditor();
  };

  const handleCaptureKeyDown = (e: KeyboardEvent) => {
    const recId = recordingId();
    if (!recId) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") {
      setRecordingId(null);
      searchRef?.focus();
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      void saveBinding(recId, "");
      setRecordingId(null);
      searchRef?.focus();
      return;
    }
    const captured = eventToBindingString(e);
    if (captured) {
      const dup = Object.entries(props.store.config().keybindings).find(
        ([id, val]) => id !== recId && val.toLowerCase() === captured.toLowerCase(),
      );
      void saveBinding(recId, captured);
      if (dup) {
        props.store.showToast(`Bound ${captured} (also used by ${dup[0]})`);
      }
      setRecordingId(null);
      searchRef?.focus();
    }
  };

  createEffect(() => {
    if (!recordingId()) return;
    window.addEventListener("keydown", handleCaptureKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", handleCaptureKeyDown, true));
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (recordingId()) return;

    const list = rows();
    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      closeModal();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === "/" || e.code === "Slash")) {
      e.preventDefault();
      closeModal();
      return;
    }
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i + 1) % list.length);
      return;
    }
    if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length > 0) setSelectedIdx((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const chosen = list[selectedIdx()];
      if (chosen) {
        setRecordingId(chosen.cmd.id);
        searchRef?.blur();
      }
    }
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeModal();
        }}
      >
        <div
          class="nib-palette nib-shortcuts-modal"
          role="dialog"
          aria-label="Keyboard Shortcuts"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          <div class="nib-palette-input-row">
            <Search size={14} class="nib-container-picker-ico" />
            <input
              ref={searchRef}
              class="nib-palette-input"
              type="text"
              placeholder="Filter shortcuts… (Enter or click to edit)"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              class="nib-icon-btn"
              title="Close"
              onClick={closeModal}
            >
              <X size={15} />
            </button>
          </div>

          <div class="nib-palette-list nib-shortcuts-list">
            <Show
              when={rows().length > 0}
              fallback={<div class="nib-palette-empty">No matching commands.</div>}
            >
              <For each={rows()}>
                {(row, idx) => {
                  const isRec = () => recordingId() === row.cmd.id;
                  const caps = () => formatKeyCaps(row.binding);
                  const isModified = () => row.binding !== row.defaultBinding;

                  return (
                    <div
                      class={`nib-palette-item nib-shortcut-row ${idx() === selectedIdx() ? "is-active" : ""} ${isRec() ? "is-recording" : ""}`}
                      onMouseEnter={() => setSelectedIdx(idx())}
                      onClick={() => {
                        setSelectedIdx(idx());
                        setRecordingId(isRec() ? null : row.cmd.id);
                      }}
                    >
                      <div class="nib-shortcut-info">
                        <Show when={row.cmd.category}>
                          <span class="nib-shortcut-cat">{row.cmd.category}</span>
                        </Show>
                        <span class="nib-shortcut-title">{row.cmd.title}</span>
                      </div>

                      <div class="nib-shortcut-controls">
                        <Show
                          when={!isRec()}
                          fallback={
                            <span class="nib-shortcut-recording-pill">
                              <Keyboard size={11} />
                              <span>Press keys…</span>
                            </span>
                          }
                        >
                          <Show
                            when={caps().length > 0}
                            fallback={<span class="nib-shortcut-unset">Unbound</span>}
                          >
                            <span class="nib-keycap-group">
                              <For each={caps()}>
                                {(cap) => <kbd class="nib-keycap">{cap}</kbd>}
                              </For>
                            </span>
                          </Show>
                        </Show>

                        <Show when={isModified() && !isRec()}>
                          <button
                            class="nib-row-btn"
                            title="Reset to default"
                            onClick={(e) => {
                              e.stopPropagation();
                              void saveBinding(row.cmd.id, row.defaultBinding);
                            }}
                          >
                            <RotateCcw size={11} />
                          </button>
                        </Show>
                        <Show when={row.binding && !isRec()}>
                          <button
                            class="nib-row-btn"
                            title="Clear shortcut"
                            onClick={(e) => {
                              e.stopPropagation();
                              void saveBinding(row.cmd.id, "");
                            }}
                          >
                            <X size={11} />
                          </button>
                        </Show>
                      </div>
                    </div>
                  );
                }}
              </For>
            </Show>
          </div>

          <div class="nib-palette-footer">
            <span>Enter / Click to rebind · Backspace to clear · Esc to close</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
