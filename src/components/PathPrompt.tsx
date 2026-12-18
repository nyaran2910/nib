import { FileText, Folder } from "lucide-solid";
import { For, Show, createEffect, createSignal, untrack } from "solid-js";
import { t } from "../i18n";
import { suggestPaths, type PathSuggestion } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { isComposingKey, pointerTook } from "../utils/listCursor";
import { createPresence } from "../utils/presence";
import ModalDragStrip from "./ModalDragStrip";

/**
 * Open Note (Cmd+O) and Open Folder (Cmd+Shift+O) in the middle of the window: type a path,
 * pick from the list below, Tab completes. Notes may be anywhere on the disk; one outside the
 * window's folder opens in a new window rooted at its folder.
 */
export function PathPrompt(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  let listRef: HTMLDivElement | undefined;
  const kind = () => props.store.pathPrompt();
  const presence = createPresence(() => kind() !== null);
  const [value, setValue] = createSignal("");
  const [items, setItems] = createSignal<PathSuggestion[]>([]);
  const [selected, setSelected] = createSignal(-1);
  let seq = 0;

  const base = () => props.store.config().open_prompt_base ?? "home";
  const startText = () => (base() === "root" ? "/" : "~/");

  const fetchItems = async (raw: string, selectFirst: boolean) => {
    const mine = ++seq;
    const list = await suggestPaths(raw, kind() ?? "file", base()).catch(() => []);
    if (mine !== seq) return;
    setItems(list);
    setSelected(selectFirst && list.length > 0 ? 0 : -1);
  };

  createEffect(() => {
    if (kind() === null) return;
    untrack(() => {
      const start = startText();
      setValue(start);
      setSelected(-1);
      void fetchItems(start, false);
      queueMicrotask(() => {
        inputRef?.focus();
        inputRef?.setSelectionRange(start.length, start.length);
      });
    });
  });

  createEffect(() => {
    const i = selected();
    if (i < 0 || !listRef) return;
    queueMicrotask(() => listRef?.querySelector(`[data-pp-idx="${i}"]`)?.scrollIntoView({ block: "nearest" }));
  });

  const close = () => {
    props.store.setPathPrompt(null);
    props.store.focusEditor();
  };

  const complete = (item: PathSuggestion) => {
    setValue(item.path);
    void fetchItems(item.path, false);
    queueMicrotask(() => inputRef?.setSelectionRange(item.path.length, item.path.length));
  };

  /** A folder in Open Note goes into it; anything else opens. */
  const choose = async (item: PathSuggestion) => {
    if (kind() === "file" && item.is_dir) {
      complete(item);
      return;
    }
    const k = kind();
    props.store.setPathPrompt(null);
    if (k === "folder") await props.store.openFolderPath(item.full);
    else await props.store.openNotePath(item.full);
  };

  const commitTyped = async () => {
    const typed = value().trim();
    if (!typed) return;
    const exact = items().find((i) => i.path === typed || i.path === `${typed}/` || i.full === typed);
    if (exact) return choose(exact);
    if (typed.startsWith("/")) {
      props.store.setPathPrompt(null);
      if (kind() === "folder") await props.store.openFolderPath(typed);
      else await props.store.openNotePath(typed);
      return;
    }
    props.store.showToast(t("Nothing at {path}", { path: typed }));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isComposingKey(e)) return;
    const list = items();
    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      e.preventDefault();
      if (list.length === 0) return;
      if (e.shiftKey) {
        setSelected((i) => (i <= 0 ? list.length - 1 : i - 1));
        return;
      }
      // One match completes; several complete their shared beginning, then cycle
      if (list.length === 1) return complete(list[0]);
      const shared = list.reduce((acc, item) => {
        let n = 0;
        while (n < acc.length && n < item.path.length && acc[n].toLowerCase() === item.path[n].toLowerCase()) n++;
        return acc.slice(0, n);
      }, list[0].path);
      if (shared.length > value().length) {
        setValue(shared);
        void fetchItems(shared, true);
      } else {
        const next = selected() < 0 ? 0 : (selected() + 1) % list.length;
        setSelected(next);
      }
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length) setSelected((i) => (i + 1) % list.length);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length) setSelected((i) => (i <= 0 ? list.length - 1 : i - 1));
    } else if (e.key === "ArrowRight" && selected() >= 0 && inputRef?.selectionStart === value().length) {
      const item = list[selected()];
      if (item?.is_dir) {
        e.preventDefault();
        complete(item);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const i = selected();
      if (i >= 0 && list[i]) void choose(list[i]);
      else void commitTyped();
    }
  };

  const name = (item: PathSuggestion) => {
    const trimmed = item.path.replace(/\/+$/, "");
    const last = trimmed.slice(trimmed.lastIndexOf("/") + 1);
    return item.is_dir ? `${last}/` : last;
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => e.target === e.currentTarget && close()}
      >
        <ModalDragStrip />
        <div
          class="nib-palette nib-cd-modal"
          role="dialog"
          aria-label={kind() === "folder" ? t("Open Folder") : t("Open Note")}
          onKeyDown={onKeyDown}
        >
          <div class="nib-palette-input-row">
            <span class="nib-palette-prompt">{kind() === "folder" ? t("Folder") : t("Note")}</span>
            <input
              ref={inputRef}
              class="nib-palette-input nib-cd-input"
              type="text"
              spellcheck={false}
              autocomplete="off"
              autocapitalize="none"
              autocorrect="off"
              enterkeyhint="go"
              placeholder={kind() === "folder" ? "~/path/to/folder/" : "~/path/to/note.md"}
              value={value()}
              onInput={(e) => {
                const v = e.currentTarget.value;
                setValue(v);
                void fetchItems(v, !v.endsWith("/"));
              }}
            />
          </div>
          <div class="nib-palette-list" ref={listRef}>
            <Show
              when={items().length > 0}
              fallback={<div class="nib-palette-empty">{kind() === "folder" ? t("No folders here") : t("No notes or folders here")}</div>}
            >
              <For each={items()}>
                {(item, i) => (
                  <div
                    data-pp-idx={i()}
                    class={`nib-palette-item ${i() === selected() ? "is-active" : ""}`}
                    onMouseMove={() => pointerTook() && setSelected(i())}
                    onClick={() => void choose(item)}
                  >
                    <div class="nib-palette-item-top">
                      <span class="nib-palette-title nib-quick-pick-title">
                        <span class="nib-quick-pick-icon">
                          <Show when={item.is_dir} fallback={<FileText size={13} />}>
                            <Folder size={13} />
                          </Show>
                        </span>
                        <span class="nib-cd-name">{name(item)}</span>
                      </span>
                      <span class="nib-palette-sub nib-cd-full">{item.path}</span>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </div>
          <div class="nib-palette-footer">
            <span>
              {kind() === "folder"
                ? t("Tab: complete · ↑↓: select · Enter: open folder")
                : t("Tab: complete · ↑↓: select · Enter: open note")}
            </span>
            <span>{t("Esc: close")}</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
