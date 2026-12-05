import {
  EditorSelection,
  findClusterBreak,
  type Line,
  type SelectionRange,
} from "@codemirror/state";
import type { Command, EditorView } from "@codemirror/view";
import { hiddenEnd } from "./frontmatter";
import { getCollapsedBlockAtLine } from "./renderMarkdown";

/**
 * Moving up and down by what is on screen. CodeMirror looks for text a little above or below the
 * cursor, which next to pictures, formulas and concealed links finds the same line again or one much
 * further away. Here a step goes to the next row of the same line or else to the neighbouring line,
 * so it can neither get stuck nor skip anything.
 */

interface Row {
  left: number;
  top: number;
  bottom: number;
}

export interface Spot {
  pos: number;
  /** Where a line wraps: the side of `pos` whose row is meant */
  assoc: -1 | 1;
}

/** "block" is on a character, as in Vim; "bar" is between two. */
export type CursorKind = "block" | "bar";

/** Where the cursor is drawn at a position; null in lines too far away to be on the page. */
function rowAt(view: EditorView, line: Line, pos: number, assoc: -1 | 1 = 1): Row | null {
  if (line.length > 0) {
    // At the ends only the inner side belongs to the line: on the other one a picture may follow
    const side = pos === line.from ? 1 : pos === line.to ? -1 : assoc;
    const rect = view.coordsAtPos(pos, side) ?? view.coordsAtPos(pos, side === 1 ? -1 : 1);
    if (rect) return rect;
  }
  const { node } = view.domAtPos(line.from);
  const element = node instanceof Element ? node : node.parentElement;
  const rect = element?.closest(".cm-line")?.getBoundingClientRect();
  return rect ? { left: rect.left, top: rect.top, bottom: rect.bottom } : null;
}

/** Below 0 when `a` is in a row above `b`, 0 in the same one. Rows with a formula are taller. */
function compareRows(a: Row, b: Row): number {
  const distance = (a.top + a.bottom - b.top - b.bottom) / 2;
  return Math.abs(distance) < Math.max(a.bottom - a.top, b.bottom - b.top, 2) / 2 ? 0 : distance;
}

/** The last position in the line for which `test` holds, given that it stops holding only once. */
function lastWhere(line: Line, test: (pos: number) => boolean): number | null {
  if (!test(line.from)) return null;
  let low = line.from;
  let high = line.to;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (test(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** The start of the character that `pos` may be in the middle of */
function characterAt(line: Line, pos: number): number {
  const at = pos - line.from;
  const before = findClusterBreak(line.text, at, false);
  return at > 0 && findClusterBreak(line.text, before, true) > at ? line.from + before : pos;
}

function spotInRow(view: EditorView, line: Line, row: Row, x: number, kind: CursorKind): Spot {
  const start = rowAt(view, line, line.from);
  const end = rowAt(view, line, line.to);
  if (!start || !end) return { pos: line.from, assoc: 1 };
  const inFirstRow = compareRows(row, start) === 0;
  // What is concealed at the start, such as "## ", takes no room but comes first
  if (inFirstRow && x <= start.left + 1) return { pos: line.from, assoc: 1 };
  // A line that only shows its picture is entered at the start as well
  if (compareRows(start, end) === 0 && Math.abs(start.left - end.left) < 1) {
    return { pos: line.from, assoc: 1 };
  }

  const rowOf = (pos: number) => rowAt(view, line, pos) ?? start;
  const found = lastWhere(line, (pos) => {
    const order = compareRows(rowOf(pos), row);
    return order < 0 || (order === 0 && rowOf(pos).left <= x + 0.5);
  });
  if (found === null) return { pos: line.from, assoc: 1 };
  const pos = characterAt(line, found);
  if (pos === line.to) return { pos, assoc: -1 };
  const next = line.from + findClusterBreak(line.text, pos - line.from, true);
  // Left of where the row starts
  if (compareRows(rowOf(pos), row) < 0) return { pos: next, assoc: 1 };
  if (kind === "block") return { pos, assoc: 1 };
  const after = view.coordsAtPos(next, -1);
  const nearer = after && compareRows(after, row) === 0 && after.left - x < x - rowOf(pos).left;
  return nearer ? { pos: next, assoc: -1 } : { pos, assoc: 1 };
}

/** One row up or down, as close to `x` as it goes; null at the top or bottom of the note. */
export function moveByRow(
  view: EditorView,
  from: Spot,
  forward: boolean,
  x: number,
  kind: CursorKind,
): Spot | null {
  const { state } = view;
  const { doc } = state;
  const line = doc.lineAt(from.pos);
  const collapsed = getCollapsedBlockAtLine(state, line.number);

  const row = collapsed ? null : rowAt(view, line, from.pos, from.assoc);
  if (row) {
    const rowOf = (pos: number) => rowAt(view, line, pos) ?? row;
    const edge = lastWhere(line, (pos) => {
      const order = compareRows(rowOf(pos), row);
      return forward ? order <= 0 : order < 0;
    });
    const beside = forward ? (edge ?? line.from) + 1 : edge;
    if (beside !== null && beside <= line.to && compareRows(rowOf(beside), row) !== 0) {
      return spotInRow(view, line, rowOf(beside), x, kind);
    }
  }

  const number = line.number + (forward ? 1 : -1);
  if (number < 1 || number > doc.lines || doc.line(number).from < hiddenEnd(state)) return null;
  const block = getCollapsedBlockAtLine(state, number);
  if (block) {
    const inside = line.number >= block.startLine && line.number <= block.endLine;
    const entry = inside ? number : forward ? block.startLine : block.endLine;
    return { pos: doc.line(entry).from, assoc: 1 };
  }
  const target = doc.line(number);
  const edge = rowAt(view, target, forward ? target.from : target.to);
  if (edge) return spotInRow(view, target, edge, x, kind);
  return { pos: target.from + Math.min(target.length, from.pos - line.from), assoc: 1 };
}

/** Distance of the cursor from the left edge of the text. */
export function columnAt(view: EditorView, spot: Spot): number {
  const row = rowAt(view, view.state.doc.lineAt(spot.pos), spot.pos, spot.assoc);
  return row ? row.left - view.contentDOM.getBoundingClientRect().left : 0;
}

/**
 * Moves by a part of what fits on the screen. Pictures count with their height, so a page is a page
 * also where a few lines fill it.
 */
export function moveByScreen(view: EditorView, from: number, forward: boolean, part: number): number {
  const { state } = view;
  const { doc } = state;
  const line = doc.lineAt(from);
  const distance = view.scrollDOM.clientHeight * part;
  const block = view.lineBlockAt(from);
  const height = forward ? block.top + distance : block.top - distance;
  let target = doc.lineAt(view.lineBlockAtHeight(height).from);
  if (target.number === line.number) {
    // One paragraph taller than that: go through its rows
    const rows = Math.max(1, Math.floor(distance / view.defaultLineHeight));
    let spot: Spot = { pos: from, assoc: 1 };
    const x = view.contentDOM.getBoundingClientRect().left + columnAt(view, spot);
    for (let i = 0; i < rows; i++) spot = moveByRow(view, spot, forward, x, "block") ?? spot;
    return spot.pos;
  }
  if (target.from < hiddenEnd(state)) target = doc.lineAt(hiddenEnd(state));
  const collapsed = getCollapsedBlockAtLine(state, target.number);
  if (collapsed) return doc.line(forward ? collapsed.startLine : collapsed.endLine).from;
  return target.from + Math.min(target.length, from - line.from);
}

function moveRange(view: EditorView, range: SelectionRange, forward: boolean): SelectionRange {
  const from: Spot = { pos: range.head, assoc: range.assoc < 0 ? -1 : 1 };
  const goal = range.goalColumn ?? columnAt(view, from);
  const x = view.contentDOM.getBoundingClientRect().left + goal;
  const to = moveByRow(view, from, forward, x, "bar");
  if (to) return EditorSelection.cursor(to.pos, to.assoc, undefined, goal);
  // Like everywhere on the Mac, the last step goes to the very start or end
  const { doc } = view.state;
  return EditorSelection.cursor(forward ? doc.length : hiddenEnd(view.state), forward ? -1 : 1);
}

const rowCommand =
  (forward: boolean, extend: boolean): Command =>
  (view) => {
    const { state } = view;
    const ranges = state.selection.ranges.map((range) => {
      if (!extend && !range.empty) return EditorSelection.cursor(forward ? range.to : range.from);
      const moved = moveRange(view, range, forward);
      return extend
        ? EditorSelection.range(range.anchor, moved.head, moved.goalColumn, undefined, moved.assoc)
        : moved;
    });
    view.dispatch({
      selection: EditorSelection.create(ranges, state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  };

export const cursorRowUp = rowCommand(false, false);
export const cursorRowDown = rowCommand(true, false);
export const selectRowUp = rowCommand(false, true);
export const selectRowDown = rowCommand(true, true);
