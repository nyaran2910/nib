import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

export interface IndentRange {
  from: number;
  to: number;
}

/** Actual whitespace ranges of parsed Markdown lists; no document edits or marker replacements. */
export function listIndentRanges(
  state: EditorState,
  from: number,
  to: number,
  frontmatterEndLine = 0,
): IndentRange[] {
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  const listLines = new Set<number>();
  const codeLines = new Set<number>();
  const markerLines = new Set<number>();
  const collect = (lines: Set<number>, start: number, end: number) => {
    const a = Math.max(first, state.doc.lineAt(start).number);
    const b = Math.min(last, state.doc.lineAt(Math.max(start, end - 1)).number);
    for (let n = a; n <= b; n++) lines.add(n);
  };
  syntaxTree(state).iterate({
    from: state.doc.line(first).from,
    to: state.doc.line(last).to,
    enter(node) {
      if (node.name === "CodeBlock" || node.name === "FencedCode") {
        collect(codeLines, node.from, node.to);
        return false;
      }
      if (node.name === "ListItem") collect(listLines, node.from, node.to);
      if (node.name === "ListMark") markerLines.add(state.doc.lineAt(node.from).number);
    },
  });

  const result: IndentRange[] = [];
  for (const n of [...listLines].sort((a, b) => a - b)) {
    if (n <= frontmatterEndLine || (codeLines.has(n) && !markerLines.has(n))) continue;
    const line = state.doc.line(n);
    if (!line.text.trim()) continue;
    // Keep any leading quote-prefix separator at its normal width; whitespace
    // surrounding those prefixes can still represent list indentation.
    let pos = 0;
    while (pos < line.length) {
      const start = pos;
      while (line.text[pos] === " " || line.text[pos] === "\t") pos++;
      if (pos > start) result.push({ from: line.from + start, to: line.from + pos });
      if (line.text[pos] !== ">") break;
      pos++;
      if (line.text[pos] === " " || line.text[pos] === "\t") pos++;
    }
  }
  return result;
}
