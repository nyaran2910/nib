import assert from "node:assert/strict";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { indentUnit } from "@codemirror/language";
import { listIndentRanges } from "../src/editor/listIndentRanges.ts";

const doc = [
  "---",
  "items:",
  "  - frontmatter",
  "---",
  "",
  "- root",
  "  - child",
  "    1. number",
  "       continuation",
  "  - [ ] task",
  "    task continuation",
  "",
  "    separate paragraph",
  "  - fenced",
  "    ```txt",
  "    - inside code",
  "    ```",
  "",
  "End list here.",
  "",
  "  ordinary root paragraph",
  "",
  "    - indented code outside",
  "",
  "> - quoted",
  ">   - subquoted",
  "",
  "1. numbered root",
  "   1. nested number",
  "",
  "- tab root",
  "\t- tab child",
  "\t  - more nested",
].join("\n");

const state = EditorState.create({
  doc,
  extensions: [markdown({ base: markdownLanguage, extensions: [GFM] }), indentUnit.of("  ")],
});
const summarize = (ranges) => ranges.map(({ from, to }) => [
  state.doc.lineAt(from).number,
  from - state.doc.lineAt(from).from,
  state.doc.sliceString(from, to),
]);
const expected = [
  [7, 0, "  "],
  [8, 0, "    "],
  [9, 0, "       "],
  [10, 0, "  "],
  [11, 0, "    "],
  [13, 0, "    "],
  [14, 0, "  "],
  [26, 2, "  "],
  [29, 0, "   "],
  [32, 0, "\t"],
  [33, 0, "\t  "],
];
assert.deepEqual(summarize(listIndentRanges(state, 0, state.doc.length, 4)), expected);
// Viewport starting inside a nested list still recognizes continuation and code boundaries.
assert.deepEqual(summarize(listIndentRanges(state, state.doc.line(8).from, state.doc.line(16).to, 4)),
  expected.filter(([n]) => n >= 8 && n <= 16));
// Decorations describe ranges only: they do not mutate source or indent unit.
assert.equal(state.doc.toString(), doc);
assert.equal(state.facet(indentUnit), "  ");
const plain = EditorState.create({ doc: "- root\n  - child" });
assert.deepEqual(listIndentRanges(plain, 0, plain.doc.length), []);
console.log("List indentation ranges passed (nested unordered, ordered, tasks, tabs, continuation, quote prefixes, no frontmatter/code/prose edits).");
