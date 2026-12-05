import { EditorSelection, type ChangeSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

type Command = (view: EditorView) => void;

/** Wraps the selection or the word at the cursor in a marker, or takes the marker off again. */
export const toggleMark =
  (mark: string): Command =>
  (view) => {
    const { state } = view;
    const size = mark.length;
    const change = state.changeByRange((range) => {
      const { from, to } = range.empty ? (state.wordAt(range.head) ?? range) : range;
      const outside =
        state.sliceDoc(from - size, from) === mark && state.sliceDoc(to, to + size) === mark;
      const text = state.sliceDoc(from, to);
      const inside = text.length >= size * 2 && text.startsWith(mark) && text.endsWith(mark);
      // "*" must not mistake "**bold**" for italic
      const isLonger =
        size === 1 && state.sliceDoc(from - 2, from) === mark + mark && !inside;

      const changes: ChangeSpec[] = [];
      let shift = size;
      if (outside && !isLonger) {
        changes.push({ from: from - size, to: from }, { from: to, to: to + size });
        shift = -size;
      } else if (inside) {
        changes.push({ from, to: from + size }, { from: to - size, to });
        return { changes, range: EditorSelection.range(from, to - size * 2) };
      } else {
        changes.push({ from, insert: mark }, { from: to, insert: mark });
      }
      return {
        changes,
        range: range.empty
          ? EditorSelection.cursor(range.head + shift)
          : EditorSelection.range(range.anchor + shift, range.head + shift),
      };
    });
    view.dispatch(change, { scrollIntoView: true, userEvent: "input" });
  };

/** Rewrites every selected line, e.g. to give it a list marker. */
function mapLines(view: EditorView, map: (text: string, index: number) => string): void {
  const { state } = view;
  const seen = new Set<number>();
  const changes: ChangeSpec[] = [];
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let n = state.doc.lineAt(range.from).number; n <= last; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const next = map(line.text, seen.size - 1);
      if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
    }
  }
  if (changes.length === 0) return;
  const set = state.changes(changes);
  // Keep the cursor behind a marker that was just put in front of it
  const { main } = state.selection;
  view.dispatch({
    changes: set,
    selection: { anchor: set.mapPos(main.anchor, 1), head: set.mapPos(main.head, 1) },
    scrollIntoView: true,
    userEvent: "input",
  });
}

const BLOCK_PREFIX = /^(\s*)(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s+)?/;

const selectedLines = (view: EditorView): string[] => {
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  return doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to).split("\n");
};

/** Gives the lines one kind of prefix (heading, list, quote), or removes it when they all have it. */
const togglePrefix =
  (prefix: (index: number) => string, pattern: RegExp): Command =>
  (view) => {
    const off = selectedLines(view).every((line) => pattern.test(line));
    mapLines(view, (text, index) =>
      text.replace(BLOCK_PREFIX, (_all, indent: string) => indent + (off ? "" : prefix(index))),
    );
  };

export const toggleHeading = (level: number): Command =>
  togglePrefix(() => `${"#".repeat(level)} `, new RegExp(`^\\s*#{${level}}\\s`));

/** Steps through the heading levels used most: none, 1, 2, 3 and back to none. */
export const cycleHeading: Command = (view) => {
  const level = /^\s*(#{1,6})\s/.exec(selectedLines(view)[0])?.[1].length ?? 0;
  const next = level >= 3 ? 0 : level + 1;
  mapLines(view, (text) =>
    text.replace(
      BLOCK_PREFIX,
      (_all, indent: string) => indent + (next ? `${"#".repeat(next)} ` : ""),
    ),
  );
};

export const toggleBulletList = togglePrefix(() => "- ", /^\s*[-*+]\s+(?!\[[ xX]\])/);
export const toggleNumberedList = togglePrefix((index) => `${index + 1}. `, /^\s*\d+[.)]\s/);
export const toggleQuote = togglePrefix(() => "> ", /^\s*>\s/);

/** Cycles text -> task -> done -> task. */
export const toggleTask: Command = (view) =>
  mapLines(view, (text) => {
    if (/^\s*[-*+]\s+\[ \]\s/.test(text)) return text.replace("[ ]", "[x]");
    if (/^\s*[-*+]\s+\[[xX]\]\s/.test(text)) return text.replace(/\[[xX]\]/, "[ ]");
    return text.replace(BLOCK_PREFIX, (_all, indent: string) => `${indent}- [ ] `);
  });

export const insertLink: Command = (view) => {
  view.dispatch(
    view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to);
      const isUrl = /^https?:\/\/\S+$/.test(text);
      const insert = isUrl ? `[](${text})` : `[${text}]()`;
      const at = range.from + (isUrl || !text ? 1 : insert.length - 1);
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(at),
      };
    }),
    { scrollIntoView: true, userEvent: "input" },
  );
};

export const insertCodeBlock: Command = (view) => {
  const { state } = view;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const body = state.sliceDoc(first.from, last.to);
  view.dispatch({
    changes: { from: first.from, to: last.to, insert: `\`\`\`\n${body}\n\`\`\`` },
    // Right behind the fence, where the language goes
    selection: { anchor: first.from + 3 },
    scrollIntoView: true,
    userEvent: "input",
  });
};

export const insertText =
  (text: () => string): Command =>
  (view) =>
    view.dispatch(view.state.replaceSelection(text()), {
      scrollIntoView: true,
      userEvent: "input",
    });

const isHeading = (text: string): boolean => /^#{1,6}\s/.test(text);

export const goToHeading =
  (step: 1 | -1): Command =>
  (view) => {
    const { doc, selection } = view.state;
    let fenced = false;
    const headings: number[] = [];
    for (let n = 1; n <= doc.lines; n++) {
      const { text } = doc.line(n);
      if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
      else if (!fenced && isHeading(text)) headings.push(n);
    }
    const here = doc.lineAt(selection.main.head).number;
    const target =
      step === 1 ? headings.find((n) => n > here) : headings.filter((n) => n < here).pop();
    if (target) view.dispatch({ selection: { anchor: doc.line(target).from }, scrollIntoView: true });
  };
