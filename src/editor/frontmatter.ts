import {
  Annotation,
  EditorSelection,
  EditorState,
  StateField,
  type Extension,
  type Transaction,
} from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { getFrontmatterEndLine } from "./lines";

/** Marks a change that comes from outside the editor's text, such as the Properties container */
export const externalEdit = Annotation.define<boolean>();

interface Hidden {
  /** End of the frontmatter including its line break, or 0 without one */
  frontmatter: number;
  /** The empty line that separates it from the text is hidden too */
  gap: boolean;
  /** Where the text that can be seen starts */
  end: number;
}

function measure(state: EditorState, keepGap: boolean): Hidden {
  const endLine = getFrontmatterEndLine(state);
  const frontmatter =
    endLine > 0 ? Math.min(state.doc.length, state.doc.line(endLine).to + 1) : 0;
  const gap = keepGap && frontmatter > 0 && state.sliceDoc(frontmatter, frontmatter + 1) === "\n";
  return { frontmatter, gap, end: frontmatter + (gap ? 1 : 0) };
}

const fromOutside = (tr: Transaction): boolean =>
  Boolean(tr.annotation(externalEdit)) || tr.isUserEvent("undo") || tr.isUserEvent("redo");

const hiddenField = StateField.define<Hidden>({
  create: (state) => measure(state, true),
  update(hidden, tr) {
    if (!tr.docChanged) return hidden;
    // Only a gap the note came with: an empty first line somebody just made has to stay in sight
    return measure(tr.state, hidden.gap || (hidden.frontmatter === 0 && fromOutside(tr)));
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const { end } = state.field(field);
      if (end === 0) return Decoration.none;
      // Up to the end of the last hidden line: reaching the next one would cost that line its style
      const to = state.sliceDoc(end - 1, end) === "\n" ? end - 1 : end;
      return Decoration.set(Decoration.replace({ block: true }).range(0, to));
    }),
});

/** Where the visible text starts: after the frontmatter, when that is hidden. */
export const hiddenEnd = (state: EditorState): number => state.field(hiddenField, false)?.end ?? 0;

function outsideHidden(state: EditorState, selection: EditorSelection): EditorSelection | null {
  const end = hiddenEnd(state);
  if (selection.ranges.every((range) => range.from >= end)) return null;
  const ranges = selection.ranges.map((range) =>
    EditorSelection.range(Math.max(end, range.anchor), Math.max(end, range.head)),
  );
  return EditorSelection.create(ranges, selection.mainIndex);
}

/** Moves the cursor out of frontmatter that has just been hidden. */
export function leaveHidden(view: EditorView): void {
  const selection = outsideHidden(view.state, view.state.selection);
  if (selection) view.dispatch({ selection });
}

/** Hides the frontmatter and keeps it out of reach: selecting all and typing must not wipe
 *  properties nobody can see. */
export function createHiddenFrontmatter(): Extension {
  return [
    hiddenField,
    EditorState.changeFilter.of((tr) => {
      const end = fromOutside(tr) ? 0 : hiddenEnd(tr.startState);
      return end > 0 ? [0, end] : true;
    }),
    EditorState.transactionFilter.of((tr) => {
      const { startState } = tr;
      if (tr.docChanged) {
        const end = fromOutside(tr) ? 0 : hiddenEnd(startState);
        // Without a line break after the closing "---", text typed there would join it
        const open = end > 0 && end === startState.doc.length && startState.sliceDoc(end - 1) !== "\n";
        return open ? [{ changes: { from: end, insert: startState.lineBreak } }, tr] : tr;
      }
      const selection = tr.selection && outsideHidden(startState, tr.selection);
      return selection ? [tr, { selection }] : tr;
    }),
  ];
}
