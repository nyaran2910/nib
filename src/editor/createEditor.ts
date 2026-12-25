import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redoDepth,
  undoDepth,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  HighlightStyle,
  LanguageDescription,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec, type Extension, type StateEffect } from "@codemirror/state";
import {
  EditorView,
  GutterMarker,
  ViewPlugin,
  type ViewUpdate,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { GFM } from "@lezer/markdown";
import type { AppConfig, LineNumberMode, StorageConfig } from "../state/ipc";
import { containerPreset } from "../keymap/resolve";
import { pluginRegistry } from "../plugins/registry";
import { isMobileUI } from "../utils/longPress";
import { createAutoPairsExtension } from "./autoPairs";
import { createImagePasteExtension, insertImages } from "./imagePaste";
import { externalEdit, hiddenEnd, leaveHidden } from "./frontmatter";
import { createLinkClicks } from "./links";
import { createRenderMarkdownExtension } from "./renderMarkdown";
import { createListIndentExtension, refreshListIndentMetrics } from "./listIndent";
import {
  createMacEmacsInsertKeymap,
  createVimExtension,
  cursorRefreshAnnotation,
  isInsertOrStandardMode,
  refreshInsertCursor,
  verticalArrowKeys,
  type VimModeLabel,
} from "./vimExtension";

export interface CursorMetrics {
  line: number;
  col: number;
  words: number;
  chars: number;
  canUndo: boolean;
  canRedo: boolean;
}

export interface NibEditorController {
  view: EditorView;
  switchDocument: (tabId: string, content: string) => void;
  setContent: (content: string, resetCursor?: boolean) => void;
  scrollToLine: (lineNumber: number) => void;
  applyConfig: (config: AppConfig) => void;
  syncPlugins: () => void;
  syncReadOnly: () => void;
  insertImages: (files: File[]) => Promise<void>;
  destroy: () => void;
}

export interface CreateEditorParams {
  parent: HTMLElement;
  /** What comes above the text and scrolls with it on the desktop */
  head: HTMLElement;
  initialContent: string;
  config: AppConfig;
  getStorageConfig: () => StorageConfig;
  getActiveFilePath: () => string | null;
  getRootDir: () => string | null;
  isReadOnly: () => boolean;
  onSave: () => void;
  onQuit?: () => void;
  onOpenLink: (href: string) => void;
  onStatus?: (message: string) => void;
  onChange: (content: string) => void;
  onCursorChange: (metrics: CursorMetrics) => void;
  onVimModeChange: (mode: VimModeLabel) => void;
}

const nibHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "var(--nib-syn-keyword)" },
  { tag: [t.string, t.special(t.string)], color: "var(--nib-syn-string)" },
  {
    tag: [t.comment, t.lineComment, t.blockComment],
    color: "var(--nib-syn-comment)",
    fontStyle: "italic",
  },
  { tag: [t.number, t.bool, t.null], color: "var(--nib-syn-number)" },
  { tag: [t.typeName, t.className, t.namespace], color: "var(--nib-syn-type)" },
  { tag: [t.function(t.variableName), t.propertyName], color: "var(--nib-syn-fn)" },
  { tag: [t.meta, t.processingInstruction], color: "var(--nib-syn-meta)" },
  { tag: t.heading, fontWeight: "700", color: "var(--nib-text)" },
  { tag: t.link, color: "var(--nib-accent)", textDecoration: "underline" },
  { tag: t.url, color: "var(--nib-text-secondary)" },
  { tag: t.monospace, fontFamily: "var(--nib-font-mono)" },
]);

class RelativeLineMarker extends GutterMarker {
  constructor(
    readonly label: string,
    readonly isActive: boolean,
  ) {
    super();
  }

  eq(other: RelativeLineMarker): boolean {
    return this.label === other.label && this.isActive === other.isActive;
  }

  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = this.isActive ? "cm-relnum-active" : "cm-relnum-rel";
    el.textContent = this.label;
    return el;
  }
}

function createHybridRelativeLineNumbers(): Extension {
  const makeSpacer = (lines: number) =>
    new RelativeLineMarker("9".repeat(Math.max(2, String(lines).length)), false);

  return [
    gutter({
      class: "cm-lineNumbers cm-relativeLineNumbers",
      lineMarker(view, line) {
        const lineNo = view.state.doc.lineAt(line.from).number;
        const activeNo = view.state.doc.lineAt(view.state.selection.main.head).number;
        if (lineNo === activeNo) {
          return new RelativeLineMarker(String(lineNo), true);
        }
        return new RelativeLineMarker(String(Math.abs(lineNo - activeNo)), false);
      },
      lineMarkerChange(update) {
        return update.selectionSet || update.docChanged;
      },
      initialSpacer(view) {
        return makeSpacer(view.state.doc.lines);
      },
      updateSpacer(spacer, update) {
        const digits = Math.max(2, String(update.state.doc.lines).length);
        const curDigits = (spacer as RelativeLineMarker).label.length;
        return digits !== curDigits ? makeSpacer(update.state.doc.lines) : spacer;
      },
    }),
    highlightActiveLineGutter(),
  ];
}

function makeLineNumbersExt(mode: LineNumberMode | string): Extension {
  if (mode === "off") return [];
  if (mode === "absolute") return [lineNumbers(), highlightActiveLineGutter()];
  return createHybridRelativeLineNumbers();
}

function isMarkdownFilePath(path: string | null): boolean {
  if (!path) return true;
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return true;
  const ext = base.slice(dot + 1).toLowerCase();
  return ext === "md" || ext === "markdown" || ext === "mdx" || ext === "txt";
}

function makeEditorWidthExt(width: string, isCodeFile = false): Extension {
  const cls = `${width === "full" ? "nib-width-full" : "nib-width-centered"}${isCodeFile ? " nib-editor-code-file" : ""}`;
  return EditorView.editorAttributes.of({ class: cls });
}

function computeMetrics(state: EditorState): CursorMetrics {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const text = state.doc.toString();
  const trimmed = text.trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  return {
    line: line.number,
    col: pos - line.from + 1,
    words,
    chars: text.length,
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
  };
}

/** Keeps the Insert/Standard bar cursor visible across WKWebView focus, IME, and layout shifts. */
function createInsertCursorGuard(): Extension {
  return ViewPlugin.fromClass(
    class {
      private rafId: number | null = null;
      private readonly onWindowFocus: () => void;
      private readonly onCompositionEnd: () => void;

      constructor(private readonly view: EditorView) {
        this.onWindowFocus = () => {
          if (view.root.activeElement === view.contentDOM && isInsertOrStandardMode(view)) {
            this.scheduleRefresh();
          }
        };
        this.onCompositionEnd = () => {
          if (isInsertOrStandardMode(view)) {
            this.scheduleRefresh();
          }
        };
        window.addEventListener("focus", this.onWindowFocus);
        view.contentDOM.addEventListener("compositionend", this.onCompositionEnd);
      }

      private scheduleRefresh() {
        if (this.rafId !== null) cancelAnimationFrame(this.rafId);
        this.rafId = requestAnimationFrame(() => {
          this.rafId = null;
          if (this.view.dom.isConnected && isInsertOrStandardMode(this.view)) {
            refreshInsertCursor(this.view);
          }
        });
      }

      update(update: ViewUpdate) {
        if (update.transactions.some((tr) => tr.annotation(cursorRefreshAnnotation))) return;
        if (!update.view.hasFocus || !isInsertOrStandardMode(update.view)) return;

        if (update.focusChanged) {
          this.scheduleRefresh();
          return;
        }
        if (update.viewportChanged || update.geometryChanged) {
          const layer = update.view.scrollDOM.querySelector<HTMLElement>(
            ".cm-cursorLayer:not(.cm-vimCursorLayer)",
          );
          if (
            !layer ||
            layer.style.display === "none" ||
            !layer.querySelector(".cm-cursor")
          ) {
            this.scheduleRefresh();
          }
        }
      }

      destroy() {
        if (this.rafId !== null) cancelAnimationFrame(this.rafId);
        window.removeEventListener("focus", this.onWindowFocus);
        this.view.contentDOM.removeEventListener("compositionend", this.onCompositionEnd);
      }
    },
  );
}

/** Emacs-style Ctrl keys while typing, in the editor's preset. Plain Vim has its own. */
const usesEmacsKeys = (cfg: AppConfig): boolean => containerPreset(cfg, "editor") !== "vim";

export function createNibEditor(params: CreateEditorParams): NibEditorController {
  const vimCompartment = new Compartment();
  const emacsCompartment = new Compartment();
  const languageCompartment = new Compartment();
  const renderMdCompartment = new Compartment();
  const listIndentCompartment = new Compartment();
  const lineNumbersCompartment = new Compartment();
  const editorWidthCompartment = new Compartment();
  const mobileBehaviorCompartment = new Compartment();
  const indentCompartment = new Compartment();
  const pluginsCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();

  let suppressChange = false;
  let currentConfig = params.config;
  let activeDocId = "__initial__";
  let lastKnownMobile = isMobileUI();
  let lastKnownFilePath = params.getActiveFilePath();
  const docStateCache = new Map<string, EditorState>();

  // Track previous editor settings so unrelated config changes never wipe Vim state or image widgets
  let prevVimMode = params.config.editor.vim_mode;
  let prevRenderMode = params.config.editor.render_mode;
  let prevShowFm = params.config.editor.show_frontmatter_in_editor;
  let prevLineNumberMode = params.config.editor.line_number_mode;
  let prevEditorWidth = params.config.editor.editor_width;
  let prevTabSize = params.config.editor.tab_size;
  let prevListIndentWidth = params.config.editor.list_indent_width;

  let prevEmacsKeys = usesEmacsKeys(params.config);

  const isCurrentMarkdown = () => isMarkdownFilePath(params.getActiveFilePath());

  const makeVimExt = (cfg: AppConfig): Extension =>
    !isMobileUI() && cfg.editor.vim_mode
      ? createVimExtension({
          yankHighlightMs: cfg.editor.yank_highlight_ms,
          onModeChange: params.onVimModeChange,
          onSave: params.onSave,
          onQuit: params.onQuit,
          onOpenLink: params.onOpenLink,
        })
      : [];

  const makeEmacsExt = (cfg: AppConfig): Extension =>
    usesEmacsKeys(cfg) ? createMacEmacsInsertKeymap() : [];

  const makeMobileBehaviorExt = (): Extension => {
    if (!isMobileUI()) {
      return [
        drawSelection(),
        highlightActiveLine(),
        createInsertCursorGuard(),
        // Going up to the first line brings the title back as well
        EditorView.scrollMargins.of((view) => {
          const { head } = view.state.selection.main;
          const first = view.state.doc.lineAt(hiddenEnd(view.state));
          return head <= first.to ? { top: params.head.offsetHeight + 10 } : null;
        }),
      ];
    }
    const prose = isCurrentMarkdown();
    return [
      EditorView.contentAttributes.of({
        autocapitalize: prose ? "sentences" : "none",
        autocorrect: prose ? "on" : "off",
        spellcheck: String(prose),
      }),
      // Keeps the caret clear of the floating top pills and off the keyboard's edge while typing
      EditorView.scrollMargins.of(() => ({ top: 120, bottom: 24 })),
    ];
  };

  const makeReadOnlyExt = (): Extension =>
    params.isReadOnly()
      ? [EditorState.readOnly.of(true), isMobileUI() ? EditorView.editable.of(false) : []]
      : [];

  const makeMarkdownLangExt = (): Extension =>
    markdown({
      base: markdownLanguage,
      codeLanguages: languages,
      extensions: [GFM],
    });

  const makeRenderMdExt = (cfg: AppConfig): Extension =>
    isCurrentMarkdown()
      ? createRenderMarkdownExtension(
          params.getActiveFilePath,
          params.getRootDir,
          cfg.editor.render_mode,
          cfg.editor.show_frontmatter_in_editor,
        )
      : [];

  const makeListIndentExt = (cfg: AppConfig): Extension =>
    isCurrentMarkdown() ? createListIndentExtension(cfg.editor.list_indent_width) : [];

  /** On phones the title scrolls with the page around the editor, elsewhere inside the editor. */
  const placeHead = () => {
    if (isMobileUI()) params.parent.before(params.head);
    else if (params.head.parentElement !== view.scrollDOM) view.scrollDOM.prepend(params.head);
  };

  let languageLoadSeq = 0;
  const syncLanguageForCurrentFile = (targetView: EditorView) => {
    const filePath = params.getActiveFilePath();
    lastKnownFilePath = filePath;
    const seq = ++languageLoadSeq;
    const md = isMarkdownFilePath(filePath);
    if (md) {
      targetView.dispatch({
        effects: [
          languageCompartment.reconfigure(makeMarkdownLangExt()),
          renderMdCompartment.reconfigure(makeRenderMdExt(currentConfig)),
          listIndentCompartment.reconfigure(makeListIndentExt(currentConfig)),
          mobileBehaviorCompartment.reconfigure(makeMobileBehaviorExt()),
          editorWidthCompartment.reconfigure(makeEditorWidthExt(currentConfig.editor.editor_width, false)),
        ],
      });
      leaveHidden(targetView);
      return;
    }

    // Non-Markdown code file (e.g. .sh, .json, .toml, .ts): disable Markdown rendering immediately
    targetView.dispatch({
      effects: [
        languageCompartment.reconfigure([]),
        renderMdCompartment.reconfigure([]),
        listIndentCompartment.reconfigure([]),
        mobileBehaviorCompartment.reconfigure(makeMobileBehaviorExt()),
        editorWidthCompartment.reconfigure(makeEditorWidthExt(currentConfig.editor.editor_width, true)),
      ],
    });
    const fileName = filePath ? (filePath.split("/").pop() ?? filePath) : "";
    const desc = LanguageDescription.matchFilename(languages, fileName);
    if (desc) {
      void desc.load().then((support) => {
        if (seq !== languageLoadSeq || params.getActiveFilePath() !== filePath) return;
        targetView.dispatch({
          effects: languageCompartment.reconfigure(support),
        });
      });
    }
  };

  const imageOptions = {
    getStorageConfig: params.getStorageConfig,
    getActiveFilePath: params.getActiveFilePath,
    getRootDir: params.getRootDir,
    onStatus: params.onStatus,
  };

  const buildExtensions = (cfg: AppConfig): Extension[] => [
    emacsCompartment.of(makeEmacsExt(cfg)),
    vimCompartment.of(makeVimExt(cfg)),
    verticalArrowKeys,
    history(),
    mobileBehaviorCompartment.of(makeMobileBehaviorExt()),
    highlightSelectionMatches(),
    EditorView.lineWrapping,
    editorWidthCompartment.of(makeEditorWidthExt(cfg.editor.editor_width, !isCurrentMarkdown())),
    syntaxHighlighting(nibHighlightStyle),
    languageCompartment.of(isCurrentMarkdown() ? makeMarkdownLangExt() : []),
    renderMdCompartment.of(makeRenderMdExt(cfg)),
    listIndentCompartment.of(makeListIndentExt(cfg)),
    createAutoPairsExtension(isCurrentMarkdown),
    createImagePasteExtension(imageOptions),
    createLinkClicks(params.onOpenLink),
    lineNumbersCompartment.of(isMobileUI() ? [] : makeLineNumbersExt(cfg.editor.line_number_mode)),
    indentCompartment.of(indentUnit.of(" ".repeat(Math.max(1, cfg.editor.tab_size)))),
    Prec.low(keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab])),
    pluginsCompartment.of(pluginRegistry.getEditorExtensions()),
    readOnlyCompartment.of(makeReadOnlyExt()),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !suppressChange) {
        params.onChange(update.state.doc.toString());
      }
      if (update.docChanged || update.selectionSet) {
        params.onCursorChange(computeMetrics(update.state));
      }
    }),
  ];

  const createFreshState = (docText: string) => {
    const state = EditorState.create({
      doc: docText,
      extensions: buildExtensions(currentConfig),
    });
    // Setting the cursor moves it past hidden frontmatter
    return state.update({ selection: { anchor: 0 } }).state;
  };

  const view = new EditorView({ state: createFreshState(params.initialContent), parent: params.parent });
  placeHead();
  syncLanguageForCurrentFile(view);
  params.onCursorChange(computeMetrics(view.state));

  return {
    view,
    switchDocument(tabId: string, content: string) {
      // Save outgoing tab's EditorState (preserving its isolated Undo history & cursor)
      if (activeDocId !== "__initial__" && activeDocId !== tabId) {
        docStateCache.set(activeDocId, view.state);
        if (docStateCache.size > 24) {
          const oldest = docStateCache.keys().next().value;
          if (oldest) docStateCache.delete(oldest);
        }
      }
      activeDocId = tabId;
      lastKnownMobile = isMobileUI();

      const cached = docStateCache.get(tabId);
      if (cached && cached.doc.toString() === content) {
        view.setState(cached);
        // Re-apply latest config compartments in case settings changed while tab was inactive
        view.dispatch({
          effects: [
            vimCompartment.reconfigure(makeVimExt(currentConfig)),
            emacsCompartment.reconfigure(makeEmacsExt(currentConfig)),
            mobileBehaviorCompartment.reconfigure(makeMobileBehaviorExt()),
            lineNumbersCompartment.reconfigure(
              isMobileUI() ? [] : makeLineNumbersExt(currentConfig.editor.line_number_mode),
            ),
            indentCompartment.reconfigure(
              indentUnit.of(" ".repeat(Math.max(1, currentConfig.editor.tab_size))),
            ),
            pluginsCompartment.reconfigure(pluginRegistry.getEditorExtensions()),
            readOnlyCompartment.reconfigure(makeReadOnlyExt()),
          ],
        });
      } else {
        // Fresh isolated state -> Undo can NEVER bleed text from a previous note
        view.setState(createFreshState(content));
      }
      syncLanguageForCurrentFile(view);
      params.onCursorChange(computeMetrics(view.state));
    },
    setContent(content: string, resetCursor = false) {
      const current = view.state.doc.toString();
      if (current === content) {
        if (params.getActiveFilePath() !== lastKnownFilePath) {
          syncLanguageForCurrentFile(view);
        }
        return;
      }
      if (resetCursor) {
        // External file load / reload: reset state so Undo cannot revert into prior file
        view.setState(createFreshState(content));
        syncLanguageForCurrentFile(view);
        params.onCursorChange(computeMetrics(view.state));
        return;
      }
      // Replace only the part that differs so the cursor and scroll position stay put
      const shorter = Math.min(current.length, content.length);
      let from = 0;
      while (from < shorter && current[from] === content[from]) from++;
      let tail = 0;
      while (
        tail < shorter - from &&
        current[current.length - 1 - tail] === content[content.length - 1 - tail]
      ) {
        tail++;
      }
      suppressChange = true;
      view.dispatch({
        changes: {
          from,
          to: current.length - tail,
          insert: content.slice(from, content.length - tail),
        },
        annotations: externalEdit.of(true),
      });
      // Frontmatter that just appeared above the cursor may have swallowed it
      view.dispatch({ selection: view.state.selection });
      suppressChange = false;
      params.onCursorChange(computeMetrics(view.state));
    },
    scrollToLine(lineNumber: number) {
      const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
      const line = view.state.doc.line(clamped);
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
      if (!isMobileUI()) view.focus();
    },
    applyConfig(config: AppConfig) {
      currentConfig = config;
      const mobileNow = isMobileUI();
      const platformChanged = mobileNow !== lastKnownMobile;
      lastKnownMobile = mobileNow;

      const effects: StateEffect<unknown>[] = [];
      if (platformChanged) {
        placeHead();
        effects.push(mobileBehaviorCompartment.reconfigure(makeMobileBehaviorExt()));
      }
      if (usesEmacsKeys(config) !== prevEmacsKeys) {
        prevEmacsKeys = usesEmacsKeys(config);
        effects.push(emacsCompartment.reconfigure(makeEmacsExt(config)));
      }
      const vimTurnedOff = prevVimMode && !config.editor.vim_mode;
      if (platformChanged || config.editor.vim_mode !== prevVimMode) {
        prevVimMode = config.editor.vim_mode;
        effects.push(vimCompartment.reconfigure(makeVimExt(config)));
      }
      if (
        config.editor.render_mode !== prevRenderMode ||
        config.editor.show_frontmatter_in_editor !== prevShowFm
      ) {
        prevRenderMode = config.editor.render_mode;
        prevShowFm = config.editor.show_frontmatter_in_editor;
        effects.push(renderMdCompartment.reconfigure(makeRenderMdExt(config)));
      }
      if (platformChanged || config.editor.line_number_mode !== prevLineNumberMode) {
        prevLineNumberMode = config.editor.line_number_mode;
        effects.push(
          lineNumbersCompartment.reconfigure(
            mobileNow ? [] : makeLineNumbersExt(config.editor.line_number_mode),
          ),
        );
      }
      if (config.editor.editor_width !== prevEditorWidth) {
        prevEditorWidth = config.editor.editor_width;
        effects.push(
          editorWidthCompartment.reconfigure(
            makeEditorWidthExt(config.editor.editor_width, !isCurrentMarkdown()),
          ),
        );
      }
      if (config.editor.list_indent_width !== prevListIndentWidth) {
        prevListIndentWidth = config.editor.list_indent_width;
        effects.push(listIndentCompartment.reconfigure(makeListIndentExt(config)));
      }
      if (config.editor.tab_size !== prevTabSize) {
        prevTabSize = config.editor.tab_size;
        effects.push(
          indentCompartment.reconfigure(
            indentUnit.of(" ".repeat(Math.max(1, config.editor.tab_size))),
          ),
        );
      }
      refreshListIndentMetrics(view);
      if (effects.length > 0) {
        view.dispatch({ effects });
        leaveHidden(view);
        if (vimTurnedOff && view.hasFocus) {
          requestAnimationFrame(() => refreshInsertCursor(view));
        }
      }
    },
    insertImages: (files) => insertImages(files, view, imageOptions),
    syncReadOnly() {
      view.dispatch({ effects: readOnlyCompartment.reconfigure(makeReadOnlyExt()) });
    },
    syncPlugins() {
      view.dispatch({
        effects: pluginsCompartment.reconfigure(pluginRegistry.getEditorExtensions()),
      });
    },
    destroy() {
      docStateCache.clear();
      view.destroy();
    },
  };
}
