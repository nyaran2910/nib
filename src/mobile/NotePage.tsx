import { For, Match, Switch, createMemo, onMount } from "solid-js";
import { StartPage } from "../components/StartPage";
import type { ContainerTab, WindowStore } from "../state/store";

/**
 * A note as a still page the size of the screen: for the tab overview and for sliding between
 * tabs. Notes seen since the app started are shown exactly as they were left, scroll position
 * included; others are drawn from their text.
 */
interface Snapshot {
  node: HTMLElement;
  scrollTop: number;
  content: string | undefined;
}

const SCROLLER = ".nib-editor-scroll-shell";
const PREVIEW_LINES = 48;
const snapshots = new Map<string, Snapshot>();

/** Remembers how the note on screen looks right now. */
export function captureNote(tab: ContainerTab | undefined): void {
  const source = document.querySelector<HTMLElement>(`.nib-dock-center ${SCROLLER}`);
  const shownTitle = source?.querySelector("input")?.value;
  if (!tab || tab.isBlank || !source?.querySelector(".cm-line") || shownTitle !== tab.title) return;
  const node = source.cloneNode(true) as HTMLElement;
  // Typed text lives in the property, which cloning leaves behind
  const title = node.querySelector("input");
  title?.setAttribute("value", shownTitle);
  for (const el of node.querySelectorAll("[contenteditable], input")) {
    el.removeAttribute("contenteditable");
    el.setAttribute("tabindex", "-1");
  }
  snapshots.set(tab.id, { node, scrollTop: source.scrollTop, content: tab.content });
}

export const forgetNote = (tabId: string): void => void snapshots.delete(tabId);

type Line = { kind: string; text: string; done?: boolean };

const plainText = (text: string): string =>
  text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/(^|\s)[*_](\S.*?)[*_](?=\s|$)/g, "$1$2");

function previewLines(content: string): Line[] {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, "").replace(/^\s+/, "");
  let fenced = false;
  const lines: Line[] = [];
  for (const raw of body.split(/\r?\n/, PREVIEW_LINES)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)/.exec(raw);
    const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)/.exec(raw);
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)/.exec(raw);
    const quote = /^\s*>\s?(.*)/.exec(raw);
    if (fenced) lines.push({ kind: "code", text: raw });
    else if (heading) lines.push({ kind: `h${heading[1].length}`, text: plainText(heading[2]) });
    else if (task) lines.push({ kind: "task", text: plainText(task[2]), done: task[1] !== " " });
    else if (item) lines.push({ kind: "item", text: plainText(item[1]) });
    else if (quote) lines.push({ kind: "quote", text: plainText(quote[1]) });
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) lines.push({ kind: "rule", text: "" });
    else lines.push({ kind: "text", text: plainText(raw) });
  }
  return lines;
}

function DrawnPage(props: { title: string; content: string }) {
  const lines = createMemo(() => previewLines(props.content));
  return (
    <div class="nib-page-drawn">
      <div class="nib-page-title">{props.title}</div>
      <For each={lines()}>
        {(line) => (
          <div class={`nib-page-line is-${line.kind} ${line.done ? "is-done" : ""}`}>
            {line.text || " "}
          </div>
        )}
      </For>
    </div>
  );
}

function SnapshotPage(props: { snapshot: Snapshot }) {
  let host: HTMLDivElement | undefined;
  onMount(() => {
    const node = props.snapshot.node.cloneNode(true) as HTMLElement;
    host!.append(node);
    node.scrollTop = props.snapshot.scrollTop;
  });
  return <div class="nib-page-snapshot nib-editor-container" ref={host} />;
}

export function NotePage(props: { store: WindowStore; tab: ContainerTab }) {
  const snapshot = () => {
    const found = snapshots.get(props.tab.id);
    return found?.content === props.tab.content ? found : undefined;
  };
  return (
    <div class="nib-page" aria-hidden="true" inert>
      <Switch fallback={<DrawnPage title={props.tab.title} content={props.tab.content ?? ""} />}>
        <Match when={props.tab.isBlank}>
          <StartPage store={props.store} tabId={props.tab.id} />
        </Match>
        <Match when={snapshot()} keyed>
          {(found) => <SnapshotPage snapshot={found} />}
        </Match>
      </Switch>
    </div>
  );
}
