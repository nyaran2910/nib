import { Folder } from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { For, Show, createEffect, createSignal } from "solid-js";
import { t } from "../i18n";
import { suggestDirectories } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { isComposingKey, pointerTook } from "../utils/listCursor";
import { createPresence } from "../utils/presence";

function ensureTrailingSlash(path: string): string {
  const t = path.trim();
  if (!t) return "~/";
  return t.endsWith("/") ? t : `${t}/`;
}

function displayChildName(fullPath: string): string {
  const trimmed = fullPath.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? `${trimmed.slice(slash + 1)}/` : `${trimmed}/`;
}

export function ChangeDirModal(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLDivElement | undefined;
  const presence = createPresence(() => props.store.changeDirModalOpen());

  const [value, setValue] = createSignal("");
  const [candidates, setCandidates] = createSignal<string[]>([]);
  const [selectedIdx, setSelectedIdx] = createSignal(-1);
  let reqSeq = 0;

  const fetchCandidates = async (raw: string, autoSelectFirst: boolean) => {
    const seq = ++reqSeq;
    try {
      const list = await suggestDirectories(raw);
      if (seq !== reqSeq) return;
      setCandidates(list);
      setSelectedIdx(autoSelectFirst && list.length > 0 ? 0 : -1);
    } catch {
      if (seq !== reqSeq) return;
      setCandidates([]);
      setSelectedIdx(-1);
    }
  };

  createEffect(() => {
    if (props.store.changeDirModalOpen()) {
      const current = ensureTrailingSlash(props.store.explorerDir() ?? props.store.rootDir() ?? "~/");
      setValue(current);
      setSelectedIdx(-1);
      void fetchCandidates(current, false);
      queueMicrotask(() => {
        if (!inputRef) return;
        inputRef.focus();
        const len = current.length;
        inputRef.setSelectionRange(len, len);
      });
    }
  });

  createEffect(() => {
    const idx = selectedIdx();
    if (idx < 0 || !listRef) return;
    queueMicrotask(() => {
      const el = listRef?.querySelector(`[data-cd-idx="${idx}"]`) as HTMLElement | null;
      el?.scrollIntoView({ block: "nearest" });
    });
  });

  const close = () => {
    props.store.setChangeDirModalOpen(false);
  };

  const commitDirectory = async (dirPath: string) => {
    const trimmed = dirPath.trim();
    if (!trimmed) return;
    const ok = await props.store.setExplorerDirectory(trimmed);
    if (ok) {
      props.store.setChangeDirModalOpen(false);
    }
  };

  const completeWithCandidate = (cand: string) => {
    const next = ensureTrailingSlash(cand);
    setValue(next);
    void fetchCandidates(next, false);
    queueMicrotask(() => {
      if (!inputRef) return;
      inputRef.focus();
      inputRef.setSelectionRange(next.length, next.length);
    });
  };

  const handleInput = (nextVal: string) => {
    setValue(nextVal);
    const hasTrailing = nextVal.trim().endsWith("/");
    void fetchCandidates(nextVal, !hasTrailing);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isComposingKey(e)) return;
    const list = candidates();

    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      close();
      return;
    }

    if (e.key === "Tab") {
      e.preventDefault();
      if (list.length === 0) return;
      if (e.shiftKey) {
        const nextIdx = selectedIdx() <= 0 ? list.length - 1 : selectedIdx() - 1;
        setSelectedIdx(nextIdx);
        return;
      }
      const idx = selectedIdx() >= 0 ? selectedIdx() : 0;
      const chosen = list[idx];
      if (chosen) {
        completeWithCandidate(chosen);
      }
      return;
    }

    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length === 0) return;
      setSelectedIdx((i) => (i + 1) % list.length);
      return;
    }

    if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length === 0) return;
      setSelectedIdx((i) => (i <= 0 ? list.length - 1 : i - 1));
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      const idx = selectedIdx();
      if (idx >= 0 && list[idx]) {
        void commitDirectory(list[idx]);
      } else {
        void commitDirectory(value());
      }
    }
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <ModalDragStrip />
        <div
          class="nib-palette nib-cd-modal"
          role="dialog"
          aria-label={t("Change Explorer Directory")}
          onKeyDown={handleKeyDown}
        >
          <div class="nib-palette-input-row">
            <span class="nib-palette-prompt">:cd</span>
            <input
              ref={inputRef}
              class="nib-palette-input nib-cd-input"
              type="text"
              spellcheck={false}
              autocomplete="off"
              autocapitalize="none"
              autocorrect="off"
              enterkeyhint="go"
              placeholder="~/path/to/directory/"
              value={value()}
              onInput={(e) => handleInput(e.currentTarget.value)}
            />
            <button
              type="button"
              class="nib-mobile-cancel-btn nib-mobile-only"
              onClick={close}
            >
              {t("Cancel")}
            </button>
          </div>

          <div class="nib-palette-list" ref={listRef}>
            <Show
              when={candidates().length > 0}
              fallback={<div class="nib-palette-empty">{t("No subdirectories.")}</div>}
            >
              <For each={candidates()}>
                {(dirPath, idx) => (
                  <div
                    data-cd-idx={idx()}
                    class={`nib-palette-item ${idx() === selectedIdx() ? "is-active" : ""}`}
                    onMouseMove={() => pointerTook() && setSelectedIdx(idx())}
                    onClick={() => void commitDirectory(dirPath)}
                  >
                    <div class="nib-palette-item-top">
                      <span class="nib-palette-title nib-quick-pick-title">
                        <span class="nib-quick-pick-icon">
                          <Folder size={13} />
                        </span>
                        <span class="nib-cd-name">{displayChildName(dirPath)}</span>
                      </span>
                      <span class="nib-palette-sub nib-cd-full">{dirPath}</span>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div class="nib-palette-footer">
            <span>{t("Tab: complete · ↑↓: select · Enter: open")}</span>
            <span>{t("Esc: close")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
