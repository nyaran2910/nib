import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  Prec,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { getCM } from "@replit/codemirror-vim";
import { isInsertOrStandardMode } from "./vimExtension";

const ASYMMETRIC_PAIRS: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
};

const CLOSERS_TO_OPENERS: Record<string, string> = {
  ")": "(",
  "]": "[",
  "}": "{",
};

const SYMMETRIC_CHARS = new Set(['"', "'", "`"]);
const ALL_PAIR_OPENERS = new Set(["(", "[", "{", '"', "'", "`"]);

/** Characters allowed immediately after the cursor when auto-inserting a closing token. */
const AUTO_CLOSE_BEFORE = /^$|[\s)\]}:;,.?!>"'`、。！？「」『』（）【】]/;

const markAutoClosedEffect = StateEffect.define<{ from: number; to: number }>({
  map(value, change) {
    const from = change.mapPos(value.from, 1);
    const to = change.mapPos(value.to, -1);
    return from < to ? { from, to } : undefined;
  },
});

const autoClosedMarker = new (class extends RangeValue {})();
autoClosedMarker.startSide = 1;
autoClosedMarker.endSide = -1;

const autoClosedField = StateField.define<RangeSet<RangeValue>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    let next = set.map(tr.changes);
    if (tr.selection) {
      const line = tr.state.doc.lineAt(tr.selection.main.head);
      next = next.update({
        filter: (from, to) => from >= line.from && to <= line.to,
      });
    }
    for (const effect of tr.effects) {
      if (effect.is(markAutoClosedEffect) && effect.value.from < effect.value.to) {
        next = next.update({
          add: [autoClosedMarker.range(effect.value.from, effect.value.to)],
        });
      }
    }
    return next;
  },
});

function isAutoClosedAt(state: EditorState, pos: number): boolean {
  const field = state.field(autoClosedField, false);
  if (!field) return false;
  let found = false;
  field.between(pos, pos + 1, (from, to) => {
    if (pos >= from && pos < to) found = true;
  });
  return found;
}

function isInsideFencedCode(state: EditorState, pos: number): boolean {
  let node: { name: string; parent: typeof node | null } | null = syntaxTree(state).resolveInner(
    pos,
    -1,
  );
  while (node) {
    if (node.name === "FencedCode") return true;
    node = node.parent;
  }
  return false;
}

function countUnescapedOnLineBefore(lineText: string, ch: string): number {
  let count = 0;
  let escaped = false;
  for (let i = 0; i < lineText.length; i++) {
    const cur = lineText[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (cur === "\\") {
      escaped = true;
      continue;
    }
    if (cur === ch) count++;
  }
  return count;
}

function isEscapedBefore(state: EditorState, pos: number): boolean {
  let slashes = 0;
  for (let i = pos - 1; i >= 0 && state.sliceDoc(i, i + 1) === "\\"; i--) {
    slashes++;
  }
  return slashes % 2 === 1;
}

/**
 * Computes an auto-pairing / skip-over / selection-wrapping transaction for a single typed char,
 * or returns `null` when normal insertion should proceed.
 */
export function applyAutoPairInput(
  state: EditorState,
  from: number,
  to: number,
  insert: string,
  isMarkdown: boolean,
): TransactionSpec | null {
  if (insert.length !== 1) return null;

  // 1. Wrap non-empty selection when typing an opening bracket, quote, or backtick
  if (from < to) {
    if (!ALL_PAIR_OPENERS.has(insert)) return null;
    const change = state.changeByRange((range) => {
      if (range.empty) return { range };
      const selected = state.sliceDoc(range.from, range.to);
      if (isMarkdown && insert === "`" && selected.includes("\n")) {
        const prefix = "```\n";
        const suffix = "\n```";
        return {
          changes: [
            { from: range.from, insert: prefix },
            { from: range.to, insert: suffix },
          ],
          range: EditorSelection.range(range.anchor + prefix.length, range.head + prefix.length),
        };
      }
      const close = ASYMMETRIC_PAIRS[insert] ?? insert;
      return {
        changes: [
          { from: range.from, insert },
          { from: range.to, insert: close },
        ],
        range: EditorSelection.range(range.anchor + 1, range.head + 1),
      };
    });
    return {
      ...change,
      scrollIntoView: true,
      userEvent: "input.type",
    };
  }

  const pos = from;
  const nextChar = pos < state.doc.length ? state.sliceDoc(pos, pos + 1) : "";
  const prevChar = pos > 0 ? state.sliceDoc(pos - 1, pos) : "";

  // 2. Asymmetric openers `(`, `[`, `{`
  const asymmetricClose = ASYMMETRIC_PAIRS[insert];
  if (asymmetricClose) {
    if (!AUTO_CLOSE_BEFORE.test(nextChar)) return null;
    return {
      changes: { from: pos, insert: insert + asymmetricClose },
      selection: EditorSelection.cursor(pos + 1),
      effects: markAutoClosedEffect.of({ from: pos + 1, to: pos + 2 }),
      scrollIntoView: true,
      userEvent: "input.type",
    };
  }

  // 3. Asymmetric closers `)`, `]`, `}`: skip over auto-inserted closer
  if (CLOSERS_TO_OPENERS[insert]) {
    if (nextChar === insert && isAutoClosedAt(state, pos)) {
      return {
        changes: { from: pos, to: pos + 1, insert },
        selection: EditorSelection.cursor(pos + 1),
        scrollIntoView: true,
        userEvent: "input.type",
      };
    }
    return null;
  }

  if (!SYMMETRIC_CHARS.has(insert)) return null;
  if (isEscapedBefore(state, pos)) return null;

  const line = state.doc.lineAt(pos);
  const lineOffset = pos - line.from;

  // 4. Triple backticks ``` (completes ```\n``` fenced block or inline ```...```)
  if (
    insert === "`" &&
    lineOffset >= 2 &&
    state.sliceDoc(pos - 2, pos) === "``" &&
    (lineOffset === 2 || state.sliceDoc(pos - 3, pos - 2) !== "`") &&
    !(nextChar === "`" && isAutoClosedAt(state, pos))
  ) {
    const beforeOnLine = line.text.slice(0, lineOffset - 2);
    const afterOnLine = line.text.slice(lineOffset);
    if (
      isMarkdown &&
      !isInsideFencedCode(state, pos) &&
      /^(?:\s*>\s*)*\s*$/.test(beforeOnLine) &&
      /^\s*$/.test(afterOnLine)
    ) {
      const text = `\`\n${beforeOnLine}\`\`\``;
      return {
        changes: { from: pos, insert: text },
        selection: EditorSelection.cursor(pos + 1),
        scrollIntoView: true,
        userEvent: "input.type",
      };
    }
    if (AUTO_CLOSE_BEFORE.test(nextChar) && state.sliceDoc(pos, pos + 3) !== "```") {
      return {
        changes: { from: pos, insert: "````" },
        selection: EditorSelection.cursor(pos + 1),
        effects: markAutoClosedEffect.of({ from: pos + 1, to: pos + 4 }),
        scrollIntoView: true,
        userEvent: "input.type",
      };
    }
    return null;
  }

  // 5. Symmetric quote / backtick: skip over existing closing char or auto-open pair
  const beforeOnLine = line.text.slice(0, lineOffset);
  const oddOpenOnLine = countUnescapedOnLineBefore(beforeOnLine, insert) % 2 === 1;

  if (nextChar === insert && (isAutoClosedAt(state, pos) || oddOpenOnLine)) {
    return {
      changes: { from: pos, to: pos + 1, insert },
      selection: EditorSelection.cursor(pos + 1),
      scrollIntoView: true,
      userEvent: "input.type",
    };
  }

  if (!AUTO_CLOSE_BEFORE.test(nextChar)) return null;
  if (insert === "'" && /[A-Za-z0-9]/.test(prevChar)) return null;
  if ((insert === '"' || insert === "`") && oddOpenOnLine) return null;

  return {
    changes: { from: pos, insert: insert + insert },
    selection: EditorSelection.cursor(pos + 1),
    effects: markAutoClosedEffect.of({ from: pos + 1, to: pos + 2 }),
    scrollIntoView: true,
    userEvent: "input.type",
  };
}

/** Deletes an empty matched pair around the cursor on Backspace, or returns `null`. */
export function deleteAutoPair(state: EditorState): TransactionSpec | null {
  let missing = false;
  const spec = state.changeByRange((range) => {
    if (!range.empty || range.head === 0 || range.head >= state.doc.length) {
      missing = true;
      return { range };
    }
    const prev = state.sliceDoc(range.head - 1, range.head);
    const next = state.sliceDoc(range.head, range.head + 1);
    const expectedClose = ASYMMETRIC_PAIRS[prev] ?? (SYMMETRIC_CHARS.has(prev) ? prev : null);
    if (expectedClose === next) {
      return {
        changes: { from: range.head - 1, to: range.head + 1 },
        range: EditorSelection.cursor(range.head - 1),
      };
    }
    missing = true;
    return { range };
  });
  if (missing) return null;
  return { ...spec, scrollIntoView: true, userEvent: "delete.backward" };
}

/** Auto-closes brackets, quotes, backticks, and ``` fences during Insert / Standard typing. */
export function createAutoPairsExtension(isMarkdown: () => boolean): Extension {
  const inputHandler = EditorView.inputHandler.of((view, from, to, insert) => {
    if (view.state.readOnly || view.composing || view.compositionStarted) return false;
    if (!isInsertOrStandardMode(view)) return false;
    if (getCM(view)?.state?.overwrite) return false;

    const sel = view.state.selection.main;
    if (insert.length !== 1 || from !== sel.from || to !== sel.to) return false;

    const tr = applyAutoPairInput(view.state, from, to, insert, isMarkdown());
    if (!tr) return false;
    view.dispatch(tr);
    return true;
  });

  const backspaceKeymap = Prec.high(
    keymap.of([
      {
        key: "Backspace",
        run(view) {
          if (view.state.readOnly || !isInsertOrStandardMode(view)) return false;
          if (getCM(view)?.state?.overwrite) return false;
          const tr = deleteAutoPair(view.state);
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
    ]),
  );

  return [autoClosedField, inputHandler, backspaceKeymap];
}
