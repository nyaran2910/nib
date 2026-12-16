import {
  cursorCharLeft,
  cursorCharRight,
  cursorLineEnd,
  cursorLineStart,
  deleteCharBackward,
  deleteCharForward,
  deleteGroupBackward,
  deleteToLineEnd,
  deleteToLineStart,
  splitLine,
  transposeChars,
} from "@codemirror/commands";
import { Annotation, Prec, StateEffect, StateField, Transaction, type Extension } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  Direction,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  keymap,
} from "@codemirror/view";
import {
  Vim,
  getCM,
  vim,
  type CM5RangeInterface,
  type CodeMirrorV,
  type OperatorArgs,
  type Pos,
} from "@replit/codemirror-vim";
import { isMacPlatform } from "../utils/keybinds";
import { isMobileUI } from "../utils/longPress";
import { hiddenEnd } from "./frontmatter";
import { linkAt } from "./links";
import {
  columnAt,
  cursorRowDown,
  cursorRowUp,
  moveByRow,
  moveByScreen,
  selectRowDown,
  selectRowUp,
  type Spot,
} from "./verticalMotion";

export type VimModeLabel = "NORMAL" | "INSERT" | "VISUAL" | "V-LINE" | "V-BLOCK" | "REPLACE";

interface YankFlashRange {
  from: number;
  to: number;
}

const setYankFlashEffect = StateEffect.define<YankFlashRange[]>();
const clearYankFlashEffect = StateEffect.define<void>();

const yankFlashMark = Decoration.mark({ class: "cm-yank-flash" });

const yankFlashField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(clearYankFlashEffect)) {
        next = Decoration.none;
      } else if (effect.is(setYankFlashEffect)) {
        const ranges = effect.value
          .filter((r) => r.from < r.to)
          .sort((a, b) => a.from - b.from)
          .map((r) => yankFlashMark.range(r.from, r.to));
        next = Decoration.set(ranges, true);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

interface ViewYankConfig {
  durationMs: number;
  timer?: number;
  onSave?: () => void;
  onQuit?: () => void;
  onOpenLink?: (href: string) => void;
}

const viewConfigs = new WeakMap<EditorView, ViewYankConfig>();
let globalOperatorsRegistered = false;

function posToOffset(view: EditorView, pos: Pos): number {
  const lineNum = Math.min(Math.max(1, pos.line + 1), view.state.doc.lines);
  const line = view.state.doc.line(lineNum);
  const ch = Math.min(Math.max(0, pos.ch), line.length);
  return line.from + ch;
}

function offsetToPos(view: EditorView, offset: number): Pos {
  const line = view.state.doc.lineAt(offset);
  return { line: line.number - 1, ch: offset - line.from };
}

const measuredFromText = new WeakSet<object>();

/**
 * Vim counts what is on screen (`H`, `L`, `C-e` …) from the top of the text, but in Nib the title
 * comes first in the same scroller.
 */
function measureFromText(cm: CodeMirrorV, view: EditorView): void {
  if (measuredFromText.has(cm)) return;
  measuredFromText.add(cm);
  const above = () =>
    view.contentDOM.getBoundingClientRect().top -
    view.scrollDOM.getBoundingClientRect().top +
    view.scrollDOM.scrollTop;
  const adapter = cm as unknown as {
    getScrollInfo: () => { top: number };
    scrollTo: (x: number | null, y: number | null) => void;
  };
  const { getScrollInfo, scrollTo } = adapter;
  adapter.getScrollInfo = () => {
    const info = getScrollInfo.call(cm);
    return { ...info, top: info.top - above() };
  };
  adapter.scrollTo = (x, y) => scrollTo.call(cm, x, y === null || y === undefined ? null : y + above());
}

function triggerYankFlash(view: EditorView, ranges: YankFlashRange[]): void {
  const cfg = viewConfigs.get(view);
  const durationMs = cfg?.durationMs ?? 220;
  if (cfg?.timer !== undefined) {
    window.clearTimeout(cfg.timer);
  }
  view.dispatch({ effects: setYankFlashEffect.of(ranges) });
  const timer = window.setTimeout(() => {
    try {
      view.dispatch({ effects: clearYankFlashEffect.of(undefined) });
    } catch {
      // View may have been destroyed
    }
  }, durationMs);
  if (cfg) {
    cfg.timer = timer;
  }
}

function cursorMin(...positions: Array<Pos | undefined>): Pos {
  let best = positions.find((p): p is Pos => Boolean(p)) ?? { line: 0, ch: 0 };
  for (const p of positions) {
    if (!p) continue;
    if (p.line < best.line || (p.line === best.line && p.ch < best.ch)) {
      best = p;
    }
  }
  return best;
}

function registerGlobalVimEnhancements(): void {
  if (globalOperatorsRegistered) return;
  globalOperatorsRegistered = true;

  // Match upstream @replit/codemirror-vim-core yank semantics + add Neovim TextYankPost flash
  Vim.defineOperator(
    "yank",
    (cm: CodeMirrorV, args: OperatorArgs, ranges: CM5RangeInterface[], oldAnchor: Pos): Pos => {
      const view = cm.cm6 as EditorView;
      const vimState = cm.state.vim;
      const linewise = Boolean(args.linewise || args.fullLine || vimState?.visualLine);
      const doc = view.state.doc;

      const yankedText = cm.getSelection();
      const endPos = vimState?.visualMode
        ? cursorMin(vimState.sel?.anchor, vimState.sel?.head, ranges[0]?.head, ranges[0]?.anchor)
        : oldAnchor;

      const flashRanges: YankFlashRange[] = [];
      for (const r of ranges) {
        let from = posToOffset(view, r.anchor);
        let to = posToOffset(view, r.head);
        if (from > to) [from, to] = [to, from];

        if (linewise) {
          const startLine = doc.lineAt(from);
          const endLine = doc.lineAt(Math.max(from, to > from ? to - 1 : to));
          if (startLine.from < endLine.to) {
            flashRanges.push({ from: startLine.from, to: endLine.to });
          }
        } else {
          const end = Math.min(doc.length, to);
          if (from < end) {
            flashRanges.push({ from, to: end });
          }
        }
      }

      const regController = Vim.getRegisterController();
      regController.pushText(
        args.registerName ?? undefined,
        "yank",
        yankedText,
        args.linewise,
        Boolean(vimState?.visualBlock),
      );

      if (!args.registerName || args.registerName === "+" || args.registerName === "*") {
        navigator.clipboard?.writeText(yankedText).catch(() => {});
      }

      if (flashRanges.length > 0) {
        triggerYankFlash(view, flashRanges);
      }

      return endPos;
    },
  );

  // j / k move by what is on screen, like gj / gk
  Vim.map("j", "gj", "normal");
  Vim.map("k", "gk", "normal");
  Vim.map("j", "gj", "visual");
  Vim.map("k", "gk", "visual");

  // Off the Mac, Vim's Ctrl keys are on Alt as well, like the rest of the Mac's Ctrl keys
  if (!isMacPlatform()) {
    for (const letter of "abcdefghijklmnopqrstuvwxyz") {
      for (const mode of ["normal", "visual", "insert"]) Vim.map(`<A-${letter}>`, `<C-${letter}>`, mode);
    }
  }

  const moveByDisplayLines = (
    cm: CodeMirrorV,
    head: Pos,
    motionArgs: { forward?: boolean; repeat?: number },
    vimState: { lastMotion?: unknown; lastHSPos?: number; lastHPos?: number },
  ): Pos => {
    const view = cm.cm6 as EditorView;
    let spot: Spot = { pos: posToOffset(view, head), assoc: 1 };
    if (vimState.lastMotion !== moveByDisplayLines || vimState.lastHSPos === undefined) {
      vimState.lastHSPos = columnAt(view, spot);
    }
    const x = view.contentDOM.getBoundingClientRect().left + vimState.lastHSPos;
    for (let i = Math.max(1, Math.round(motionArgs.repeat ?? 1)); i > 0; i--) {
      const next = moveByRow(view, spot, Boolean(motionArgs.forward), x, "block");
      if (!next) break;
      spot = next;
    }
    const pos = offsetToPos(view, spot.pos);
    if (pos.line !== head.line || pos.ch !== head.ch) vimState.lastHPos = pos.ch;
    return pos;
  };
  Vim.defineMotion("moveByDisplayLines", moveByDisplayLines as never);

  // <C-d> / <C-u> (half a page, or as many lines as the count says) and <C-f> / <C-b>
  const scrollTo = (view: EditorView, target: number): Pos => {
    // Keep the landing cursor comfortably in the middle
    queueMicrotask(() => {
      if (view.dom.isConnected) {
        view.dispatch({ effects: EditorView.scrollIntoView(target, { y: "center" }) });
      }
    });
    return offsetToPos(view, target);
  };

  Vim.defineMotion("moveByScroll", (cm: CodeMirrorV, head: Pos, motionArgs) => {
    const view = cm.cm6 as EditorView;
    const forward = Boolean(motionArgs.forward);
    const from = posToOffset(view, head);
    if (!motionArgs.repeatIsExplicit) return scrollTo(view, moveByScreen(view, from, forward, 0.5));
    const { doc } = view.state;
    const lines = Math.round(motionArgs.repeat ?? 1) * (forward ? 1 : -1);
    const line = doc.line(Math.min(doc.lines, Math.max(1, doc.lineAt(from).number + lines)));
    return scrollTo(view, Math.max(hiddenEnd(view.state), line.from + Math.min(line.length, head.ch)));
  });

  Vim.defineMotion("moveByPage", (cm: CodeMirrorV, head: Pos, motionArgs) => {
    const view = cm.cm6 as EditorView;
    const pages = 0.9 * Math.max(1, motionArgs.repeat ?? 1);
    const from = posToOffset(view, head);
    return scrollTo(view, moveByScreen(view, from, Boolean(motionArgs.forward), pages));
  });

  // zt / zz / zb: CodeMirror knows better where a line ends up once the ones around it are drawn
  Vim.defineAction("scrollToCursor", (cm: CodeMirrorV, args: { position?: string }) => {
    const view = cm.cm6 as EditorView;
    const y = args.position === "top" ? "start" : args.position === "bottom" ? "end" : "center";
    view.dispatch({
      effects: EditorView.scrollIntoView(view.state.selection.main.head, { y, yMargin: 0 }),
    });
  });

  Vim.defineAction("openLink", (cm: CodeMirrorV) => {
    const view = cm.cm6 as EditorView;
    const href = linkAt(view.state, view.state.selection.main.head);
    if (href) viewConfigs.get(view)?.onOpenLink?.(href);
  });
  Vim.mapCommand("gx", "action", "openLink", {}, { context: "normal" });

  Vim.defineEx("write", "w", (cm: CodeMirrorV) => {
    const view = cm.cm6 as EditorView;
    viewConfigs.get(view)?.onSave?.();
  });

  Vim.defineEx("quit", "q", (cm: CodeMirrorV) => {
    const view = cm.cm6 as EditorView;
    viewConfigs.get(view)?.onQuit?.();
  });

  Vim.defineEx("wq", "wq", (cm: CodeMirrorV) => {
    const view = cm.cm6 as EditorView;
    const cfg = viewConfigs.get(view);
    cfg?.onSave?.();
    cfg?.onQuit?.();
  });
}

export function isInsertOrStandardMode(view: EditorView): boolean {
  const cm = getCM(view) as (CodeMirrorV & { state: { overwrite?: boolean } }) | null;
  if (!cm?.state?.vim) return true;
  return Boolean(cm.state.vim.insertMode) && !cm.state.overwrite;
}

export const cursorRefreshAnnotation = Annotation.define<boolean>();

/** Ensures the Insert/Standard bar cursor is laid out and visible in WKWebView after mode/focus changes. */
export function refreshInsertCursor(view: EditorView): void {
  if (!view.dom.isConnected || isMobileUI()) return;
  const cm = getCM(view) as (CodeMirrorV & { state: { overwrite?: boolean } }) | null;
  const vim = cm?.state?.vim;
  if (vim && (!vim.insertMode || cm?.state?.overwrite)) return;

  view.scrollDOM.classList.remove("cm-vimMode");
  if (
    view.root.activeElement === view.contentDOM &&
    !view.dom.classList.contains("cm-focused")
  ) {
    view.update([]);
  }

  const layer = view.scrollDOM.querySelector<HTMLElement>(
    ".cm-cursorLayer:not(.cm-vimCursorLayer)",
  );
  if (layer) {
    layer.style.display = "";
    layer.style.animationName =
      layer.style.animationName === "cm-blink" ? "cm-blink2" : "cm-blink";
  }

  view.dispatch({
    selection: view.state.selection,
    annotations: [Transaction.addToHistory.of(false), cursorRefreshAnnotation.of(true)],
  });
}

function insertOnly(cmd: (view: EditorView) => boolean): (view: EditorView) => boolean {
  return (view) => {
    if (!isInsertOrStandardMode(view)) return false;
    return cmd(view);
  };
}

/** Arrow keys that go over pictures, formulas and concealed text one row at a time. */
export const verticalArrowKeys: Extension = Prec.high(
  keymap.of([
    { key: "ArrowUp", run: insertOnly(cursorRowUp), shift: insertOnly(selectRowUp) },
    { key: "ArrowDown", run: insertOnly(cursorRowDown), shift: insertOnly(selectRowDown) },
  ]),
);

const EMACS_INSERT_COMMANDS: Record<string, (view: EditorView) => boolean> = {
  h: deleteCharBackward,
  d: deleteCharForward,
  a: cursorLineStart,
  e: cursorLineEnd,
  f: cursorCharRight,
  b: cursorCharLeft,
  n: cursorRowDown,
  p: cursorRowUp,
  k: deleteToLineEnd,
  u: deleteToLineStart,
  w: deleteGroupBackward,
  o: splitLine,
  t: transposeChars,
};

interface VimBlockCursorPiece {
  left: number;
  top: number;
  height: number;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  color: string;
  className: string;
  letter: string;
  partial: boolean;
}

interface VimBlockCursorInternal {
  cursorLayer: HTMLElement;
  measureReq: {
    read: () => { cursors: VimBlockCursorPiece[] };
    write: (measure: { cursors: VimBlockCursorPiece[] }) => void;
  };
  scheduleRedraw: () => void;
}

const enhancedBlockCursors = new WeakSet<object>();

/**
 * Fixes two `@replit/codemirror-vim` block cursor issues:
 * 1. Empty lines (where `letter === "\xa0"`) get `.cm-fat-cursor-empty` so `min-width: 1ch`
 *    and minimum glyph height keep Normal/Visual cursors the same size as Neovim's cell cursor.
 * 2. In `V-LINE` (`Shift+V`) mode, CodeMirror's selection stays full-line so `makeCmSelection`
 *    masks `h`/`l` movement; reposition the primary block cursor from `vim.sel.head`.
 */
function enhanceBlockCursor(cm: CodeMirrorV, view: EditorView): void {
  if (enhancedBlockCursors.has(cm)) return;
  const cmState = cm.state as CodeMirrorV["state"] & {
    overwrite?: boolean;
    vimPlugin?: { blockCursor?: VimBlockCursorInternal };
  };
  const blockCursor = cmState.vimPlugin?.blockCursor;
  if (!blockCursor?.measureReq) return;
  enhancedBlockCursors.add(cm);

  const origRead = blockCursor.measureReq.read;
  const origWrite = blockCursor.measureReq.write;
  let prevVisualLinePos = "";

  blockCursor.measureReq.read = () => {
    const res = origRead();
    if (!res?.cursors?.length) return res;

    const vim = cmState.vim;
    const hCoeff = cmState.overwrite ? 0.2 : vim?.status ? 0.5 : 1;

    if (vim?.visualMode && vim.visualLine && vim.sel?.head && res.cursors[0]) {
      const piece = res.cursors[0];
      const lineNum = Math.min(Math.max(1, vim.sel.head.line + 1), view.state.doc.lines);
      const line = view.state.doc.line(lineNum);
      const maxCh = Math.max(0, line.length - 1);
      const clampedCh = Math.min(Math.max(0, vim.sel.head.ch), maxCh);
      let headOffset = line.from + clampedCh;
      let letter =
        headOffset < view.state.doc.length ? view.state.sliceDoc(headOffset, headOffset + 1) : "";

      if (letter && /[\uDC00-\uDFFF]/.test(letter) && headOffset > 0) {
        headOffset--;
        letter = view.state.sliceDoc(headOffset, headOffset + 1);
      }

      const pos = view.coordsAtPos(headOffset, 1);
      if (pos) {
        const scrollRect = view.scrollDOM.getBoundingClientRect();
        const baseLeft =
          (view.textDirection === Direction.LTR
            ? scrollRect.left
            : scrollRect.right - view.scrollDOM.clientWidth) -
          view.scrollDOM.scrollLeft * view.scaleX;
        const baseTop = scrollRect.top - view.scrollDOM.scrollTop * view.scaleY;

        let domAtPos: { node: Node; offset: number } | null = view.domAtPos(headOffset);
        let node: Node | null = domAtPos ? domAtPos.node : view.contentDOM;
        if (node instanceof Text && domAtPos && domAtPos.offset >= node.data.length) {
          if (node.parentElement?.nextSibling) {
            node = node.parentElement.nextSibling;
            domAtPos = { node, offset: 0 };
          }
        }
        while (domAtPos && domAtPos.node instanceof HTMLElement) {
          node = domAtPos.node;
          const nextChild: ChildNode | undefined = domAtPos.node.childNodes[domAtPos.offset];
          if (!nextChild) break;
          domAtPos = { node: nextChild, offset: 0 };
        }
        if (node && !(node instanceof HTMLElement)) {
          node = node.parentNode;
        }
        if (node instanceof HTMLElement) {
          const style = getComputedStyle(node);
          let left = pos.left;
          const charCoords = (
            view as EditorView & { coordsForChar?: (p: number) => DOMRect | null }
          ).coordsForChar?.(headOffset);
          if (charCoords) {
            left = charCoords.left;
          }
          if (!letter || letter === "\n" || letter === "\r") {
            letter = "\xa0";
          } else if (letter === "\t") {
            letter = "\xa0";
            const nextPos = view.coordsAtPos(headOffset + 1, -1);
            const tabSize = Math.max(1, parseInt(style.tabSize, 10) || 2);
            if (nextPos) {
              left = nextPos.left - (nextPos.left - pos.left) / tabSize;
            }
          } else if (/[\uD800-\uDBFF]/.test(letter) && headOffset < view.state.doc.length - 1) {
            letter += view.state.sliceDoc(headOffset + 1, headOffset + 2);
          }

          const h = pos.bottom - pos.top;
          piece.left = (left - baseLeft) / view.scaleX;
          piece.top = (pos.top - baseTop + h * (1 - hCoeff)) / view.scaleY;
          piece.height = (h * hCoeff) / view.scaleY;
          piece.fontFamily = style.fontFamily;
          piece.fontSize = style.fontSize;
          piece.fontWeight = style.fontWeight;
          piece.color = style.color;
          piece.letter = letter;
          piece.partial = hCoeff !== 1;
        }
      }
    }

    for (const piece of res.cursors) {
      const cleanClass = String(piece.className ?? "")
        .split(/\s+/)
        .filter((cls: string) => cls && cls !== "cm-fat-cursor-empty")
        .join(" ");
      if (piece.letter === "\xa0") {
        piece.className = `${cleanClass} cm-fat-cursor-empty`;
        const fontSize = parseFloat(piece.fontSize) || 16;
        const minH = Math.round(fontSize * 1.2 * hCoeff);
        if (!Number.isFinite(piece.height) || piece.height < minH) {
          piece.height = minH;
        }
      } else {
        piece.className = cleanClass;
      }
    }

    return res;
  };

  blockCursor.measureReq.write = (measure: { cursors: VimBlockCursorPiece[] }) => {
    origWrite(measure);
    const vim = cmState.vim;
    const primary = measure?.cursors?.[0];
    if (vim?.visualMode && vim.visualLine && primary) {
      const sig = `${primary.left}:${primary.top}:${primary.letter}`;
      if (sig !== prevVisualLinePos) {
        prevVisualLinePos = sig;
        blockCursor.cursorLayer.style.animationName =
          blockCursor.cursorLayer.style.animationName === "cm-blink" ? "cm-blink2" : "cm-blink";
      }
    } else {
      prevVisualLinePos = "";
    }
  };

  blockCursor.scheduleRedraw();
}

/**
 * Native macOS Emacs editing keys (Ctrl+H/D/A/E/F/B/N/P/K/U/W/O/T) active in Insert & Standard modes,
 * while passing straight through to Vim in NORMAL/VISUAL modes. On Windows and Linux they are Alt keys.
 * Uses `domEventHandlers` at `Prec.highest` so it runs before `Prec.high(vim(...))` key swallowing.
 */
export function createMacEmacsInsertKeymap(): Extension {
  return Prec.highest(
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.isComposing || event.metaKey || event.shiftKey) return false;
        const mac = isMacPlatform();
        const hasPrimaryMod = mac
          ? event.ctrlKey && !event.altKey
          : event.altKey && !event.ctrlKey;
        if (!hasPrimaryMod) return false;
        if (!isInsertOrStandardMode(view)) return false;

        const cmd = EMACS_INSERT_COMMANDS[event.key.toLowerCase()];
        if (!cmd) return false;

        cmd(view);
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    }),
  );
}

export interface VimExtensionOptions {
  yankHighlightMs: number;
  onModeChange: (mode: VimModeLabel) => void;
  onSave: () => void;
  onQuit?: () => void;
  onOpenLink: (href: string) => void;
}

export function createVimExtension(options: VimExtensionOptions): Extension {
  registerGlobalVimEnhancements();

  const bridgePlugin = ViewPlugin.fromClass(
    class {
      private view: EditorView;
      private modeHandler: (ev: { mode?: string; subMode?: string }) => void;

      constructor(view: EditorView) {
        this.view = view;
        viewConfigs.set(view, {
          durationMs: options.yankHighlightMs,
          onSave: options.onSave,
          onQuit: options.onQuit,
          onOpenLink: options.onOpenLink,
        });

        this.modeHandler = (ev) => {
          const mode = ev?.mode ?? "normal";
          const sub = ev?.subMode ?? "";
          if (mode === "insert") {
            options.onModeChange("INSERT");
            queueMicrotask(() => refreshInsertCursor(this.view));
            requestAnimationFrame(() => refreshInsertCursor(this.view));
          } else if (mode === "replace") options.onModeChange("REPLACE");
          else if (mode === "visual") {
            if (sub === "linewise") options.onModeChange("V-LINE");
            else if (sub === "blockwise") options.onModeChange("V-BLOCK");
            else options.onModeChange("VISUAL");
          } else {
            options.onModeChange("NORMAL");
          }
        };

        queueMicrotask(() => {
          const cm = getCM(this.view);
          cm?.on("vim-mode-change", this.modeHandler);
          if (cm) {
            measureFromText(cm as CodeMirrorV, this.view);
            enhanceBlockCursor(cm as CodeMirrorV, this.view);
          }
          options.onModeChange("NORMAL");
        });
      }

      update(_update: ViewUpdate) {
        const cfg = viewConfigs.get(this.view);
        if (cfg) {
          cfg.durationMs = options.yankHighlightMs;
          cfg.onSave = options.onSave;
          cfg.onQuit = options.onQuit;
        }
      }

      destroy() {
        const cm = getCM(this.view);
        cm?.off("vim-mode-change", this.modeHandler);
        const cfg = viewConfigs.get(this.view);
        if (cfg?.timer !== undefined) {
          window.clearTimeout(cfg.timer);
        }
        viewConfigs.delete(this.view);
      }
    },
  );

  return [Prec.high(vim({ status: false })), yankFlashField, bridgePlugin];
}
