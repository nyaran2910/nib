import { Check, MoreHorizontal, Plus, Search, Settings, Trash2, X } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { ContextMenuItem } from "../components/ContextMenu";
import { t } from "../i18n";
import { rereadNote, type FileNode } from "../state/ipc";
import type { ContainerTab, WindowStore } from "../state/store";
import { areAnimationsEnabled, createLongPress } from "../utils/longPress";
import { NotePage, forgetNote } from "./NotePage";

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

  const matches = (tab: ContainerTab) =>
    `${tab.title}\n${tab.content ?? ""}`.toLowerCase().includes(query().trim().toLowerCase());
  const tabs = createMemo(() => props.store.editorContainers().filter(matches));

  const card = (id: string) =>
    gridRef?.querySelector<HTMLElement>(`[data-tab-card="${id}"] .nib-card-page`) ?? null;

  /** The transform that puts a card's page exactly over the page it stands for. */
  const overPage = (el: HTMLElement, page: DOMRect) => {
    const rect = el.getBoundingClientRect();
    const scale = page.width / rect.width;
    // The card leaves out the top of the page, so it starts that much lower
    const still = el.querySelector(".nib-page")?.getBoundingClientRect();
    const crop = still ? (rect.top - still.top) * scale : 0;
    return `translate3d(${page.left - rect.left}px, ${page.top + crop - rect.top}px, 0) scale(${scale.toFixed(5)})`;
  };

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

  const zoom = async (el: HTMLElement, page: DOMRect, direction: "in" | "out") => {
    const away = overPage(el, page);
    el.classList.add("is-zooming");
    el.style.transition = "none";
    el.style.transform = direction === "in" ? away : "none";
    await nextFrame();
    el.style.transition = `transform ${ZOOM_MS}ms ${EASE}, border-radius ${ZOOM_MS}ms ${EASE}`;
    el.style.transform = direction === "in" ? "none" : away;
    await wait(ZOOM_MS);
    el.classList.remove("is-zooming");
    el.style.transition = "";
    el.style.transform = "";
  };

  const resetPage = () => {
    const page = props.page();
    if (!page) return;
    page.style.transition = "none";
    page.style.transform = "";
    page.style.borderRadius = "";
    page.style.visibility = "";
  };

  const open = async () => {
    setView("tabs");
    setQuery("");
    setSearching(false);
    setMounted(true);
    fitPages();
    const active = card(props.store.activeEditorId());
    active?.scrollIntoView({ block: "center" });
    const page = props.page();
    const rect = page?.getBoundingClientRect();
    if (active && rect && areAnimationsEnabled()) {
      const zooming = zoom(active, rect, "in");
      await nextFrame();
      if (page) page.style.visibility = "hidden";
      setShown(true);
      await zooming;
    } else {
      setShown(true);
    }
    if (props.store.mobileTabsOpen()) resetPage();
  };

  const close = async () => {
    resetPage();
    const active = card(props.store.activeEditorId());
    setShown(false);
    if (areAnimationsEnabled()) {
      const full = new DOMRect(0, 0, window.innerWidth, window.innerHeight);
      if (active && view() === "tabs") await zoom(active, full, "out");
      else await wait(220);
    }
    if (!props.store.mobileTabsOpen()) setMounted(false);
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

  /** Lets the remaining cards glide to their new places. */
  const rearrange = async (change: () => Promise<void>) => {
    const cards = () => Array.from(gridRef?.querySelectorAll<HTMLElement>("[data-tab-card]") ?? []);
    const before = new Map(cards().map((el) => [el, el.getBoundingClientRect()]));
    await change();
    if (!areAnimationsEnabled()) return;
    for (const el of cards()) {
      const from = before.get(el);
      const to = el.getBoundingClientRect();
      if (!from || (from.left === to.left && from.top === to.top)) continue;
      el.animate(
        [
          { transform: `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0)` },
          { transform: "none" },
        ],
        { duration: 300, easing: EASE },
      );
    }
  };

  const closeTabs = async (ids: string[]) =>
    rearrange(async () => {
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

  // Recent notes are read when first looked at
  createEffect(() => {
    if (!mounted() || view() !== "recent") return;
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

  const openRecent = async (path: string) => {
    await props.store.openFile(path);
    dismiss();
  };

  return (
    <Show when={mounted()}>
      <div class={`nib-overview ${shown() ? "is-shown" : ""}`} role="dialog" aria-label={t("Tabs")}>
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
          <div class="nib-glass nib-segments" role="tablist">
            <button
              role="tab"
              aria-selected={view() === "recent"}
              class={view() === "recent" ? "is-selected" : ""}
              onClick={() => setView("recent")}
            >
              {t("Recent")}
            </button>
            <button
              role="tab"
              aria-selected={view() === "tabs"}
              class={view() === "tabs" ? "is-selected" : ""}
              onClick={() => setView("tabs")}
            >
              {props.store.editorContainers().length === 1
                ? t("1 Tab")
                : t("{count} Tabs", { count: props.store.editorContainers().length })}
            </button>
          </div>
          <button class="nib-round-btn is-large is-done" aria-label={t("Done")} onClick={dismiss}>
            <Check size={24} />
          </button>
        </div>
      </div>
    </Show>
  );
}
