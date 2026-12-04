import { getCM } from "@replit/codemirror-vim";
import { EditorView } from "@codemirror/view";
import type { WindowStore } from "../state/store";
import type { KeyFocus } from "./dispatcher";

const TEXT_FIELD = "input:not([type='checkbox']), textarea, select, [contenteditable='true']";

function editorFocus(root: HTMLElement): KeyFocus {
  const context = new Set(["editor"]);
  const view = EditorView.findFromDOM(root);
  const vim = view && getCM(view)?.state.vim;
  if (!vim) return { context, typing: true };
  context.add(vim.insertMode ? "vim.insert" : vim.visualMode ? "vim.visual" : "vim.normal");
  // Halfway through a Vim command such as "f" or "d", the next key belongs to it
  const busy = Boolean(vim.inputState?.keyBuffer?.length || vim.inputState?.operator);
  return { context, typing: Boolean(vim.insertMode) || busy };
}

/** Where a key pressed now would go, or null while a window that reads its own keys is open. */
export function currentKeyFocus(store: WindowStore): KeyFocus | null {
  if (
    store.settingsOpen() ||
    store.vaultSetupOpen() ||
    store.shortcutsOpen() ||
    store.changeDirModalOpen() ||
    store.contextMenu()
  ) {
    return null;
  }
  const picking =
    store.searchModalOpen() ||
    store.commandPaletteOpen() ||
    store.sessionModalOpen() ||
    store.quickPick();
  if (picking) return { context: new Set(["list", "input"]), typing: true };

  const active = document.activeElement as HTMLElement | null;
  const editor = active?.closest<HTMLElement>(".cm-editor");
  // Vim's own "/" and ":" prompts are plain inputs inside the editor
  if (editor && !active?.matches("input")) return editorFocus(editor);
  if (active?.matches(TEXT_FIELD)) return { context: new Set(["input"]), typing: true };

  const paneId = store.activePaneId();
  const kind = store.activeContainerInPane(paneId)?.kind;
  const inPane = !active || active === document.body || active.closest(`[data-drop-pane="${paneId}"]`);
  return { context: new Set(kind && inPane && kind !== "editor" ? [kind] : []), typing: false };
}
