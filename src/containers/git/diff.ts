import { presentableDiff } from "@codemirror/merge";

export interface DiffPart {
  text: string;
  changed: boolean;
}

export type DiffRow =
  | { kind: "same" | "add" | "del"; line: number; parts: DiffPart[] }
  | { kind: "gap"; count: number };

export interface Diff {
  rows: DiffRow[];
  added: number;
  removed: number;
}

/** Equal lines shown around a change */
const CONTEXT = 3;
/** More than anyone reads, and enough to make the panel slow */
const MAX_ROWS = 3000;
/** Pairs of lines compared at most; beyond that the part counts as rewritten */
const MAX_PAIRS = 4_000_000;

/** The line break at the end of a file is not a line of its own. */
function toLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

/** Pairs of equal lines that keep as much of both texts as possible, in order. */
function matchLines(a: string[], b: string[]): Array<[number, number]> {
  const pairs: Array<[number, number]> = [];
  let start = 0;
  let [endA, endB] = [a.length, b.length];
  while (start < endA && start < endB && a[start] === b[start]) pairs.push([start, start++]);
  const tail: Array<[number, number]> = [];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) tail.push([--endA, --endB]);

  const [rows, cols] = [endA - start, endB - start];
  if (rows > 0 && cols > 0 && rows * cols <= MAX_PAIRS) {
    // How many lines can still be matched from here on
    const width = cols + 1;
    const left = new Uint32Array((rows + 1) * width);
    for (let r = rows - 1; r >= 0; r--) {
      for (let c = cols - 1; c >= 0; c--) {
        left[r * width + c] =
          a[start + r] === b[start + c]
            ? left[(r + 1) * width + c + 1] + 1
            : Math.max(left[(r + 1) * width + c], left[r * width + c + 1]);
      }
    }
    for (let r = 0, c = 0; r < rows && c < cols; ) {
      if (a[start + r] === b[start + c]) pairs.push([start + r++, start + c++]);
      else if (left[(r + 1) * width + c] >= left[r * width + c + 1]) r++;
      else c++;
    }
  }
  return [...pairs, ...tail.reverse()];
}

/** Lines of one side of a rewritten part, with what changed inside each marked. */
function changedRows(
  kind: "add" | "del",
  lines: string[],
  first: number,
  changes: Array<[number, number]>,
): DiffRow[] {
  let offset = 0;
  return lines.map((text, at) => {
    const parts: DiffPart[] = [];
    let done = 0;
    const push = (end: number, changed: boolean) => {
      if (end > done) parts.push({ text: text.slice(done, end), changed });
      done = Math.max(done, end);
    };
    for (const [from, to] of changes) {
      if (to <= offset || from >= offset + text.length) continue;
      push(from - offset, false);
      push(Math.min(text.length, to - offset), true);
    }
    push(text.length, false);
    // Marking all of a line says no more than its colour does
    if (parts.length === 1) parts[0].changed = false;
    offset += text.length + 1;
    return { kind, line: first + at, parts };
  });
}

/** Compares two texts line by line, leaving out what is far from any change. */
export function diffTexts(before: string, after: string): Diff {
  const a = toLines(before);
  const b = toLines(after);
  const diff: Diff = { rows: [], added: 0, removed: 0 };
  let same: DiffRow[] = [];

  const flushSame = (last: boolean) => {
    const head = diff.rows.length === 0 ? 0 : CONTEXT;
    const tail = last ? 0 : CONTEXT;
    const hidden = same.length - head - tail;
    diff.rows = diff.rows.concat(
      hidden <= 1
        ? same
        : [...same.slice(0, head), { kind: "gap", count: hidden }, ...same.slice(same.length - tail)],
    );
    same = [];
  };

  let [atA, atB] = [0, 0];
  const ends: Array<[number, number]> = [[a.length, b.length]];
  for (const [nextA, nextB] of [...matchLines(a, b), ...ends]) {
    if (nextA > atA || nextB > atB) {
      flushSame(false);
      const [old, now] = [a.slice(atA, nextA), b.slice(atB, nextB)];
      const changes =
        old.length > 0 && now.length > 0
          ? presentableDiff(old.join("\n"), now.join("\n"), { scanLimit: 500, timeout: 200 })
          : [];
      diff.rows = diff.rows.concat(
        changedRows("del", old, atA + 1, changes.map((c) => [c.fromA, c.toA])),
        changedRows("add", now, atB + 1, changes.map((c) => [c.fromB, c.toB])),
      );
      diff.removed += old.length;
      diff.added += now.length;
    }
    if (nextB < b.length && nextA < a.length) {
      same.push({ kind: "same", line: nextB + 1, parts: [{ text: b[nextB], changed: false }] });
    }
    [atA, atB] = [nextA + 1, nextB + 1];
  }
  if (diff.rows.length > 0) flushSame(true);
  if (diff.rows.length > MAX_ROWS) {
    const count = diff.rows.length - MAX_ROWS;
    diff.rows = [...diff.rows.slice(0, MAX_ROWS), { kind: "gap", count }];
  }
  return diff;
}
