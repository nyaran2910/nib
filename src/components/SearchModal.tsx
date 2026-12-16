import { FilePlus } from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import {
  listTags,
  searchNotes,
  type SearchHit,
  type SearchMode,
  type TagCount,
} from "../state/ipc";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import { createListCursor, isComposingKey } from "../utils/listCursor";
import { createPresence } from "../utils/presence";

const MODES: Array<{ id: SearchMode; label: string; hint: string }> = [
  { id: "omni", label: "Omni", hint: "Search names, tags and text" },
  { id: "files", label: "Files", hint: "Search file names" },
  { id: "content", label: "Content", hint: "Search text in notes" },
  { id: "tags", label: "Tags", hint: "Search tags" },
];

/** Where a hit was found, as the Rust side names it */
const MATCH_LABELS: Record<string, string> = { file: "Name", content: "Text", tag: "Tag" };

export function SearchModal(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.searchModalOpen());
  const [query, setQuery] = createSignal("");
  const [selectedTag, setSelectedTag] = createSignal<string | null>(null);
  const [results, setResults] = createSignal<SearchHit[]>([]);
  const [tags, setTags] = createSignal<TagCount[]>([]);
  const cursor = createListCursor(
    props.store.keymap,
    () => results().length,
    () => close(),
  );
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
    cursor.reset();
    setResultsStale(false);
  };

  // Only clear query/tag when modal transitions from closed -> open (NOT when switching mode tabs!)
  createEffect(() => {
    const isOpen = props.store.searchModalOpen();
    if (isOpen && !wasOpen) {
      clearDebounce();
      setQuery(props.store.searchSeed());
      setSelectedTag(null);
      cursor.reset();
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

  const close = () => {
    props.store.setSearchModalOpen(false);
    props.store.focusEditor();
  };

  const createFromQuery = async () => {
    // Opened first, so on phones the keyboard passes from this field straight to the note
    await props.store.createNoteNamed(query());
    props.store.setSearchModalOpen(false);
  };

  const openHit = async (hit: SearchHit) => {
    props.store.setSearchModalOpen(false);
    await props.store.openFile(hit.path, hit.line);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isComposingKey(e)) return;
    const action = props.store.keymap.actionFor("list", e);
    if (action === "next-mode" || action === "previous-mode") {
      e.preventDefault();
      const step = action === "next-mode" ? 1 : MODES.length - 1;
      const at = MODES.findIndex((m) => m.id === props.store.searchMode());
      props.store.setSearchMode(MODES[(at + step) % MODES.length].id);
      return;
    }
    if (cursor.handleKey(e)) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (resultsStale()) return;
      const chosen = results()[cursor.index()];
      if (!chosen && query().trim()) {
        void createFromQuery();
      } else if (chosen) {
        void openHit(chosen);
      }
    }
  };

  const activeHint = () =>
    t(MODES.find((m) => m.id === props.store.searchMode())?.hint ?? "Search notes");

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
        <ModalDragStrip />
        <div class="nib-palette" role="dialog" aria-label={t("Fuzzy Search")} onKeyDown={handleKeyDown}>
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
                  {t(m.label)}
                </button>
              )}
            </For>
          </div>

          <div class="nib-palette-input-row">
            <Show when={selectedTag()}>
              <button
                class="nib-tag-chip is-selected"
                onClick={() => setSelectedTag(null)}
                title={t("Clear tag filter")}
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
              placeholder={props.store.isMobile() ? t("Search notes") : activeHint()}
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
              {t("Cancel")}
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

          <Show when={props.store.rootDir()}>
            <button type="button" class="nib-search-create" onClick={() => void createFromQuery()}>
              <FilePlus size={props.store.isMobile() ? 19 : 14} />
              <span>
                {query().trim() ? t("Create “{name}”", { name: query().trim() }) : t("New Note")}
              </span>
            </button>
          </Show>

          <div class="nib-palette-list" ref={cursor.listRef}>
            <Show
              when={results().length > 0}
              fallback={
                <div class="nib-palette-empty">
                  {props.store.rootDir() || props.store.isMobile()
                    ? t("No matching notes found.")
                    : t("Open a folder (Cmd+O) to index and fuzzy-search your Markdown notes.")}
                </div>
              }
            >
              <For each={results()}>
                {(hit, idx) => (
                  <div
                    class={`nib-palette-item ${idx() === cursor.index() ? "is-active" : ""}`}
                    onMouseMove={() => cursor.hover(idx())}
                    onClick={() => void openHit(hit)}
                  >
                    <div class="nib-palette-item-top">
                      <span class="nib-palette-title">{hit.title}</span>
                      <div class="nib-hit-badges">
                        <Show when={hit.line}>
                          <span class="nib-kbd-badge">L{hit.line}</span>
                        </Show>
                        <For each={hit.matched_by.filter((source) => source !== "omni")}>
                          {(source) => (
                              <span class="nib-match-badge">{t(MATCH_LABELS[source] ?? source)}</span>
                            )}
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
            <span>{t("Tab: switch mode")}</span>
            <span>{t("Enter: open · Esc: close")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
