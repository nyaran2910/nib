import { Check, MoreHorizontal, Plus, Search, Settings, Trash2, X } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { ContextMenuItem } from "../components/ContextMenu";
import { t } from "../i18n";
import { rereadNote, type FileNode } from "../state/ipc";
import type { ContainerTab, WindowStore } from "../state/store";
import { areAnimationsEnabled, createLongPress } from "../utils/longPress";
import { rearrange } from "../utils/rearrange";
import { NotePage, captureNote, forgetNote } from "./NotePage";
import { overviewPull } from "./overviewPull";
import { Segments } from "./Segments";

const ZOOM_MS = 400;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const RECENT_LIMIT = 16;
const MARKDOWN = /\.(md|markdown|mdx)$/i;

const nextFrame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));

function recentNotes(nodes: FileNode[]): FileNode[] {
  const notes = nodes
    .filter((node) => !node.is_hidden && !node.is_ignored && !node.is_archived)
    .flatMap((node) => (node.is_dir ? recentNotes(node.children) : MARKDOWN.test(node.name) ? [node] : []));
  return notes.sort((a, b) => (b.modified ?? 0) - (a.modified ?? 0)).slice(0, RECENT_LIMIT);
}

function Card(props: {
  store: WindowStore;
  tab: ContainerTab;
  active: boolean;
  onOpen: () => void;
  onClose?: () => void;
  onMenu?: (x: number, y: number) => void;
}) {
  let cardRef: HTMLDivElement | undefined;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let swiping = false;
  let last = { x: 0, time: 0, speed: 0 };

  const press = createLongPress((x, y) => props.onMenu?.(x, y));
  const slide = (x: number, animate: boolean) => {
    if (!cardRef) return;
    cardRef.style.transition = animate ? `transform 260ms ${EASE}, opacity 260ms ease` : "none";
    cardRef.style.transform = x ? `translate3d(${x}px, 0, 0)` : "";
    cardRef.style.opacity = String(Math.max(0, 1 + Math.min(0, x) / 260));
  };

  return (
    <div
      ref={cardRef}
      data-tab-card={props.tab.id}
      class={`nib-card ${props.active ? "is-active" : ""}`}
      onTouchStart={(e) => {
        press.onTouchStart(e);
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
        dx = 0;
        swiping = false;
        last = { x: startX, time: performance.now(), speed: 0 };
      }}
      onTouchMove={(e) => {
        press.onTouchMove(e);
        const touch = e.touches[0];
        dx = touch.clientX - startX;
        if (!swiping) {
          if (!props.onClose || dx > -10 || Math.abs(dx) < Math.abs(touch.clientY - startY) * 1.2) return;
          swiping = true;
        }
        e.preventDefault();
        const now = performance.now();
        last = {
          x: touch.clientX,
          time: now,
          speed: (touch.clientX - last.x) / Math.max(1, now - last.time),
        };
        slide(Math.min(0, dx), false);
      }}
      onTouchEnd={() => {
        press.onTouchEnd();
        if (!swiping) return;
        if (dx < -90 || last.speed < -0.5) {
          slide(-window.innerWidth, true);
          window.setTimeout(() => props.onClose?.(), 180);
        } else {
          slide(0, true);
        }
      }}
      onTouchCancel={() => {
        press.onTouchCancel();
        slide(0, true);
      }}
    >
      <button
        class="nib-card-page"
        aria-label={props.tab.title}
        onClick={() => !swiping && !press.wasLongPress() && props.onOpen()}
      >
        <NotePage store={props.store} tab={props.tab} />
      </button>
      <Show when={props.onClose}>
        <button class="nib-card-close" aria-label={t("Close tab")} onClick={() => props.onClose?.()}>
          <X size={13} stroke-width={2.4} />
        </button>
      </Show>
      <div class={`nib-card-title ${props.tab.missing ? "is-missing" : ""}`}>
        {props.tab.isBlank ? t("New tab") : props.tab.title}
      </div>
    </div>
  );
}

/** All open notes as a grid of pages, growing out of the note in front and back into the chosen one. */
export function TabOverview(props: { store: WindowStore; page: () => HTMLElement | undefined }) {
  let gridRef: HTMLDivElement | undefined;
  let searchRef: HTMLInputElement | undefined;
  const [mounted, setMounted] = createSignal(false);
  /** Everything but the zooming card is faded in */
  const [shown, setShown] = createSignal(false);
  const [view, setView] = createSignal<"tabs" | "recent">("tabs");
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [recent, setRecent] = createSignal<ContainerTab[]>([]);
  /** How far the page has been pulled up from the bar, while it is */
  const [pullProgress, setPullProgress] = createSignal<number | null>(null);
  let unmountTimer: number | undefined;
  /** The active card has been scrolled into view for the pull */
  let pullReady = false;

  const matches = (tab: ContainerTab) =>
    `${tab.title}\n${tab.content ?? ""}`.toLowerCase().includes(query().trim().toLowerCase());
  const tabs = createMemo(() => props.store.editorContainers().filter(matches));

  const card = (id: string) =>
    gridRef?.querySelector<HTMLElement>(`[data-tab-card="${id}"] .nib-card-page`) ?? null;

  const fitPages = () => {
    const width = gridRef?.querySelector<HTMLElement>(".nib-card")?.offsetWidth;
    if (width) gridRef?.style.setProperty("--nib-card-scale", String(width / window.innerWidth));
  };
  createEffect(() => {
    if (!mounted()) return;
    tabs();
    recent();
    view();
    queueMicrotask(fitPages);
    window.addEventListener("resize", fitPages);
    onCleanup(() => window.removeEventListener("resize", fitPages));
  });

  /** Where a card has to be to lie exactly over the page at `from`, measured without moving it. */
  const cardOver = (el: HTMLElement, from: { left: number; top: number; width: number }) => {
    el.style.transform = "";
    const still = el.querySelector(".nib-page")?.getBoundingClientRect();
    if (!still) return null;
    const card = el.getBoundingClientRect();
    const larger = from.width / card.width;
    // The card leaves out the top of the page
    const crop = (card.top - still.top) * larger;
    const transform = `translate3d(${from.left - card.left}px, ${from.top + crop - card.top}px, 0) scale(${larger.toFixed(5)})`;
    return { card, still, transform };
  };

  /**
   * Moves a card between its place in the grid and the page it stands for. The page itself makes the
   * same movement underneath: the card leaves out its top and bottom, which fade instead of vanishing.
   */
  const zoom = async (el: HTMLElement, direction: "in" | "out", onStart: () => void) => {
    const page = props.page();
    const full = { width: window.innerWidth, left: 0, top: 0 };
    // Pulled up by the finger, the page is smaller and higher already
    const from = direction === "in" && page ? page.getBoundingClientRect() : full;
    // A card that followed the finger is a layer of its own already
    const ready = el.classList.contains("is-zooming");
    const over = page && cardOver(el, from);
    if (!page || !over) return onStart();
    const { card, still } = over;
    const place = (left: number, top: number, scale: number) => ({
      transform: `translate3d(${left}px, ${top}px, 0) scale(${scale.toFixed(5)})`,
    });
    const cardAway = { transform: over.transform };
    const pageAway = place(card.left, still.top, card.width / full.width);
    const cardPath = [cardAway, { transform: "none" }];
    const pagePath = [place(from.left, from.top, from.width / full.width), pageAway];
    const timing = { duration: ZOOM_MS, easing: EASE, fill: "both" } as const;

    // Painted as layers of their own first, or the movement would be well under way when it is seen.
    // Until then the card lies over the page it looks like.
    el.classList.add("is-zooming");
    page.style.willChange = "transform";
    if (direction === "in") el.style.transform = cardAway.transform;
    if (!ready) {
      await nextFrame();
      await nextFrame();
    }
    el.style.transform = "";
    onStart();
    page.style.transition = "none";
    page.style.transformOrigin = "0 0";
    const animations = [
      el.animate(direction === "in" ? cardPath : cardPath.reverse(), timing),
      page.animate(direction === "in" ? pagePath : pagePath.reverse(), timing),
    ];
    await Promise.allSettled(animations.map((animation) => animation.finished));
    page.style.transformOrigin = "";
    page.style.willChange = "";
    animations.forEach((animation) => animation.cancel());
    el.classList.remove("is-zooming");
  };

  const resetPage = () => {
    const page = props.page();
    if (!page) return;
    page.style.transition = "none";
    page.style.transform = "";
    page.style.borderRadius = "";
  };

  const open = async () => {
    window.clearTimeout(unmountTimer);
    // Drawn already while the page was pulled up, with the card over it
    const prepared = mounted() && pullReady;
    if (!prepared) {
      setView("tabs");
      setQuery("");
      setSearching(false);
      captureNote(props.store.activeEditorContainer());
      setMounted(true);
      // Called from an effect, where Solid only draws the cards once that has returned
      await Promise.resolve();
      if (!props.store.mobileTabsOpen()) return setMounted(false);
      fitPages();
    }
    const active = card(props.store.activeEditorId());
    if (!prepared) active?.scrollIntoView({ block: "center" });
    const show = () => {
      setShown(true);
      setPullProgress(null);
    };
    if (active && areAnimationsEnabled()) await zoom(active, "in", show);
    else show();
    if (props.store.mobileTabsOpen()) resetPage();
  };

  // While the page is pulled up, the overview is drawn around it and its card lies over it
  createEffect(
    on(
      overviewPull,
      (pull) => {
        if (props.store.mobileTabsOpen() || !areAnimationsEnabled()) return;
        window.clearTimeout(unmountTimer);
        if (pull) {
          if (!mounted()) {
            setView("tabs");
            setQuery("");
            setSearching(false);
            setMounted(true);
            return;
          }
          const el = card(props.store.activeEditorId());
          if (!el) return;
          if (!pullReady) {
            fitPages();
            el.scrollIntoView({ block: "center" });
            pullReady = true;
          }
          const over = cardOver(el, pull.rect);
          if (!over) return;
          el.classList.add("is-zooming");
          el.style.transform = over.transform;
          setPullProgress(pull.progress);
          return;
        }
        // Let go without opening: the page goes back, and the overview away
        const el = card(props.store.activeEditorId());
        el?.classList.remove("is-zooming");
        if (el) el.style.transform = "";
        setPullProgress(null);
        unmountTimer = window.setTimeout(() => {
          if (props.store.mobileTabsOpen() || overviewPull()) return;
          pullReady = false;
          setMounted(false);
        }, 360);
      },
      { defer: true },
    ),
  );

  const close = async () => {
    resetPage();
    const active = card(props.store.activeEditorId());
    // A new tab is the last one, possibly out of sight
    active?.scrollIntoView({ block: "nearest" });
    const leave = () => setShown(false);
    if (active && view() === "tabs" && areAnimationsEnabled()) {
      await zoom(active, "out", leave);
    } else {
      leave();
      if (areAnimationsEnabled()) await wait(320);
    }
    if (!props.store.mobileTabsOpen()) {
      pullReady = false;
      setMounted(false);
    }
  };

  createEffect(
    on(
      () => props.store.mobileTabsOpen(),
      (isOpen) => void (isOpen ? open() : mounted() && close()),
      { defer: true },
    ),
  );

  const dismiss = () => props.store.setMobileTabsOpen(false);

  const openTab = async (id: string) => {
    await props.store.selectContainer(id, false);
    // Let the editor behind show the note before the page lands on it
    await nextFrame();
    dismiss();
  };

  const closeTabs = async (ids: string[]) =>
    rearrange(gridRef, "[data-tab-card]", async () => {
      for (const id of ids) {
        const tab = props.store.editorContainers().find((c) => c.id === id);
        const lastBlank = props.store.editorContainers().length === 1 && tab?.isBlank;
        if (!tab || lastBlank) continue;
        forgetNote(id);
        await props.store.closeTab(id);
      }
      const [only] = props.store.editorContainers();
      if (props.store.editorContainers().length === 1 && only.isBlank) dismiss();
    });

  const newTab = () => {
    props.store.openEmptyTab();
    queueMicrotask(dismiss);
  };

  const showCardMenu = (tab: ContainerTab, x: number, y: number) => {
    const others = props.store.editorContainers().filter((c) => c.id !== tab.id);
    const items: ContextMenuItem[] = [
      {
        label: t("Close Tab"),
        icon: () => <X size={18} />,
        onSelect: () => void closeTabs([tab.id]),
      },
      {
        label: t("Close Other Tabs"),
        disabled: others.length === 0,
        onSelect: () => void closeTabs(others.map((c) => c.id)),
      },
    ];
    props.store.openContextMenu(x, y, items);
  };

  const showMenu = (e: MouseEvent) => {
    const { left, bottom } = (e.currentTarget as HTMLElement).getBoundingClientRect();
    props.store.openContextMenu(left, bottom + 8, [
      {
        label: t("Settings"),
        icon: () => <Settings size={18} />,
        onSelect: () => {
          dismiss();
          props.store.openSettings();
        },
      },
      { type: "separator" },
      {
        label: t("Close All Tabs"),
        danger: true,
        icon: () => <Trash2 size={18} />,
        onSelect: () => void closeTabs(props.store.editorContainers().map((c) => c.id)),
      },
    ]);
  };

  // Read once the overview has come to rest, so that they are there when looked at
  const [settled, setSettled] = createSignal(false);
  createEffect(() => {
    if (!shown()) return void setSettled(false);
    const timer = window.setTimeout(() => setSettled(true), ZOOM_MS + 50);
    onCleanup(() => window.clearTimeout(timer));
  });
  createEffect(() => {
    if (!settled() && view() !== "recent") return;
    let cancelled = false;
    onCleanup(() => (cancelled = true));
    void Promise.all(
      recentNotes(props.store.fileTree()).map(async (node): Promise<ContainerTab> => ({
        id: `recent:${node.path}`,
        kind: "editor",
        paneId: "",
        title: node.name.replace(MARKDOWN, ""),
        path: node.path,
        content: (await rereadNote(node.path).catch(() => null)) ?? "",
      })),
    ).then((notes) => !cancelled && setRecent(notes));
  });

  // The other cards come from the side their button is on, the recent ones once they are read
  createEffect(
    on(
      () => [view(), view() === "recent" && recent().length > 0] as const,
      ([now, loaded], before) => {
        if (!before || !shown() || (now === "recent" && !loaded) || !areAnimationsEnabled()) return;
        gridRef?.animate(
          [{ opacity: 0, transform: `translate3d(${now === "recent" ? -36 : 36}px, 0, 0)` }, {}],
          { duration: 300, easing: EASE },
        );
      },
    ),
  );

  const openRecent = async (path: string) => {
    await props.store.openFile(path);
    dismiss();
  };

  return (
    <Show when={mounted()}>
      <div
        class={`nib-overview ${shown() ? "is-shown" : ""} ${pullProgress() !== null && !shown() ? "is-pulling" : ""}`}
        style={{ "--nib-pull": String(pullProgress() ?? 0) }}
        role="dialog"
        aria-label={t("Tabs")}
      >
        <div class="nib-overview-top">
          <Show
            when={searching()}
            fallback={
              <button
                class="nib-glass nib-round-btn"
                aria-label={t("Search Tabs")}
                onClick={() => {
                  setSearching(true);
                  queueMicrotask(() => searchRef?.focus());
                }}
              >
                <Search size={20} />
              </button>
            }
          >
            <label class="nib-glass nib-overview-search">
              <Search size={17} />
              <input
                ref={searchRef}
                type="text"
                autocapitalize="none"
                autocorrect="off"
                spellcheck={false}
                enterkeyhint="search"
                placeholder={view() === "tabs" ? t("Search Tabs") : t("Search Recent")}
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
            <button
              class="nib-glass nib-round-btn"
              aria-label={t("Cancel")}
              onClick={() => {
                setSearching(false);
                setQuery("");
              }}
            >
              <X size={20} />
            </button>
          </Show>
          <Show when={!searching()}>
            <button class="nib-glass nib-round-btn" aria-label={t("More")} onClick={showMenu}>
              <MoreHorizontal size={21} />
            </button>
          </Show>
        </div>

        <div class="nib-overview-grid" ref={gridRef}>
          <Show
            when={view() === "tabs"}
            fallback={
              <For each={recent().filter(matches)}>
                {(tab) => <Card store={props.store} tab={tab} active={false} onOpen={() => void openRecent(tab.path!)} />}
              </For>
            }
          >
            <For each={tabs().map((tab) => tab.id)}>
              {(id) => (
                <Show when={props.store.editorContainers().find((c) => c.id === id)}>
                  {(tab) => (
                    <Card
                      store={props.store}
                      tab={tab()}
                      active={id === props.store.activeEditorId()}
                      onOpen={() => void openTab(id)}
                      onClose={() => void closeTabs([id])}
                      onMenu={(x, y) => showCardMenu(tab(), x, y)}
                    />
                  )}
                </Show>
              )}
            </For>
          </Show>
        </div>

        <div class="nib-overview-bottom">
          <button class="nib-glass nib-round-btn is-large" aria-label={t("New Tab")} onClick={newTab}>
            <Plus size={24} />
          </button>
          <Segments
            class="nib-glass"
            segments={[
              { id: "recent", label: t("Recent") },
              {
                id: "tabs",
                label:
                  props.store.editorContainers().length === 1
                    ? t("1 Tab")
                    : t("{count} Tabs", { count: props.store.editorContainers().length }),
              },
            ]}
            selected={view()}
            onSelect={(next) => setView(next === "recent" ? "recent" : "tabs")}
          />
          <button class="nib-round-btn is-large is-done" aria-label={t("Done")} onClick={dismiss}>
            <Check size={24} />
          </button>
        </div>
      </div>
    </Show>
  );
}
