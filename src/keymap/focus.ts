import { getCM } from "@replit/codemirror-vim";
import { EditorView } from "@codemirror/view";
import type { WindowStore } from "../state/store";
import type { KeyFocus } from "./dispatcher";

const TEXT_FIELD = "input:not([type='checkbox']), textarea, select, [contenteditable='true']";

function editorFocus(root: HTMLElement, panel: string | undefined): KeyFocus {
  const context = new Set(["editor"]);
  const at = { container: "editor", panel };
  const view = EditorView.findFromDOM(root);
  const vim = view && getCM(view)?.state.vim;
  if (!vim) return { at, context, typing: true };
  context.add(vim.insertMode ? "vim.insert" : vim.visualMode ? "vim.visual" : "vim.normal");
  // Halfway through a Vim command such as "f" or "d", the next key belongs to it
  const busy = Boolean(vim.inputState?.keyBuffer?.length || vim.inputState?.operator);
  return { at, context, typing: Boolean(vim.insertMode) || busy };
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
    store.quickPick();
  if (picking) return { at: { container: "list" }, context: new Set(["list", "input"]), typing: true };

  const active = document.activeElement as HTMLElement | null;
  const paneEl = active?.closest<HTMLElement>("[data-drop-pane]");
  const panel = paneEl?.dataset.dropPane ? store.panelOfPane(paneEl.dataset.dropPane) : undefined;
  const editor = active?.closest<HTMLElement>(".cm-editor");
  // Vim's own "/" and ":" prompts are plain inputs inside the editor
  if (editor && !active?.matches("input")) return editorFocus(editor, panel);
  if (active?.matches(TEXT_FIELD)) return { at: { panel }, context: new Set(["input"]), typing: true };

  const paneId = store.activePaneId();
  const kind = store.activeContainerInPane(paneId)?.kind;
  const inPane = !active || active === document.body || active.closest(`[data-drop-pane="${paneId}"]`);
  if (!inPane) return { at: { panel }, context: new Set(), typing: false };
  // An editor without the focus has nothing to type into, so its keys are not in force
  const container = kind && kind !== "editor" ? kind : undefined;
  return {
    at: { container, panel: store.panelOfPane(paneId) },
    context: new Set(container ? [container] : []),
    typing: false,
  };
}
