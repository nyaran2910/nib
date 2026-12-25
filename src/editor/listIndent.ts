import { syntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { getFrontmatterEndLine } from "./lines";
import { listIndentRanges } from "./listIndentRanges";

const indentMark = Decoration.mark({ class: "cm-rm-list-indent" });

function decorations(view: EditorView): DecorationSet {
  const fmEnd = getFrontmatterEndLine(view.state);
  const ranges = new Map<number, ReturnType<typeof indentMark.range>>();
  for (const { from, to } of view.visibleRanges) {
    for (const indent of listIndentRanges(view.state, from, to, fmEnd)) {
      ranges.set(indent.from, indentMark.range(indent.from, indent.to));
    }
  }
  return Decoration.set([...ranges.values()], true);
}

const listIndentPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private canvas: HTMLCanvasElement;
    constructor(view: EditorView) {
      this.decorations = decorations(view);
      this.canvas = view.dom.ownerDocument.createElement("canvas");
      this.measure(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = decorations(update.view);
      }
      if (update.geometryChanged || update.transactions.some((tr) => tr.reconfigured)) {
        this.measure(update.view);
      }
    }
    measure(view: EditorView) {
      // Measure the actual proportional-font space, not a digit/ch approximation.
      // Keep the text's existing font size/line height, so selection and caret
      // geometry remain ordinary text even while its spaces get wider.
      view.requestMeasure({
        key: this,
        read: (v) => {
          const context = this.canvas.getContext("2d");
          if (!context) return null;
          const style = getComputedStyle(v.contentDOM);
          context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const wordSpacing = parseFloat(style.wordSpacing) || 0;
          const letterSpacing = parseFloat(style.letterSpacing) || 0;
          return { width: context.measureText(" ").width + wordSpacing + letterSpacing, wordSpacing };
        },
        write: (metrics, v) => {
          if (!metrics || !(metrics.width > 0)) return;
          const host = v.dom.parentElement;
          if (!host) return;
          const value = `${metrics.width}px`;
          const spacing = `${metrics.wordSpacing}px`;
          if (host.style.getPropertyValue("--nib-list-space-width") !== value ||
              host.style.getPropertyValue("--nib-list-original-word-spacing") !== spacing) {
            host.style.setProperty("--nib-list-space-width", value);
            host.style.setProperty("--nib-list-original-word-spacing", spacing);
            v.requestMeasure();
          }
        },
      });
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export function createListIndentExtension(width: number): Extension {
  const scale = Number.isFinite(width) ? Math.max(0.5, Math.min(4, width)) : 2;
  return [
    listIndentPlugin,
    EditorView.editorAttributes.compute([EditorState.tabSize], (state) => ({
      style: `--nib-list-indent-width: ${scale}; --nib-list-tab-size: ${state.tabSize}`,
    })),
  ];
}

/** Typography can change with settings without changing a note's editor state. */
export function refreshListIndentMetrics(view: EditorView) {
  view.plugin(listIndentPlugin)?.measure(view);
}
