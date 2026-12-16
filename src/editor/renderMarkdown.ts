import { syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, StateField, type EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import katex from "katex";
import { t } from "../i18n";
import { readImageDataUrl, resolveImageSrc, type RenderMode } from "../state/ipc";
import { isMobileUI } from "../utils/longPress";
import { embedField, notePath } from "./embeds";
import { createHiddenFrontmatter } from "./frontmatter";
import { bareHref, readLink } from "./links";
import {
  activeLinesMayChange,
  getActiveLines,
  getFencedBlocks,
  getFrontmatterEndLine,
  mobileFocusTracking,
} from "./lines";

const KATEX_MACROS: Record<string, string> = {
  "\\R": "\\mathbb{R}",
  "\\N": "\\mathbb{N}",
  "\\Z": "\\mathbb{Z}",
  "\\Q": "\\mathbb{Q}",
  "\\C": "\\mathbb{C}",
};

function renderKatexInto(target: HTMLElement, tex: string, displayMode: boolean): void {
  const cleaned = tex.trim();
  if (!cleaned) return;
  try {
    katex.render(cleaned, target, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      output: "htmlAndMathml",
      macros: KATEX_MACROS,
    });
  } catch {
    target.textContent = cleaned;
  }
}

const CIRCLED_LEVELS = ["", "①", "②", "③", "④", "⑤", "⑥"];

class HeadingBadgeWidget extends WidgetType {
  constructor(readonly level: number) {
    super();
  }
  eq(other: HeadingBadgeWidget): boolean {
    return this.level === other.level;
  }
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = `cm-rm-h-badge cm-rm-h-badge-${this.level}`;
    span.textContent = CIRCLED_LEVELS[this.level] ?? `H${this.level}`;
    return span;
  }
}

class BulletWidget extends WidgetType {
  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-rm-bullet";
    span.textContent = "•";
    return span;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked && this.pos === other.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-rm-checkbox";
    input.checked = this.checked;
    input.setAttribute("aria-label", "Toggle task");
    input.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const next = this.checked ? "[ ]" : "[x]";
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 3, insert: next },
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CodeLangWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }

  eq(other: CodeLangWidget): boolean {
    return this.lang === other.lang;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-rm-code-lang";
    span.textContent = this.lang || "code";
    return span;
  }
}

class HrWidget extends WidgetType {
  toDOM(): HTMLElement {
    const hr = document.createElement("span");
    hr.className = "cm-rm-hr";
    return hr;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode = false,
    readonly editPos = 0,
  ) {
    super();
  }
  eq(other: InlineMathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.displayMode === other.displayMode &&
      this.editPos === other.editPos
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = this.displayMode ? "cm-rm-math-inline is-display" : "cm-rm-math-inline";
    renderKatexInto(el, this.tex, this.displayMode);
    el.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (!view.state.selection.main.empty) return;
      const pos = Math.min(this.editPos, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
    });
    return el;
  }
}

class BlockMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly editPos = 0,
  ) {
    super();
  }
  eq(other: BlockMathWidget): boolean {
    return this.tex === other.tex && this.editPos === other.editPos;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-rm-math-block";
    renderKatexInto(wrap, this.tex, true);
    wrap.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (!view.state.selection.main.empty) return;
      const pos = Math.min(this.editPos, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
    });
    return wrap;
  }
}

/** A picture gets its height when it has loaded, which the editor does not notice by itself. */
const imageSizes = new WeakMap<HTMLElement, ResizeObserver>();

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly rawSrc: string,
    readonly alt: string,
    readonly activeFilePath: string | null,
    readonly rootDir: string | null,
    /** Set when the picture takes the place of its line: a click there puts the cursor here */
    readonly editPos: number | null = null,
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return this.src === other.src && this.alt === other.alt && this.editPos === other.editPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const { editPos } = this;
    // In place of a line it has to stay inline: a block inside the line would leave an empty row
    // above and below it
    const wrapper: HTMLElement = document.createElement(editPos === null ? "div" : "span");
    wrapper.className = editPos === null ? "cm-rm-image-widget" : "cm-rm-image-widget is-line";
    if (editPos !== null) {
      wrapper.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
        if (!view.state.selection.main.empty) return;
        view.dispatch({ selection: { anchor: Math.min(editPos, view.state.doc.length) } });
        view.focus();
      });
    }

    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";

    let triedFallback = false;
    img.onerror = () => {
      if (!triedFallback && !/^(https?:|data:|blob:)/i.test(this.rawSrc)) {
        triedFallback = true;
        let localPath = this.rawSrc.trim().replace(/^\.\//, "");
        if (!localPath.startsWith("/") && !localPath.startsWith("file://")) {
          const baseDir = this.activeFilePath
            ? this.activeFilePath.slice(0, this.activeFilePath.lastIndexOf("/"))
            : this.rootDir;
          if (baseDir) {
            localPath = `${baseDir}/${localPath}`;
          }
        }
        readImageDataUrl(localPath)
          .then((dataUrl) => {
            img.src = dataUrl;
          })
          .catch(() => {
            img.remove();
            const err = document.createElement("div");
            err.className = "cm-rm-image-error";
            err.textContent = t("Image unavailable: {path}", { path: this.rawSrc });
            wrapper.prepend(err);
          });
        return;
      }
      img.remove();
      const err = document.createElement("div");
      err.className = "cm-rm-image-error";
      err.textContent = t("Image unavailable: {path}", { path: this.rawSrc });
      wrapper.prepend(err);
    };
    wrapper.appendChild(img);

    if (this.alt) {
      const caption = document.createElement("div");
      caption.className = "cm-rm-image-caption";
      caption.textContent = this.alt;
      wrapper.appendChild(caption);
    }

    const observer = new ResizeObserver(() => view.requestMeasure());
    observer.observe(wrapper);
    imageSizes.set(wrapper, observer);
    return wrapper;
  }

  destroy(dom: HTMLElement): void {
    imageSizes.get(dom)?.disconnect();
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const IMAGE_REGEX = /!\[([^\]]*)\]\(([^)"\n]+?)(?:\s+"[^"]*")?\)/g;
/** A line with one picture and nothing else, which the picture takes the place of */
const IMAGE_LINE_REGEX = /^\s*!\[([^\]]*)\]\(([^)"\n]+?)(?:\s+"[^"]*")?\)\s*$/;
export const isImageLine = (text: string): boolean => IMAGE_LINE_REGEX.test(text);
const INLINE_TAG_REGEX = /(^|\s)(#[A-Za-z0-9_\-/]+)/g;
const STANDALONE_BLOCK_MATH_REGEX = /^\$\$(.+?)\$\$$/;
const DISPLAY_INLINE_MATH_REGEX = /\$\$([^$\n]+?)\$\$/g;
const INLINE_MATH_REGEX = /(?<![A-Za-z0-9\\$])\$(?!\$|\s)([^$\n]+?)(?<!\s|\\)\$(?![A-Za-z0-9$])/g;
const ESCAPE_REGEX = /\\[!-/:-@[-`{-~]/g;
const HR_LINE_REGEX = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

function getBlockMathLines(state: EditorState, maxLine: number, fmEndLine: number): Set<number> {
  const out = new Set<number>();
  let inCode = false;
  let mathStartLine = -1;
  const limit = Math.min(state.doc.lines, maxLine);

  for (let ln = Math.max(1, fmEndLine + 1); ln <= limit; ln++) {
    const trimmed = state.doc.line(ln).text.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      if (mathStartLine === -1) inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    if (mathStartLine === -1) {
      if (STANDALONE_BLOCK_MATH_REGEX.test(trimmed)) {
        out.add(ln);
      } else if (trimmed === "$$" || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$"))) {
        mathStartLine = ln;
        out.add(ln);
      }
    } else {
      out.add(ln);
      if (trimmed === "$$" || trimmed.endsWith("$$")) {
        mathStartLine = -1;
      }
    }
  }
  return out;
}

function getFencedCodeLines(state: EditorState, maxLine: number): Set<number> {
  const out = new Set<number>();
  for (const block of getFencedBlocks(state, maxLine)) {
    for (let ln = block.startLine; ln <= block.endLine; ln++) out.add(ln);
  }
  return out;
}

interface ImagePreviews {
  decorations: DecorationSet;
  /** Lines holding nothing but a picture */
  imageLines: number[];
  /** Which of those show the picture in place of their text, i.e. have no cursor */
  replaced: string;
}

const replacedImageLines = (state: EditorState, imageLines: number[]): string => {
  const active = getActiveLines(state);
  return imageLines.filter((ln) => !active.has(ln)).join(",");
};

/**
 * Pictures. One alone on its line is drawn in place of the line, until the cursor comes to it;
 * the Markdown then shows with the picture under it, as it does for pictures among other text.
 */
function createImagePreviewField(
  getActiveFilePath: () => string | null,
  getRootDir: () => string | null,
): StateField<ImagePreviews> {
  const build = (state: EditorState): ImagePreviews => {
    const builder = new RangeSetBuilder<Decoration>();
    const activeFile = getActiveFilePath();
    const rootDir = getRootDir();
    const fmEnd = getFrontmatterEndLine(state);
    const fencedLines = getFencedCodeLines(state, state.doc.lines);
    const activeLines = getActiveLines(state);
    const imageLines: number[] = [];

    for (let lineNo = Math.max(1, fmEnd + 1); lineNo <= state.doc.lines; lineNo++) {
      if (fencedLines.has(lineNo)) continue;
      const line = state.doc.line(lineNo);
      const alone = IMAGE_LINE_REGEX.exec(line.text);
      const aloneSrc = alone?.[2].trim();
      if (alone && aloneSrc) {
        imageLines.push(lineNo);
        if (!activeLines.has(lineNo)) {
          builder.add(
            line.from,
            line.to,
            Decoration.replace({
              widget: new ImagePreviewWidget(
                resolveImageSrc(aloneSrc, activeFile, rootDir),
                aloneSrc,
                alone[1] ?? "",
                activeFile,
                rootDir,
                line.to,
              ),
            }),
          );
          continue;
        }
      }
      IMAGE_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = IMAGE_REGEX.exec(line.text)) !== null) {
        const alt = match[1] ?? "";
        const rawSrc = (match[2] ?? "").trim();
        if (!rawSrc) continue;
        const resolved = resolveImageSrc(rawSrc, activeFile, rootDir);
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new ImagePreviewWidget(resolved, rawSrc, alt, activeFile, rootDir),
            block: true,
            side: 1,
          }),
        );
      }
    }

    return {
      decorations: builder.finish(),
      imageLines,
      replaced: imageLines.filter((ln) => !activeLines.has(ln)).join(","),
    };
  };

  return StateField.define<ImagePreviews>({
    create: build,
    update(previews, tr) {
      if (tr.docChanged) return build(tr.state);
      // Moving the cursor only matters when it reaches or leaves a picture's line
      if (!activeLinesMayChange(tr)) return previews;
      const replaced = replacedImageLines(tr.state, previews.imageLines);
      return replaced === previews.replaced ? previews : build(tr.state);
    },
    provide: (f) => EditorView.decorations.from(f, (previews) => previews.decorations),
  });
}

/**
 * Block display math (`$$\n...\n$$` and standalone single-line `$$...$$`) rendered via a StateField.
 * Uses inline (non-`block: true`) replacements so CodeMirror vertical cursor motion (hjkl / arrow keys)
 * can land directly on collapsed math blocks and immediately reveal raw LaTeX instead of skipping them.
 */
function buildBlockMathDecorations(state: EditorState): DecorationSet {
  const activeLines = getActiveLines(state);
  const fmEnd = getFrontmatterEndLine(state);
  const builder = new RangeSetBuilder<Decoration>();

  let inCode = false;
  let mathStartLine = -1;
  let mathLines: string[] = [];

  for (let ln = Math.max(1, fmEnd + 1); ln <= state.doc.lines; ln++) {
    const line = state.doc.line(ln);
    const trimmed = line.text.trim();

    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      if (mathStartLine === -1) inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    if (mathStartLine === -1) {
      const singleMatch = trimmed.match(STANDALONE_BLOCK_MATH_REGEX);
      if (singleMatch && singleMatch[1].trim().length > 0) {
        if (!activeLines.has(ln)) {
          builder.add(
            line.from,
            line.to,
            Decoration.replace({
              widget: new BlockMathWidget(singleMatch[1].trim(), line.from + 2),
            }),
          );
        }
        continue;
      }

      if (trimmed === "$$" || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$"))) {
        mathStartLine = ln;
        mathLines = [];
        const firstBody = trimmed.slice(2).trim();
        if (firstBody) mathLines.push(firstBody);
      }
    } else {
      const isClosing = trimmed === "$$" || trimmed.endsWith("$$");
      if (isClosing) {
        if (trimmed !== "$$") {
          const lastBody = trimmed.slice(0, -2).trim();
          if (lastBody) mathLines.push(lastBody);
        }
        let isActive = false;
        for (let k = mathStartLine; k <= ln; k++) {
          if (activeLines.has(k)) {
            isActive = true;
            break;
          }
        }
        const tex = mathLines.join("\n").trim();
        if (!isActive && tex.length > 0) {
          const startLineObj = state.doc.line(mathStartLine);
          const editPos =
            mathStartLine + 1 <= ln ? state.doc.line(mathStartLine + 1).from : startLineObj.from + 2;
          builder.add(
            startLineObj.from,
            line.to,
            Decoration.replace({
              widget: new BlockMathWidget(tex, editPos),
            }),
          );
        }
        mathStartLine = -1;
        mathLines = [];
      } else {
        mathLines.push(line.text);
      }
    }
  }

  return builder.finish();
}

const blockMathField = StateField.define<DecorationSet>({
  create(state) {
    return buildBlockMathDecorations(state);
  },
  update(decos, tr) {
    return activeLinesMayChange(tr) ? buildBlockMathDecorations(tr.state) : decos;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The lines that a formula or a plugin's block stands in for, if this is one of them. */
export function getCollapsedBlockAtLine(
  state: EditorState,
  lineNumber: number,
): { startLine: number; endLine: number } | null {
  if (lineNumber < 1 || lineNumber > state.doc.lines) return null;
  const line = state.doc.line(lineNumber);
  let found: { startLine: number; endLine: number } | null = null;
  for (const field of [blockMathField, embedField]) {
    state.field(field, false)?.between(line.from, line.to, (from, to) => {
      if (found) return false;
      const startLine = state.doc.lineAt(from).number;
      const endLine = state.doc.lineAt(to).number;
      if (lineNumber >= startLine && lineNumber <= endLine) found = { startLine, endLine };
    });
  }
  return found;
}

function buildInlineDecorations(view: EditorView, mode: "rich" | "minimal"): DecorationSet {
  const { state } = view;
  const activeLines = getActiveLines(state);
  const fmEndLine = getFrontmatterEndLine(state);
  const items: Array<{ from: number; to: number; deco: Decoration; isMath?: boolean }> = [];
  const allInlineMathSpans: Array<[number, number]> = [];
  const styledLines = new Set<string>();
  const maxVisibleLine = view.visibleRanges.reduce(
    (max, r) => Math.max(max, state.doc.lineAt(r.to).number),
    1,
  );
  // Deterministically compute all fenced code & block math lines from line 1 so partial viewports never leak math/links
  const codeBlockLines = getFencedCodeLines(state, maxVisibleLine);
  const blockMathLines = getBlockMathLines(state, maxVisibleLine, fmEndLine);
  const inlineCodeSpans: Array<[number, number]> = [];
  const addressSpans: Array<[number, number]> = [];
  const minimal = mode === "minimal";

  const addLineClass = (lineFrom: number, cls: string) => {
    const key = `${lineFrom}:${cls}`;
    if (styledLines.has(key)) return;
    styledLines.add(key);
    items.push({ from: lineFrom, to: lineFrom, deco: Decoration.line({ class: cls }) });
  };

  // Style YAML frontmatter cleanly and prevent Markdown from misparsing `---` as Setext/HR/Link
  if (fmEndLine > 0) {
    for (let ln = 1; ln <= fmEndLine; ln++) {
      codeBlockLines.add(ln);
      const line = state.doc.line(ln);
      const cls = ["cm-rm-fm-line"];
      if (ln === 1) cls.push("cm-rm-fm-start");
      if (ln === fmEndLine) cls.push("cm-rm-fm-end");
      addLineClass(line.from, cls.join(" "));
      if (!activeLines.has(ln) && (ln === 1 || ln === fmEndLine)) {
        items.push({
          from: line.from,
          to: line.to,
          deco: Decoration.mark({ class: "cm-rm-fm-fence" }),
        });
      }
    }
  }

  const tree = syntaxTree(state);

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        const startLine = state.doc.lineAt(node.from);
        const endLine = state.doc.lineAt(node.to);

        // Never apply Markdown decorations inside YAML frontmatter or display math blocks. The
        // document itself also starts there, so a node reaching further only passes on to its parts.
        const inFrontmatter = fmEndLine > 0 && startLine.number <= fmEndLine;
        const inMath = blockMathLines.has(startLine.number);
        if (inFrontmatter || inMath) {
          const reachesOut = inFrontmatter
            ? endLine.number > fmEndLine
            : !blockMathLines.has(endLine.number);
          return reachesOut ? undefined : false;
        }

        // Indented 4-space CodeBlock: never apply inline math/tags/links inside
        if (node.name === "CodeBlock") {
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            codeBlockLines.add(ln);
            if (!minimal) {
              const line = state.doc.line(ln);
              addLineClass(line.from, "cm-rm-codeblock-line");
            }
          }
          return false;
        }

        // Multi-line FencedCode block: track code lines in both modes; style card in rich mode.
        // Keep background on active lines too so visual selection never shifts or leaves holes.
        if (node.name === "FencedCode") {
          if (getCollapsedBlockAtLine(state, startLine.number)) return false;
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            codeBlockLines.add(ln);
            if (minimal) continue;
            const line = state.doc.line(ln);
            const classes = ["cm-rm-codeblock-line"];
            if (ln === startLine.number) classes.push("cm-rm-codeblock-start");
            if (ln === endLine.number) classes.push("cm-rm-codeblock-end");
            addLineClass(line.from, classes.join(" "));

            if (activeLines.has(ln)) continue;

            if (ln === startLine.number) {
              const lang = line.text.trim().replace(/^`{3,}|^~{3,}/, "").trim();
              items.push({
                from: line.from,
                to: line.to,
                deco: Decoration.replace({ widget: new CodeLangWidget(lang) }),
              });
            } else if (ln === endLine.number && /^(`{3,}|~{3,})\s*$/.test(line.text.trim())) {
              items.push({
                from: line.from,
                to: line.to,
                deco: Decoration.replace({}),
              });
            }
          }
          return false;
        }

        // Tables (rendered in both rich & minimal)
        if (node.name === "Table") {
          for (let ln = startLine.number; ln <= endLine.number; ln++) {
            const line = state.doc.line(ln);
            addLineClass(line.from, "cm-rm-table-line");
          }
          return;
        }

        // Blockquotes (rich mode only): keep the bar on active lines too so consecutive
        // `>` lines stay connected as one continuous bar without shifting text.
        if (!minimal && node.name === "Blockquote") {
          if (node.node.parent?.name === "Blockquote") return;
          const firstVis = Math.max(startLine.number, state.doc.lineAt(from).number);
          const lastVis = Math.min(endLine.number, state.doc.lineAt(to).number);
          for (let ln = firstVis; ln <= lastVis; ln++) {
            const line = state.doc.line(ln);
            const classes = ["cm-rm-quote-line"];
            if (ln === startLine.number) classes.push("cm-rm-quote-start");
            if (ln === endLine.number) classes.push("cm-rm-quote-end");
            addLineClass(line.from, classes.join(" "));
          }
          return;
        }

        // Active cursor line stays raw Markdown
        if (activeLines.has(startLine.number)) return;

        // Hide raw ![alt](url) markdown syntax on inactive lines (both rich & minimal). A picture
        // alone on its line takes the place of the whole line instead.
        if (node.name === "Image") {
          if (!isImageLine(startLine.text)) {
            items.push({ from: node.from, to: node.to, deco: Decoration.replace({}) });
          }
          return false;
        }

        // ATX Headings
        if (node.name.startsWith("ATXHeading")) {
          const levelNum = Number(node.name.slice("ATXHeading".length)) || 1;
          addLineClass(startLine.from, minimal ? `cm-rm-min-h${levelNum}` : `cm-rm-h${levelNum}`);
          const text = state.doc.sliceString(node.from, node.to);
          const match = text.match(/^(#{1,6}\s+)/);
          if (match) {
            items.push({
              from: node.from,
              to: node.from + match[1].length,
              deco: minimal
                ? Decoration.replace({ widget: new HeadingBadgeWidget(levelNum) })
                : Decoration.replace({}),
            });
          }
          return;
        }

        // Prevent `text\n---` from looking like a SetextHeading2 when `---` is used as a horizontal rule
        if (node.name === "SetextHeading2") {
          for (let ln = startLine.number; ln < endLine.number; ln++) {
            const line = state.doc.line(ln);
            addLineClass(line.from, "cm-rm-setext-reset");
          }
          return;
        }

        // Horizontal rule is handled uniformly per-line below (including `---` directly under text)
        if (node.name === "HorizontalRule") {
          return;
        }

        // Task list checkbox `[ ]` / `[x]` (both rich & minimal)
        if (node.name === "TaskMarker") {
          const raw = state.doc.sliceString(node.from, node.to);
          const checked = /\[[xX]\]/.test(raw);
          items.push({
            from: node.from,
            to: node.to,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, node.from) }),
          });
          if (checked && node.to < startLine.to) {
            items.push({
              from: node.to,
              to: startLine.to,
              deco: Decoration.mark({ class: "cm-rm-task-done" }),
            });
          }
          return;
        }

        // ListMark before TaskMarker (hide `- ` in both modes so checkbox aligns cleanly)
        if (node.name === "ListMark") {
          const marker = state.doc.sliceString(node.from, node.to);
          if (marker === "-" || marker === "*" || marker === "+") {
            const rest = state.doc.sliceString(node.to, Math.min(startLine.to, node.to + 5));
            if (/^\s+\[[ xX]\]/.test(rest)) {
              items.push({
                from: node.from,
                to: Math.min(startLine.to, node.to + 1),
                deco: Decoration.replace({}),
              });
            } else if (!minimal) {
              items.push({
                from: node.from,
                to: node.to,
                deco: Decoration.replace({ widget: new BulletWidget() }),
              });
            }
          }
          return;
        }

        // Remaining decorations are Rich-mode only
        if (minimal) return;

        // `[words](address)` shows the words
        if (node.name === "Link") {
          const link = readLink(state, node.node);
          if (endLine.number !== startLine.number) return;
          if (!link) {
            // Words in brackets are not a link without an address
            const deco = Decoration.mark({ class: "cm-rm-brackets" });
            items.push({ from: node.from, to: node.to, deco });
            return;
          }
          addressSpans.push([link.to, node.to]);
          items.push(
            { from: node.from, to: link.from, deco: Decoration.replace({}) },
            {
              from: link.from,
              to: link.to,
              deco: Decoration.mark({
                class: "cm-rm-link",
                attributes: { "data-href": link.href, title: link.href },
              }),
            },
            { from: link.to, to: node.to, deco: Decoration.replace({}) },
          );
          return;
        }

        // An address by itself, also as `<address>`
        if (node.name === "Autolink") {
          items.push(
            { from: node.from, to: node.from + 1, deco: Decoration.replace({}) },
            { from: node.to - 1, to: node.to, deco: Decoration.replace({}) },
          );
          return;
        }
        if (node.name === "URL") {
          addressSpans.push([node.from, node.to]);
          const text = state.sliceDoc(node.from, node.to);
          const { parent } = node.node;
          if (parent?.name !== "Link") {
            const attributes = { "data-href": bareHref(text) };
            const deco = Decoration.mark({ class: "cm-rm-link", attributes });
            items.push({ from: node.from, to: node.to, deco });
          } else if (node.from < (readLink(state, parent)?.to ?? 0)) {
            // The words of a link can be an address too. Its escapes are not parsed as such.
            for (const { index } of text.matchAll(ESCAPE_REGEX)) {
              const at = node.from + index;
              items.push({ from: at, to: at + 1, deco: Decoration.replace({}) });
            }
          }
          return;
        }

        // `\\_` is an underscore
        if (node.name === "Escape") {
          items.push({ from: node.from, to: node.from + 1, deco: Decoration.replace({}) });
          return;
        }

        // Quote marker `> `
        if (node.name === "QuoteMark") {
          const after = state.doc.sliceString(node.to, node.to + 1);
          const end = after === " " ? node.to + 1 : node.to;
          items.push({ from: node.from, to: end, deco: Decoration.replace({}) });
          return;
        }

        // Inline code `code`
        if (node.name === "InlineCode") {
          inlineCodeSpans.push([node.from, node.to]);
          const raw = state.doc.sliceString(node.from, node.to);
          const ticks = raw.match(/^`+/)?.[0].length ?? 1;
          if (node.to - node.from > ticks * 2) {
            items.push({ from: node.from, to: node.from + ticks, deco: Decoration.replace({}) });
            items.push({
              from: node.from + ticks,
              to: node.to - ticks,
              deco: Decoration.mark({ class: "cm-rm-inline-code" }),
            });
            items.push({ from: node.to - ticks, to: node.to, deco: Decoration.replace({}) });
          }
          return false;
        }

        // Strong **bold**
        if (node.name === "StrongEmphasis") {
          if (node.to - node.from > 4) {
            items.push({ from: node.from, to: node.from + 2, deco: Decoration.replace({}) });
            items.push({
              from: node.from + 2,
              to: node.to - 2,
              deco: Decoration.mark({ class: "cm-rm-strong" }),
            });
            items.push({ from: node.to - 2, to: node.to, deco: Decoration.replace({}) });
          }
          return;
        }

        // Emphasis *italic*
        if (node.name === "Emphasis") {
          if (node.to - node.from > 2) {
            items.push({ from: node.from, to: node.from + 1, deco: Decoration.replace({}) });
            items.push({
              from: node.from + 1,
              to: node.to - 1,
              deco: Decoration.mark({ class: "cm-rm-emphasis" }),
            });
            items.push({ from: node.to - 1, to: node.to, deco: Decoration.replace({}) });
          }
          return;
        }

        // Strikethrough ~~text~~
        if (node.name === "Strikethrough") {
          if (node.to - node.from > 4) {
            items.push({ from: node.from, to: node.from + 2, deco: Decoration.replace({}) });
            items.push({
              from: node.from + 2,
              to: node.to - 2,
              deco: Decoration.mark({ class: "cm-rm-strike" }),
            });
            items.push({ from: node.to - 2, to: node.to, deco: Decoration.replace({}) });
          }
        }
      },
    });

    // Inline math (`$...$` & single-line `$$...$$`) in both rich & minimal, plus `#tags` in rich mode
    const firstLine = state.doc.lineAt(from).number;
    const lastLine = state.doc.lineAt(to).number;
    for (let ln = firstLine; ln <= lastLine; ln++) {
      if (activeLines.has(ln) || codeBlockLines.has(ln)) continue;
      const line = state.doc.line(ln);

      // Skip block math lines (handled by BlockMathField)
      if (blockMathLines.has(ln)) continue;

      // Render standalone horizontal rule lines (`---`, `***`, `___`) even when text is directly above/below
      if (HR_LINE_REGEX.test(line.text)) {
        items.push({
          from: line.from,
          to: line.to,
          deco: Decoration.replace({ widget: new HrWidget() }),
        });
        continue;
      }

      const mathSpans: Array<[number, number]> = [];
      const overlapsInlineCode = (a: number, b: number) =>
        [...inlineCodeSpans, ...addressSpans].some(([cFrom, cTo]) => a < cTo && b > cFrom);

      DISPLAY_INLINE_MATH_REGEX.lastIndex = 0;
      let dm: RegExpExecArray | null;
      while ((dm = DISPLAY_INLINE_MATH_REGEX.exec(line.text)) !== null) {
        const mFrom = line.from + dm.index;
        const mTo = mFrom + dm[0].length;
        if (overlapsInlineCode(mFrom, mTo)) continue;
        mathSpans.push([mFrom, mTo]);
        allInlineMathSpans.push([mFrom, mTo]);
        items.push({
          from: mFrom,
          to: mTo,
          deco: Decoration.replace({ widget: new InlineMathWidget(dm[1] ?? "", true, mFrom + 2) }),
          isMath: true,
        });
      }

      INLINE_MATH_REGEX.lastIndex = 0;
      let im: RegExpExecArray | null;
      while ((im = INLINE_MATH_REGEX.exec(line.text)) !== null) {
        const mFrom = line.from + im.index;
        const mTo = mFrom + im[0].length;
        if (overlapsInlineCode(mFrom, mTo)) continue;
        if (mathSpans.some(([a, b]) => mFrom < b && mTo > a)) continue;
        mathSpans.push([mFrom, mTo]);
        allInlineMathSpans.push([mFrom, mTo]);
        items.push({
          from: mFrom,
          to: mTo,
          deco: Decoration.replace({ widget: new InlineMathWidget(im[1] ?? "", false, mFrom + 1) }),
          isMath: true,
        });
      }

      if (!minimal && !line.text.startsWith("#")) {
        INLINE_TAG_REGEX.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = INLINE_TAG_REGEX.exec(line.text)) !== null) {
          const prefixLen = m[1]?.length ?? 0;
          const tagText = m[2] ?? "";
          const raw = tagText.slice(1);
          if ((raw.length === 3 || raw.length === 6) && /^[0-9a-fA-F]+$/.test(raw)) continue;
          const tagFrom = line.from + m.index + prefixLen;
          const tagTo = tagFrom + tagText.length;
          if (overlapsInlineCode(tagFrom, tagTo)) continue;
          if (mathSpans.some(([a, b]) => tagFrom < b && tagTo > a)) continue;
          items.push({
            from: tagFrom,
            to: tagTo,
            deco: Decoration.mark({ class: "cm-rm-tag" }),
          });
        }
      }
    }
  }

  // Drop any inline Markdown decorations (e.g. `_` Emphasis or `*` Strong) that overlap KaTeX math spans
  const filteredItems =
    allInlineMathSpans.length === 0
      ? items
      : items.filter(
          (item) =>
            item.isMath ||
            item.from === item.to ||
            !allInlineMathSpans.some(([mFrom, mTo]) => item.from < mTo && item.to > mFrom),
        );

  filteredItems.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const item of filteredItems) {
    builder.add(item.from, item.to, item.deco);
  }
  return builder.finish();
}

/**
 * 3-mode Markdown renderer for CodeMirror 6:
 * - `"rich"`    : Obsidian-style rich inline rendering with constant non-heading line height
 * - `"minimal"` : render-markdown.nvim minimal style (1em colored headings + badge, tables, HR, math, tasks, images)
 * - `"raw"`     : pure syntax-highlighted Markdown source
 */
export function createRenderMarkdownExtension(
  getActiveFilePath: () => string | null,
  getRootDir: () => string | null = () => null,
  renderMode: RenderMode | string = "rich",
  showFrontmatterInEditor = true,
): Extension {
  const mode: RenderMode =
    renderMode === "minimal" || renderMode === "raw" ? renderMode : "rich";

  if (mode === "raw") {
    return showFrontmatterInEditor ? [] : [createHiddenFrontmatter()];
  }

  const activeMode: "rich" | "minimal" = mode;
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildInlineDecorations(view, activeMode);
      }
      update(update: ViewUpdate) {
        // Long notes are parsed in the background, so the tree can also grow without any edit
        const parsedFurther = syntaxTree(update.startState) !== syntaxTree(update.state);
        if (
          update.viewportChanged ||
          parsedFurther ||
          // With a plugin that has started or stopped, code blocks may look different
          update.transactions.some((tr) => tr.reconfigured || activeLinesMayChange(tr))
        ) {
          this.decorations = buildInlineDecorations(update.view, activeMode);
        }
      }
    },
    { decorations: (v) => v.decorations },
  );

  const exts: Extension[] = [
    inlinePlugin,
    blockMathField,
    embedField,
    notePath.of(getActiveFilePath),
    createImagePreviewField(getActiveFilePath, getRootDir),
    isMobileUI() ? mobileFocusTracking : [],
  ];
  if (!showFrontmatterInEditor) {
    exts.push(createHiddenFrontmatter());
  }
  return exts;
}
