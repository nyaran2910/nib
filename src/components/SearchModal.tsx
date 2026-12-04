import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import {
  listTags,
  searchNotes,
  type SearchHit,
  type SearchMode,
  type TagCount,
} from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createPresence } from "../utils/presence";

const MODES: Array<{ id: SearchMode; label: string; hint: string }> = [
  { id: "omni", label: "Omni", hint: "Files + Tags + Content (supports #tag)" },
  { id: "files", label: "Files", hint: "fzf fuzzy filename & path" },
  { id: "content", label: "Content", hint: "Fuzzy search inside note body" },
  { id: "tags", label: "Tags", hint: "Filter notes by #tag" },
];

export function SearchModal(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.searchModalOpen());
  const [query, setQuery] = createSignal("");
  const [selectedTag, setSelectedTag] = createSignal<string | null>(null);
  const [results, setResults] = createSignal<SearchHit[]>([]);
  const [tags, setTags] = createSignal<TagCount[]>([]);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [resultsStale, setResultsStale] = createSignal(false);

  let requestSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let wasOpen = false;

  const clearDebounce = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
  };

  onCleanup(clearDebounce);

  const runQuery = async (
    q: string,
    mode: SearchMode,
    tf: string | null,
  ) => {
    const seq = ++requestSeq;
    const root = props.store.rootDir();
    const [hits, tagList] = await Promise.all([
      searchNotes(q, mode, tf, 35, root),
      mode === "tags" || q.includes("#") ? listTags(q.replace(/^#/, ""), root) : Promise.resolve([]),
    ]);
    // Ignore stale responses from slower earlier IPC calls
    if (seq !== requestSeq) return;
    setResults(hits);
    setTags(tagList);
    setActiveIndex(0);
    setResultsStale(false);
  };

  // Only clear query/tag when modal transitions from closed -> open (NOT when switching mode tabs!)
  createEffect(() => {
    const isOpen = props.store.searchModalOpen();
    if (isOpen && !wasOpen) {
      clearDebounce();
      setQuery("");
      setSelectedTag(null);
      setActiveIndex(0);
      setResultsStale(true);
      queueMicrotask(() => {
        inputRef?.focus();
      });
    } else if (!isOpen && wasOpen) {
      clearDebounce();
    }
    wasOpen = isOpen;
  });

  createEffect(() => {
    if (!props.store.searchModalOpen()) return;
    const mode = props.store.searchMode();
    const q = query();
    const tf = selectedTag();
    clearDebounce();
    setResultsStale(true);
    const delayMs = q.trim().length > 0 && (mode === "omni" || mode === "content") ? 65 : 0;
    if (delayMs === 0) {
      void runQuery(q, mode, tf);
    } else {
      debounceTimer = setTimeout(() => {
        debounceTimer = undefined;
        void runQuery(q, mode, tf);
      }, delayMs);
    }
  });

  const openHit = async (hit: SearchHit) => {
    props.store.setSearchModalOpen(false);
    await props.store.openFile(hit.path, hit.line);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const list = results();
    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      props.store.setSearchModalOpen(false);
      props.store.focusEditor();
      return;
    }
    if (e.key === "Tab" || (e.ctrlKey && e.key === "f") || (e.ctrlKey && e.key === "b")) {
      e.preventDefault();
      const back = e.shiftKey || (e.ctrlKey && e.key === "b");
      const idx = MODES.findIndex((m) => m.id === props.store.searchMode());
      const next = MODES[(idx + (back ? MODES.length - 1 : 1)) % MODES.length];
      props.store.setSearchMode(next.id);
      return;
    }
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length > 0) setActiveIndex((i) => (i + 1) % list.length);
      return;
    }
    if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length > 0) setActiveIndex((i) => (i - 1 + list.length) % list.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (resultsStale()) return;
      const chosen = list[activeIndex()];
      if (chosen) {
        void openHit(chosen);
      }
    }
  };

  const activeHint = () =>
    MODES.find((m) => m.id === props.store.searchMode())?.hint ?? "Search notes...";

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            props.store.setSearchModalOpen(false);
            props.store.focusEditor();
          }
        }}
      >
        <div class="nib-palette" role="dialog" aria-label="Fuzzy Search" onKeyDown={handleKeyDown}>
          <div class="nib-search-tabs">
            <For each={MODES}>
              {(m) => (
                <button
                  class={`nib-search-tab ${props.store.searchMode() === m.id ? "is-active" : ""}`}
                  onClick={() => {
                    props.store.setSearchMode(m.id);
                    inputRef?.focus();
                  }}
                >
                  {m.label}
                </button>
              )}
            </For>
          </div>

          <div class="nib-palette-input-row">
            <Show when={selectedTag()}>
              <button
                class="nib-tag-chip is-selected"
                onClick={() => setSelectedTag(null)}
                title="Clear tag filter"
              >
                #{selectedTag()} ✕
              </button>
            </Show>
            <input
              ref={inputRef}
              class="nib-palette-input"
              type="text"
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              enterkeyhint="go"
              placeholder={props.store.isMobile() ? "Search notes" : activeHint()}
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              type="button"
              class="nib-mobile-cancel-btn nib-mobile-only"
              onClick={() => {
                props.store.setSearchModalOpen(false);
              }}
            >
              Cancel
            </button>
          </div>

          <Show when={props.store.searchMode() === "tags" && tags().length > 0}>
            <div class="nib-tag-bar">
              <For each={tags().slice(0, 18)}>
                {(t) => (
                  <button
                    class={`nib-tag-chip ${selectedTag() === t.tag ? "is-selected" : ""}`}
                    onClick={() => setSelectedTag((cur) => (cur === t.tag ? null : t.tag))}
                  >
                    #{t.tag} <span class="nib-tag-count">{t.count}</span>
                  </button>
                )}
              </For>
            </div>
          </Show>

          <div class="nib-palette-list">
            <Show
              when={results().length > 0}
              fallback={
                <div class="nib-palette-empty">
                  {props.store.rootDir() || props.store.isMobile()
                    ? "No matching notes found."
                    : "Open a folder (Cmd+O) to index and fuzzy-search your Markdown notes."}
                </div>
              }
            >
              <For each={results()}>
                {(hit, idx) => (
                  <div
                    class={`nib-palette-item ${idx() === activeIndex() ? "is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(idx())}
                    onClick={() => void openHit(hit)}
                  >
                    <div class="nib-palette-item-top">
                      <span class="nib-palette-title">{hit.title}</span>
                      <div class="nib-hit-badges">
                        <Show when={hit.line}>
                          <span class="nib-kbd-badge">L{hit.line}</span>
                        </Show>
                        <For each={hit.matched_by}>
                          {(b) => <span class="nib-match-badge">{b}</span>}
                        </For>
                      </div>
                    </div>
                    <div class="nib-palette-sub">{hit.snippet || hit.relative_path}</div>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div class="nib-palette-footer">
            <span>Tab: switch mode</span>
            <span>↑↓ / Ctrl+N,P: navigate · Enter: open · Esc: close</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
