import { ChevronLeft, ChevronRight, Copy, SquarePen, TextAlignStart } from "lucide-solid";
import { Show, createComputed, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { t } from "../i18n";
import type { ContainerTab, WindowStore } from "../state/store";
import { areAnimationsEnabled } from "../utils/longPress";
import { NotePage, captureNote } from "./NotePage";

const SLIDE_MS = 320;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const PAGE_GAP = 14;
/** Scrolling this far down shrinks the bar; this far up brings it back */
const SHRINK_AFTER = 28;
const GROW_AFTER = 14;
/** A note that just opened returns to its old place, which is not the reader scrolling */
const NOTE_SETTLE_MS = 300;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The bar from Safari on the iPhone: back, the note's title with its menu, and tabs. It shrinks to
 * the title while reading down, slides sideways between tabs, and opens the tabs when pulled up.
 */
export function BottomBar(props: {
  store: WindowStore;
  /** The note area that moves with the finger */
  page: () => HTMLElement | undefined;
  onMenu: (anchor: DOMRect) => void;
}) {
  let barRef: HTMLElement | undefined;
  let titleRef: HTMLSpanElement | undefined;
  const [compact, setCompact] = createSignal(false);
  const [neighbor, setNeighbor] = createSignal<{ tab: ContainerTab; side: 1 | -1 } | null>(null);
  let neighborRef: HTMLDivElement | undefined;

  const note = () => props.store.activeEditorContainer();
  const title = () => (note()?.isBlank ? t("New tab") : (note()?.title ?? t("New tab")));
  const syncing = () => props.store.syncStatus() === "syncing";

  // Runs before the editor moves on to the next note, so the one being left is still on screen
  createComputed<ContainerTab | undefined>((left) => {
    const [pane] = props.store.panesInPanel("center");
    const current = pane && props.store.activeContainerInPane(pane.id);
    if (left && left.id !== current?.id) captureNote(left);
    return current;
  });

  // --- Shrinking while reading
  let lastTop = 0;
  let travelled = 0;
  let settledAt = 0;
  const onScroll = (e: Event) => {
    const el = e.target as HTMLElement;
    if (!el.matches?.(".nib-dock-center .nib-editor-scroll-shell")) return;
    const top = clamp(el.scrollTop, 0, el.scrollHeight - el.clientHeight);
    const delta = top - lastTop;
    lastTop = top;
    if (delta === 0 || performance.now() < settledAt) return;
    travelled = Math.sign(delta) === Math.sign(travelled) ? travelled + delta : delta;
    if (top < 24 || travelled < -GROW_AFTER) setCompact(false);
    else if (travelled > SHRINK_AFTER) setCompact(true);
  };
  onMount(() => {
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    onCleanup(() => document.removeEventListener("scroll", onScroll, true));
  });
  createEffect(
    on(
      () => [note()?.id, props.store.leftVisible(), props.store.mobileTabsOpen()],
      () => {
        travelled = 0;
        settledAt = performance.now() + NOTE_SETTLE_MS;
        setCompact(false);
      },
    ),
  );
  createEffect(() => {
    document.body.classList.toggle("nib-bar-compact", compact());
    title();
    queueMicrotask(() => {
      const width = Math.min(titleRef?.scrollWidth ?? 80, window.innerWidth * 0.6);
      barRef?.style.setProperty("--nib-pill-compact", `${Math.max(86, Math.round(width * 0.78 + 34))}px`);
    });
  });
  onCleanup(() => document.body.classList.remove("nib-bar-compact"));

  // --- Gestures on the bar
  let startX = 0;
  let startY = 0;
  let axis: "x" | "y" | null = null;
  let lastMove = { x: 0, y: 0, time: 0 };
  let velocity = { x: 0, y: 0 };
  let settling = false;
  let dragged = false;

  const tabAt = (side: 1 | -1): ContainerTab | undefined => {
    const tabs = props.store.editorContainers();
    return tabs[tabs.findIndex((c) => c.id === note()?.id) + side];
  };

  const place = (dx: number, animate: boolean) => {
    const transition = animate ? `transform ${SLIDE_MS}ms ${EASE}` : "none";
    const page = props.page();
    if (page) {
      page.style.transition = transition;
      page.style.transform = dx ? `translate3d(${dx}px, 0, 0)` : "";
    }
    const side = neighbor()?.side;
    if (neighborRef && side) {
      neighborRef.style.transition = transition;
      neighborRef.style.transform = `translate3d(${dx + side * (window.innerWidth + PAGE_GAP)}px, 0, 0)`;
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    dragged = false;
    if (e.touches.length !== 1 || settling) return;
    const touch = e.touches[0];
    startX = touch.clientX;
    startY = touch.clientY;
    axis = null;
    velocity = { x: 0, y: 0 };
    lastMove = { x: startX, y: startY, time: performance.now() };
  };

  const onTouchMove = (e: TouchEvent) => {
    // The shell would otherwise pull the sidebar out
    e.stopPropagation();
    if (e.touches.length !== 1 || settling || !startX) return;
    const touch = e.touches[0];
    const dx = touch.clientX - startX;
    const dy = touch.clientY - startY;
    if (!axis) {
      if (Math.hypot(dx, dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      dragged = true;
      captureNote(note());
    }
    const now = performance.now();
    const elapsed = Math.max(1, now - lastMove.time);
    velocity = { x: (touch.clientX - lastMove.x) / elapsed, y: (touch.clientY - lastMove.y) / elapsed };
    lastMove = { x: touch.clientX, y: touch.clientY, time: now };

    if (axis === "y") {
      const pull = clamp(-dy, 0, 320);
      const page = props.page();
      if (!page) return;
      const scale = 1 - pull / 900;
      page.style.transition = "none";
      page.style.transformOrigin = "50% 60%";
      page.style.transform = pull ? `translate3d(0, ${-pull * 0.35}px, 0) scale(${scale})` : "";
      page.style.borderRadius = `${Math.min(36, pull / 3)}px`;
      return;
    }
    const side = dx < 0 ? 1 : -1;
    const target = tabAt(side);
    if (neighbor()?.side !== side || neighbor()?.tab.id !== target?.id) {
      setNeighbor(target ? { tab: target, side } : null);
    }
    place(target ? dx : dx * 0.25, false);
  };

  const onTouchEnd = () => {
    const dx = lastMove.x - startX;
    const dy = lastMove.y - startY;
    startX = 0;
    if (axis === "y") {
      axis = null;
      if (dy < -60 || velocity.y < -0.45) {
        props.store.setMobileTabsOpen(true);
        return;
      }
      const page = props.page();
      if (page) {
        page.style.transition = `transform ${SLIDE_MS}ms ${EASE}, border-radius ${SLIDE_MS}ms ${EASE}`;
        page.style.transform = "";
        page.style.borderRadius = "";
      }
      return;
    }
    if (axis !== "x") return;
    axis = null;

    const goal = neighbor();
    const far = Math.abs(dx) > window.innerWidth * 0.32 || Math.abs(velocity.x) > 0.4;
    const commit = goal && far && Math.sign(dx) === -goal.side && velocity.x * goal.side < 0.2;
    const ms = areAnimationsEnabled() ? SLIDE_MS : 0;
    settling = true;
    place(commit ? -goal.side * (window.innerWidth + PAGE_GAP) : 0, ms > 0);
    window.setTimeout(() => {
      const finish = () => {
        place(0, false);
        setNeighbor(null);
        settling = false;
      };
      if (!commit) return finish();
      // The still page stays in front until the editor behind it shows the same note
      void props.store.selectContainer(goal.tab.id, false).then(() =>
        requestAnimationFrame(() => requestAnimationFrame(finish)),
      );
    }, ms);
  };

  /** A press that turned into a swipe must not also count as a tap. */
  const tap = (action: (e: MouseEvent) => void) => (e: MouseEvent) => {
    if (dragged) return;
    if (compact()) setCompact(false);
    else action(e);
  };

  return (
    <>
      <Show when={neighbor()}>
        {(side) => (
          <div class="nib-swipe-neighbor" ref={neighborRef}>
            <NotePage tab={side().tab} />
          </div>
        )}
      </Show>
      <nav
        ref={barRef}
        class="nib-bar"
        aria-label={t("Navigation")}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <div
          class={`nib-glass nib-bar-back ${props.store.history.canGoForward() ? "has-forward" : ""}`}
        >
          <button
            aria-label={t("Back")}
            disabled={!props.store.history.canGoBack()}
            onClick={tap(() => void props.store.history.goBack())}
          >
            <ChevronLeft size={25} stroke-width={2} />
          </button>
          <button
            aria-label={t("Forward")}
            disabled={!props.store.history.canGoForward()}
            onClick={tap(() => void props.store.history.goForward())}
          >
            <ChevronRight size={25} stroke-width={2} />
          </button>
        </div>

        <div class="nib-glass nib-bar-pill">
          <button
            class="nib-bar-side"
            aria-label={t("Note Menu")}
            onClick={tap((e) => props.onMenu((e.currentTarget as HTMLElement).getBoundingClientRect()))}
          >
            <TextAlignStart size={20} />
          </button>
          <button
            class="nib-bar-title"
            aria-label={t("Search")}
            onClick={tap(() => props.store.openSearch("omni"))}
          >
            <span ref={titleRef} class={note()?.missing ? "is-missing" : ""}>
              {title()}
            </span>
          </button>
          <button
            class="nib-bar-side"
            aria-label={t("New Note")}
            onClick={tap(() => void props.store.createNewNote())}
          >
            <SquarePen size={20} />
          </button>
          <div class={`nib-bar-progress ${syncing() ? "is-busy" : ""}`} />
        </div>

        <button
          class="nib-glass nib-bar-circle"
          aria-label={t("Tabs")}
          onClick={tap(() => {
            captureNote(note());
            props.store.setMobileTabsOpen(true);
          })}
        >
          <Copy size={22} />
        </button>
      </nav>
    </>
  );
}
