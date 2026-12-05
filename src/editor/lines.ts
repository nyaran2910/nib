import { EditorState, StateEffect, StateField, type Extension, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

const setEditorFocused = StateEffect.define<boolean>();

/** Mobile only: an unfocused note has no cursor, so none of its lines should show raw Markdown */
const editorFocusedField = StateField.define<boolean>({
  create: () => false,
  update(focused, tr) {
    for (const effect of tr.effects) if (effect.is(setEditorFocused)) return effect.value;
    return focused || tr.isUserEvent("input") || tr.isUserEvent("select");
  },
});

export const mobileFocusTracking: Extension = [
  editorFocusedField,
  EditorView.focusChangeEffect.of((_state, focusing) => setEditorFocused.of(focusing)),
];

export const activeLinesMayChange = (tr: Transaction): boolean =>
  tr.docChanged ||
  tr.selection !== undefined ||
  tr.effects.some((effect) => effect.is(setEditorFocused));

/** Lines with the cursor or a selection: these show their Markdown */
export function getActiveLines(state: EditorState): Set<number> {
  if (state.field(editorFocusedField, false) === false) return new Set();
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let l = startLine; l <= endLine; l++) {
      active.add(l);
    }
  }
  return active;
}

export function getFrontmatterEndLine(state: EditorState): number {
  if (state.doc.lines < 3) return 0;
  if (state.doc.line(1).text.trim() !== "---") return 0;
  for (let ln = 2; ln <= Math.min(state.doc.lines, 80); ln++) {
    if (state.doc.line(ln).text.trim() === "---") return ln;
  }
  return 0;
}

export interface FencedBlock {
  startLine: number;
  endLine: number;
  /** Has an end of its own, rather than running to the end of the note */
  closed: boolean;
  /** The ``` or ~~~ it starts with */
  fence: string;
  indent: string;
  /** The text after the fence, usually the language */
  info: string;
}

/** The fenced code blocks up to a line, counted from the start so that no block is cut in half. */
export function getFencedBlocks(state: EditorState, maxLine = state.doc.lines): FencedBlock[] {
  const blocks: FencedBlock[] = [];
  let open: FencedBlock | null = null;
  const limit = Math.min(state.doc.lines, maxLine);
  for (let ln = getFrontmatterEndLine(state) + 1; ln <= limit; ln++) {
    const { text } = state.doc.line(ln);
    if (!open) {
      const match = /^(\s*)(`{3,}|~{3,})(.*)$/.exec(text);
      if (!match) continue;
      const [, indent, fence, info] = match;
      open = { startLine: ln, endLine: ln, closed: false, fence, indent, info: info.trim() };
      blocks.push(open);
      continue;
    }
    open.endLine = ln;
    if (closesFence(text, open.fence)) {
      open.closed = true;
      open = null;
    }
  }
  return blocks;
}

export function closesFence(line: string, fence: string): boolean {
  const text = line.trim();
  return text.length >= fence.length && text === fence[0].repeat(text.length);
}
