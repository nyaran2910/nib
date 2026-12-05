import { ChevronLeft, ChevronRight, Redo2, Search, TextAlignStart, Undo2 } from "lucide-solid";
import { Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { redo, undo } from "@codemirror/commands";
import { t } from "../i18n";
import type { ContainerTab, WindowStore } from "../state/store";
import { keyboardOpen } from "../utils/keyboard";
import { NotePage, captureNote } from "./NotePage";
import { setOverviewPull } from "./overviewPull";
import { PageChange, type LeavingNote } from "./PageChange";
import { createGlide, type Layer } from "./spring";

const PAGE_GAP = 14;
/** Scrolling this far takes the bar from full size to just the title */
const SHRINK_DISTANCE = 110;
const SCROLL_END_MS = 110;
/** A note that just opened returns to its old place, which is not the reader scrolling */
const NOTE_SETTLE_MS = 300;
/** Nor is the text moving out of the keyboard's way */
const KEYBOARD_SETTLE_MS = 700;
/** Where a flick would come to rest, judged from its speed */
const PROJECT_MS = 180;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The bar from Safari on the iPhone: back, the note's title with its menu, and undo. It shrinks with
 * the finger while reading down, slides sideways between tabs, and opens the tabs when pulled up.
 */
export function BottomBar(props: {
  store: WindowStore;
  /** The note area that moves with the finger */
  page: () => HTMLElement | undefined;
  leaving: LeavingNote;
  onMenu: (anchor: DOMRect) => void;
}) {
  let barRef: HTMLElement | undefined;
  let pillRef: HTMLDivElement | undefined;
  let miniRef: HTMLButtonElement | undefined;
  let leftPairRef: HTMLDivElement | undefined;
  let rightPairRef: HTMLDivElement | undefined;
  let titleRef: HTMLSpanElement | undefined;
  let nextTitleRef: HTMLSpanElement | undefined;
  let neighborRef: HTMLDivElement | undefined;
  const [small, setSmall] = createSignal(false);
  const [neighbor, setNeighbor] = createSignal<{ tab: ContainerTab; side: 1 | -1 } | null>(null);

  const note = () => props.store.activeEditorContainer();
  const titleOf = (tab: ContainerTab | undefined) =>
    !tab || tab.isBlank ? t("New tab") : tab.title;
  const syncing = () => props.store.syncStatus() === "syncing";

  // --- Shrinking while reading: 0 is the full bar, 1 only the title. Nothing changes size: the
  // full bar shrinks and fades into a small one, so the compositor can run it at the screen's rate.
  /** How the full pill lies over the small one */
  let shape = { dx: 0, dy: 16, ratio: 2 / 3 };
  const measure = () => {
    if (!pillRef || !miniRef || !pillRef.offsetHeight || !miniRef.offsetHeight) return;
    const center = (el: HTMLElement) => ({
      x: el.offsetLeft + el.offsetWidth / 2,
      y: el.offsetTop + el.offsetHeight / 2,
    });
    const full = center(pillRef);
    const mini = center(miniRef);
    shape = { dx: mini.x - full.x, dy: mini.y - full.y, ratio: miniRef.offsetHeight / pillRef.offsetHeight };
  };
  const looks = (value: number): Layer[] => {
    const at = clamp(value, 0, 1);
    const fade = (rate: number, from = 0) => String(clamp(1 - (at - from) * rate, 0, 1));
    const { dx, dy, ratio } = shape;
    const pair = (side: 1 | -1) =>
      ({
        transform: `translate3d(${side * 64 * at}px, ${18 * at}px, 0) scale(${1 - 0.5 * at})`,
        opacity: fade(1.7),
      }) as const;
    return [
      [pillRef, { transform: `translate3d(${dx * at}px, ${dy * at}px, 0) scale(${1 + (ratio - 1) * at})`, opacity: fade(1.6) }],
      [
        miniRef,
        {
          transform: `translate3d(${-dx * (1 - at)}px, ${-dy * (1 - at)}px, 0) scale(${1 / ratio + (1 - 1 / ratio) * at})`,
          opacity: String(clamp((at - 0.3) * 2, 0, 1)),
        },
      ],
      [leftPairRef, pair(1)],
      [rightPairRef, pair(-1)],
      ...[...document.querySelectorAll<HTMLElement>(".nib-topbar > .nib-round-btn, .nib-topbar-right")].map(
        (el): Layer => [el, { opacity: fade(1.6), translate: `0 ${-16 * at}px` }],
      ),
    ];
  };
  const glide = createGlide(0, looks);
  const shrink = {
    get: glide.get,
    stop: () => glide.stop(),
    set: (value: number) => {
      measure();
      setSmall(value > 0.5);
      glide.set(value);
    },
    to: (target: number) => {
      measure();
      setSmall(target > 0.5);
      glide.to(target, 0, 0.002);
    },
  };
  let lastTop = 0;
  let settledAt = 0;
  let direction = 0;
  let scrollEnd: number | undefined;

  const settleShrink = () => {
    const at = shrink.get();
    if (at > 0 && at < 1) shrink.to(lastTop > 60 && (direction > 0 ? at > 0.25 : at > 0.75) ? 1 : 0);
  };
  const onScroll = (e: Event) => {
    const el = e.target as HTMLElement;
    if (!el.matches?.(".nib-dock-center .nib-editor-scroll-shell")) return;
    const end = el.scrollHeight - el.clientHeight;
    const top = clamp(el.scrollTop, 0, end);
    const delta = top - lastTop;
    lastTop = top;
    // While typing the button that puts the keyboard away has to stay
    if (delta === 0 || end < 200 || keyboardOpen() || performance.now() < settledAt) return;
    direction = Math.sign(delta);
    const next = clamp(shrink.get() + delta / SHRINK_DISTANCE, 0, Math.min(1, top / 40));
    if (next !== shrink.get()) shrink.set(next);
    window.clearTimeout(scrollEnd);
    scrollEnd = window.setTimeout(settleShrink, SCROLL_END_MS);
  };
  onMount(() => {
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    onCleanup(() => {
      document.removeEventListener("scroll", onScroll, true);
      window.clearTimeout(scrollEnd);
      shrink.stop();
      slide.stop();
    });
  });
  const grow = () => {
    window.clearTimeout(scrollEnd);
    shrink.to(0);
  };
  createEffect(
    on(
      () => [note()?.id, props.store.leftVisible(), props.store.rightVisible(), props.store.mobileTabsOpen()],
      () => {
        settledAt = performance.now() + NOTE_SETTLE_MS;
        if (shrink.get() > 0) grow();
      },
    ),
  );
  createEffect(
    on(
      keyboardOpen,
      () => {
        settledAt = performance.now() + KEYBOARD_SETTLE_MS;
        if (shrink.get() > 0) grow();
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    titleOf(note());
    queueMicrotask(() => {
      const width = Math.min(titleRef?.scrollWidth ?? 80, window.innerWidth * 0.6);
      barRef?.style.setProperty("--nib-pill-small", `${Math.max(86, Math.round(width * 0.78 + 34))}px`);
      // The small bar has another width now
      if (!glide.isMoving()) shrink.set(shrink.get());
    });
  });

  // --- Sliding between tabs: the page, its neighbour and both titles move as one
  const slide = createGlide(0, (dx) => {
    const span = window.innerWidth + PAGE_GAP;
    const side = neighbor()?.side ?? 0;
    const pill = pillRef?.offsetWidth ?? 0;
    const share = dx / span;
    return [
      [props.page(), { transform: dx ? `translate3d(${dx}px, 0, 0)` : "none" }],
      [neighborRef, { transform: `translate3d(${dx + side * span}px, 0, 0)` }],
      [
        titleRef,
        { translate: `${share * pill}px 0`, opacity: String(clamp(1 - Math.abs(share) * 1.6, 0, 1)) },
      ],
      [
        nextTitleRef,
        {
          translate: `${(share + side) * pill}px 0`,
          opacity: String(clamp(Math.abs(share) * 1.6 - 0.6, 0, 1)),
        },
      ],
    ];
  });

  /** The tab on that side; past the last one waits a new, empty tab. */
  const tabAt = (side: 1 | -1): ContainerTab | undefined => {
    const tabs = props.store.editorContainers();
    const found = tabs[tabs.findIndex((c) => c.id === note()?.id) + side];
    if (found || side === -1 || note()?.isBlank) return found;
    return { id: "new-tab", kind: "editor", paneId: "", title: "", isBlank: true };
  };

  let start = { x: 0, y: 0, dx: 0 };
  let last = { x: 0, y: 0, time: 0, speedX: 0, speedY: 0 };
  let axis: "x" | "y" | null = null;
  let touching = false;
  let handingOver = false;
  let dragged = false;

  const onTouchStart = (e: TouchEvent) => {
    dragged = false;
    touching = e.touches.length === 1 && !handingOver;
    if (!touching) return;
    const { clientX: x, clientY: y } = e.touches[0];
    // A page still gliding is caught where it is
    axis = slide.isMoving() ? "x" : null;
    slide.stop();
    start = { x, y, dx: slide.get() };
    last = { x, y, time: performance.now(), speedX: 0, speedY: 0 };
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!touching || e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    if (!axis) {
      if (Math.hypot(x - start.x, y - start.y) < 8) return;
      axis = Math.abs(x - start.x) > Math.abs(y - start.y) ? "x" : "y";
      start.x = x;
      start.y = y;
      captureNote(note());
    }
    dragged = true;
    const now = performance.now();
    const elapsed = Math.max(1, now - last.time);
    last = {
      x,
      y,
      time: now,
      speedX: last.speedX * 0.4 + ((x - last.x) / elapsed) * 0.6,
      speedY: last.speedY * 0.4 + ((y - last.y) / elapsed) * 0.6,
    };
    if (axis === "y") return pull(x - start.x, start.y - y);

    const dx = start.dx + x - start.x;
    const side = dx < 0 ? 1 : -1;
    const target = tabAt(side);
    if (neighbor()?.side !== side || neighbor()?.tab.id !== target?.id) {
      setNeighbor(target ? { tab: target, side } : null);
    }
    slide.set(target ? dx : dx * 0.25);
  };

  /** The page shrinks under the finger on its way into the tab overview. */
  const pull = (dx: number, up: number) => {
    const page = props.page();
    if (!page) return;
    const height = clamp(up, 0, window.innerHeight);
    const scale = 1 - (height / window.innerHeight) * 0.75;
    page.style.transition = "none";
    page.style.transformOrigin = "50% 100%";
    page.style.transform = height ? `translate3d(${dx * 0.7}px, ${-height * 0.45}px, 0) scale(${scale})` : "";
    page.style.borderRadius = `${Math.min(40, height / 3)}px`;
    // The overview gathers around the page as it comes up
    setOverviewPull({
      rect: page.getBoundingClientRect(),
      progress: clamp(height / (window.innerHeight * 0.5), 0, 1),
    });
  };
  const releasePull = () => {
    const page = props.page();
    if (!page) return;
    const ease = "420ms cubic-bezier(0.2, 0.9, 0.25, 1)";
    page.style.transition = `transform ${ease}, border-radius ${ease}`;
    page.style.transform = "";
    page.style.borderRadius = "";
    window.setTimeout(() => !touching && (page.style.transition = ""), 430);
  };

  const onTouchEnd = () => {
    if (!touching) return;
    touching = false;
    const still = performance.now() - last.time > 80;
    if (axis === "y") {
      if (start.y - last.y > 70 || (!still && last.speedY < -0.45)) props.store.setMobileTabsOpen(true);
      else releasePull();
      setOverviewPull(null);
      return;
    }
    if (axis !== "x") return;

    const speed = still ? 0 : last.speedX;
    const goal = neighbor();
    const rest = slide.get() + speed * PROJECT_MS;
    const commit = goal && Math.sign(rest) === -goal.side && Math.abs(rest) > window.innerWidth * 0.42;
    if (!commit) {
      slide.to(0, speed, 0.4, () => setNeighbor(null));
      return;
    }
    slide.to(-goal.side * (window.innerWidth + PAGE_GAP), speed, 0.6, () => void handOver(goal.tab));
  };

  /** The still page stays in front until the editor behind it shows the same note. */
  const handOver = async (tab: ContainerTab) => {
    handingOver = true;
    props.leaving.setByHand(true);
    if (tab.id === "new-tab") props.store.openEmptyTab();
    else await props.store.selectContainer(tab.id, false);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        slide.set(0);
        setNeighbor(null);
        handingOver = false;
        props.leaving.setByHand(false);
      }),
    );
  };

  /** A press that turned into a swipe must not also count as a tap. */
  const tap = (action: (e: MouseEvent) => void) => (e: MouseEvent) => {
    if (dragged) return;
    if (small()) grow();
    else action(e);
  };

  const inNote = () => !note()?.isBlank && !note()?.missing;
  const change = (command: typeof undo) => () => {
    const view = props.store.activeEditorView();
    if (view) command(view);
  };

  return (
    <>
      <PageChange store={props.store} page={props.page} note={props.leaving} />
      <Show when={neighbor()}>
        {(side) => (
          <div
            class="nib-swipe-neighbor"
            ref={(el) => {
              neighborRef = el;
              onCleanup(() => (neighborRef = undefined));
            }}
          >
            <NotePage store={props.store} tab={side().tab} />
          </div>
        )}
      </Show>
      <nav
        ref={barRef}
        class={`nib-bar ${small() ? "is-small" : ""}`}
        aria-label={t("Navigation")}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
      >
        <div
          ref={leftPairRef}
          class={`nib-glass nib-bar-pair is-left ${props.store.history.canGoForward() ? "is-wide" : ""}`}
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

        <div class="nib-glass nib-bar-pill" ref={pillRef}>
          <button
            class="nib-bar-side"
            aria-label={t("Note Menu")}
            onClick={tap((e) => props.onMenu((e.currentTarget as HTMLElement).getBoundingClientRect()))}
          >
            <TextAlignStart size={20} />
          </button>
          <button
            class="nib-bar-title"
            aria-label={t("Show Tabs")}
            onClick={tap(() => props.store.setMobileTabsOpen(true))}
          >
            <span ref={titleRef} class={note()?.missing ? "is-missing" : ""}>
              {titleOf(note())}
            </span>
            <Show when={neighbor()}>
              {(side) => (
                <span ref={nextTitleRef} class="nib-bar-next-title">
                  {titleOf(side().tab)}
                </span>
              )}
            </Show>
          </button>
          <button
            class="nib-bar-side"
            aria-label={t("Search notes")}
            onClick={tap(() => props.store.openSearch("omni"))}
          >
            <Search size={20} />
          </button>
          <div class={`nib-bar-progress ${syncing() ? "is-busy" : ""}`} />
        </div>

        <button
          ref={miniRef}
          class="nib-glass nib-bar-mini"
          aria-label={t("Show Bar")}
          tabIndex={-1}
          onClick={() => !dragged && grow()}
        >
          <span class={note()?.missing ? "is-missing" : ""}>{titleOf(note())}</span>
        </button>

        <div
          ref={rightPairRef}
          class={`nib-glass nib-bar-pair is-right ${inNote() && props.store.cursor().canRedo ? "is-wide" : ""}`}
        >
          <button
            aria-label={t("Undo")}
            disabled={!inNote() || !props.store.cursor().canUndo}
            onClick={tap(change(undo))}
          >
            <Undo2 size={22} />
          </button>
          <button
            aria-label={t("Redo")}
            disabled={!inNote() || !props.store.cursor().canRedo}
            onClick={tap(change(redo))}
          >
            <Redo2 size={22} />
          </button>
        </div>
      </nav>
    </>
  );
}
