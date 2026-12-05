import { Facet, RangeSetBuilder, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { t } from "../i18n";
import { pluginRegistry } from "../plugins/registry";
import type { NibBlockHandle, NibBlockRenderer } from "../plugins/types";
import { isMobileUI } from "../utils/longPress";
import {
  activeLinesMayChange,
  closesFence,
  getActiveLines,
  getFencedBlocks,
  type FencedBlock,
} from "./lines";

/** Path of the note in the editor */
export const notePath = Facet.define<() => string | null, () => string | null>({
  combine: (values) => values[0] ?? (() => null),
});

const DEFAULT_HEIGHT = 48;
const EDIT_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>';

/** Heights of blocks drawn before, so that scrolling back to one does not make the text jump */
const heights = new Map<string, number>();

interface Drawn {
  renderer: NibBlockRenderer;
  handle: NibBlockHandle;
  key: string;
  observer: ResizeObserver;
}

const drawn = new WeakMap<HTMLElement, Drawn>();

function blockAt(view: EditorView, dom: HTMLElement): FencedBlock {
  let found: FencedBlock | undefined;
  if (dom.isConnected) {
    const at = view.posAtDOM(dom);
    view.state.field(embedField, false)?.between(at, at, (from, _to, deco) => {
      if (from === at) found = deco.spec.fenced as FencedBlock;
    });
  }
  if (!found) throw new Error("The block is no longer on screen");
  return found;
}

function readBlock(state: EditorState, block: FencedBlock): string {
  const lines: string[] = [];
  for (let ln = block.startLine + 1; ln < block.endLine; ln++) {
    const { text } = state.doc.line(ln);
    lines.push(text.startsWith(block.indent) ? text.slice(block.indent.length) : text.trimStart());
  }
  return lines.join("\n");
}

/** Puts new text between the fences, and only there. */
function writeBlock(view: EditorView, dom: HTMLElement, text: string): void {
  const { state } = view;
  const block = blockAt(view, dom);
  if (state.readOnly) throw new Error("The note cannot be changed");
  if (readBlock(state, block) === text) return;
  const lines = text.split("\n");
  if (lines.some((line) => closesFence(line, block.fence))) {
    throw new Error("The text would end the block");
  }
  const inside = text ? `${lines.map((line) => block.indent + line).join("\n")}\n` : "";
  view.dispatch({
    changes: {
      from: state.doc.line(block.startLine).to,
      to: state.doc.line(block.endLine).from,
      insert: `\n${inside}`,
    },
    userEvent: "plugin",
  });
}

class EmbedWidget extends WidgetType {
  constructor(
    readonly renderer: NibBlockRenderer,
    readonly text: string,
    readonly path: string | null,
  ) {
    super();
  }

  private get key(): string {
    return `${this.renderer.lang}\n${this.text}`;
  }

  eq(other: EmbedWidget): boolean {
    return this.renderer === other.renderer && this.text === other.text && this.path === other.path;
  }

  get estimatedHeight(): number {
    return heights.get(this.key) ?? DEFAULT_HEIGHT;
  }

  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement("div");
    dom.className = "cm-rm-embed";
    dom.tabIndex = -1;
    const body = document.createElement("div");
    body.className = "cm-rm-embed-body";
    body.style.minHeight = `${this.estimatedHeight}px`;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cm-rm-embed-edit";
    edit.title = t("Edit Block");
    edit.setAttribute("aria-label", edit.title);
    edit.innerHTML = EDIT_ICON;
    edit.addEventListener("click", () => {
      const line = view.state.doc.line(blockAt(view, dom).startLine + 1);
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
      view.focus();
    });
    dom.append(body, edit);

    // Pressing a control must not move the focus into the note: on phones that opens the keyboard
    dom.addEventListener("mousedown", (event) => {
      const target = event.target as HTMLElement;
      if (target.closest("button, input[type=checkbox], .is-link")) event.preventDefault();
    });
    dom.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const selecting = !(window.getSelection()?.isCollapsed ?? true);
      if (!isMobileUI() && !selecting && !target.closest("input, button")) view.focus();
    });

    const state: Drawn = {
      renderer: this.renderer,
      key: this.key,
      handle: this.renderer.mount(body, {
        text: this.text,
        path: this.path,
        write: (text) => writeBlock(view, dom, text),
        ready: () => {
          body.style.minHeight = "";
        },
      }),
      observer: new ResizeObserver(() => {
        if (!dom.isConnected) return;
        if (!body.style.minHeight) {
          if (heights.size > 500) heights.clear();
          heights.set(state.key, dom.offsetHeight);
        }
        view.requestMeasure();
      }),
    };
    state.observer.observe(body);
    drawn.set(dom, state);
    return dom;
  }

  updateDOM(dom: HTMLElement): boolean {
    const state = drawn.get(dom);
    if (!state || state.renderer !== this.renderer) return false;
    state.key = this.key;
    state.handle.update({ text: this.text, path: this.path });
    return true;
  }

  destroy(dom: HTMLElement): void {
    const state = drawn.get(dom);
    state?.observer.disconnect();
    state?.handle.destroy();
    drawn.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function build(state: EditorState): DecorationSet {
  if (!pluginRegistry.hasBlocks()) return Decoration.none;
  const activeLines = getActiveLines(state);
  const path = state.facet(notePath)();
  const builder = new RangeSetBuilder<Decoration>();
  for (const block of getFencedBlocks(state)) {
    const renderer = pluginRegistry.getBlock(block.info.split(/\s/)[0].toLowerCase());
    if (!renderer || !block.closed) continue;
    let active = false;
    for (let ln = block.startLine; ln <= block.endLine; ln++) active ||= activeLines.has(ln);
    if (active) continue;
    // Like formulas, not a `block` decoration, so that moving up and down can land on it
    builder.add(
      state.doc.line(block.startLine).from,
      state.doc.line(block.endLine).to,
      Decoration.replace({
        widget: new EmbedWidget(renderer, readBlock(state, block), path),
        fenced: block,
      }),
    );
  }
  return builder.finish();
}

/** Code blocks in a language that a plugin draws, shown as what it draws. */
export const embedField: StateField<DecorationSet> = StateField.define<DecorationSet>({
  create: build,
  update: (decos, tr) => (tr.reconfigured || activeLinesMayChange(tr) ? build(tr.state) : decos),
  provide: (f) => EditorView.decorations.from(f),
});
