import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";

export interface LinkParts {
  /** The words that stay when the link is concealed */
  from: number;
  to: number;
  href: string;
}

const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** `[words](address)`; null for anything without both, such as `[a note]`. */
export function readLink(state: EditorState, link: SyntaxNode): LinkParts | null {
  let opened = -1;
  for (let child = link.firstChild; child; child = child.nextSibling) {
    const text = state.sliceDoc(child.from, child.to);
    if (child.name === "LinkMark" && text === "(") opened = child.from;
    if (child.name !== "URL" || opened < 0) continue;
    const [from, to] = [link.from + 1, opened - 1];
    return from < to ? { from, to, href: unescape(text.replace(/^<(.*)>$/, "$1")) } : null;
  }
  return null;
}

/** An address that stands in the text by itself */
export const bareHref = (text: string): string =>
  /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : text.includes("@") ? `mailto:${text}` : `https://${text}`;

/** The address of the link at a position, also inside a picture. */
export function linkAt(state: EditorState, pos: number): string | null {
  for (const side of [1, -1] as const) {
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    let bare: string | null = null;
    for (; node; node = node.parent) {
      if (node.name === "Link" || node.name === "Image") {
        const url = node.getChildren("URL").at(-1);
        const href = readLink(state, node)?.href ?? (url && unescape(state.sliceDoc(url.from, url.to)));
        return href ?? bare;
      }
      if (node.name === "URL") bare = bareHref(state.sliceDoc(node.from, node.to));
    }
    if (bare) return bare;
  }
  return null;
}

/**
 * A click on a link that shows only its words opens it. Where the address can be seen, that takes
 * ⌘-click, since a plain one is for editing.
 */
export function createLinkClicks(open: (href: string) => void): Extension {
  let pressed: { href: string; x: number; y: number } | null = null;
  const hrefOf = (event: MouseEvent, view: EditorView): string | null => {
    if (event.button !== 0 || event.shiftKey || event.altKey) return null;
    const shown = (event.target as HTMLElement).closest<HTMLElement>("[data-href]");
    if (shown) return shown.dataset.href ?? null;
    if (!event.metaKey && !event.ctrlKey) return null;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    return pos === null ? null : linkAt(view.state, pos);
  };
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const href = hrefOf(event, view);
      pressed = href ? { href, x: event.clientX, y: event.clientY } : null;
      // The cursor must not go there: the link would show its address and move away from the pointer
      if (href) event.preventDefault();
      return href !== null;
    },
    click(event) {
      if (!pressed) return false;
      const { href, x, y } = pressed;
      pressed = null;
      if (Math.hypot(event.clientX - x, event.clientY - y) < 5) open(href);
      event.preventDefault();
      return true;
    },
  });
}
