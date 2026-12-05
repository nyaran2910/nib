import { Show, createComputed, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";
import type { ContainerTab, WindowStore } from "../state/store";
import { areAnimationsEnabled } from "../utils/longPress";
import { NotePage, captureNote } from "./NotePage";

const PUSH_MS = 420;
const FADE_MS = 220;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

type Change = "push" | "pop" | "fade";

const frontNote = (store: WindowStore): ContainerTab | undefined => {
  const [pane] = store.panesInPanel("center");
  return pane && store.activeContainerInPane(pane.id);
};

/** A panel or sheet lies over the notes, even if it is just about to leave */
const isCovered = (store: WindowStore): boolean =>
  store.leftVisible() ||
  store.rightVisible() ||
  document.querySelector(".nib-modal-backdrop") !== null;

/**
 * Keeps a picture of each note that is left. Has to be created before the editor: only then does it
 * hear of a change first, while the note is still on screen.
 */
export function createLeavingNote(store: WindowStore) {
  const [leaving, setLeaving] = createSignal<{ tab: ContainerTab; covered: boolean } | null>(null);
  /** Closing a tab goes by way of another one: until the next frame it is all one change */
  let starting = false;
  let byHand = false;

  const isSeen = () =>
    !byHand &&
    !store.mobileTabsOpen() &&
    areAnimationsEnabled() &&
    !document.querySelector(".nib-shell.is-booting, .nib-overview");

  createComputed<ContainerTab | undefined>((left) => {
    const next = frontNote(store);
    if (left?.id === next?.id || starting || !store.isMobile()) return next;
    if (left) captureNote(left);
    starting = Boolean(left && untrack(isSeen));
    setLeaving(starting && left ? { tab: left, covered: untrack(() => isCovered(store)) } : null);
    return next;
  });

  return {
    leaving,
    setLeaving,
    started: () => (starting = false),
    /** Swiping shows the way already */
    setByHand: (on: boolean) => (byHand = on),
  };
}

export type LeavingNote = ReturnType<typeof createLeavingNote>;

/**
 * Takes the note in front away and brings the next one, for changes that are not made by swiping: a
 * link and Forward come in from the right, Back leaves to the right again. Under a panel or a sheet
 * the notes only fade.
 */
export function PageChange(props: {
  store: WindowStore;
  page: () => HTMLElement | undefined;
  note: LeavingNote;
}) {
  let leavingRef: HTMLDivElement | undefined;
  const currentId = createMemo(() => frontNote(props.store)?.id);

  // Where the note in front is on the trail. Back moves along it before the note changes.
  let place = 0;
  createEffect(
    on(currentId, () => {
      const back = props.store.history.place() < place;
      // The trail grows by a new visit only after this
      queueMicrotask(() => (place = props.store.history.place()));
      const left = props.note.leaving();
      const page = props.page();
      if (!left || !page) return;

      let animations: Animation[] = [];
      // The note that is left covers everything for this frame, while the next one is laid out
      const frame = requestAnimationFrame(() => {
        props.note.started();
        const closed = !props.store.editorContainers().some((tab) => tab.id === left.tab.id);
        const fades = left.covered || closed || isCovered(props.store);
        animations = play(fades ? "fade" : back ? "pop" : "push", page);
        void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
          page.classList.remove("is-arriving");
          props.note.setLeaving((shown) => (shown === left ? null : shown));
        });
      });
      onCleanup(() => {
        cancelAnimationFrame(frame);
        animations.forEach((animation) => animation.cancel());
        page.classList.remove("is-arriving");
      });
    }),
  );

  const play = (change: Change, page: HTMLElement): Animation[] => {
    if (!leavingRef) return [];
    if (change === "fade") {
      const timing = { duration: FADE_MS, easing: "ease", fill: "forwards" } as const;
      return [leavingRef.animate([{ opacity: 1 }, { opacity: 0 }], timing)];
    }
    // What lies underneath lets a little of the darker background through
    const aside = { transform: "translate3d(-30%, 0, 0)", opacity: 0.7 };
    const right = { transform: "translate3d(100%, 0, 0)", opacity: 1 };
    const still = { transform: "none", opacity: 1 };
    const timing = { duration: PUSH_MS, easing: EASE };
    // The note on the right lies on top of the one on the left
    page.classList.toggle("is-arriving", change === "push");
    return [
      leavingRef.animate([still, change === "push" ? aside : right], { ...timing, fill: "forwards" }),
      page.animate([change === "push" ? right : aside, still], timing),
    ];
  };

  return (
    <Show when={props.note.leaving()} keyed>
      {({ tab }) => (
        <div class="nib-page-leaving" ref={leavingRef}>
          <NotePage store={props.store} tab={tab} />
        </div>
      )}
    </Show>
  );
}
