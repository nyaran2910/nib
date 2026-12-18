import { For, Show, createEffect, onCleanup, onMount } from "solid-js";
import type { WindowStore } from "../state/store";
import { dismissKeyboard } from "../utils/keyboard";
import { Drawer } from "./Drawer";
import type { DrawerSide } from "./layout";
import { createGlide } from "./spring";

const SLOP = 10;
/** A closed panel opens only from a swipe that starts this close to its edge of the screen */
const EDGE = 28;
/** Where a flick would come to rest, judged from its speed */
const PROJECT_MS = 160;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The screen edge a touch starts on, if any. */
const edgeAt = (x: number): DrawerSide | null =>
  x <= EDGE ? "left" : x >= window.innerWidth - EDGE ? "right" : null;

/** The two side panels. One position covers both: 1 is the left one open, -1 the right one. */
export function SideDrawers(props: { store: WindowStore; blocked: () => boolean }) {
  const wraps: Partial<Record<DrawerSide, HTMLDivElement>> = {};
  let backdropRef: HTMLDivElement | undefined;
  let touching = false;

  const rightEnabled = () => props.store.config().mobile.right_panel;
  const target = () => (props.store.leftVisible() ? 1 : props.store.rightVisible() ? -1 : 0);

  const position = createGlide(0, (at) => [
    [wraps.left, { transform: `translate3d(${(clamp(at, 0, 1) - 1) * 101}%, 0, 0)` }],
    [wraps.right, { transform: `translate3d(${(1 - clamp(-at, 0, 1)) * 101}%, 0, 0)` }],
    [backdropRef, { opacity: String(Math.min(1, Math.abs(at))) }],
  ]);

  createEffect(() => {
    const open = target();
    // A focused create or rename field would otherwise keep the keyboard up over the note
    const focused = document.activeElement;
    if (open === 0 && (wraps.left?.contains(focused) || wraps.right?.contains(focused))) dismissKeyboard();
    if (!touching) position.to(open, 0, 0.001);
  });

  const widthOf = (at: number) => (at < 0 ? wraps.right : wraps.left)?.offsetWidth || 330;

  let start = { x: 0, y: 0, at: 0, edge: null as DrawerSide | null };
  let side = 1;
  let last = { x: 0, time: 0, speed: 0 };
  let state: "idle" | "deciding" | "dragging" | "refused" = "idle";

  const onStart = (e: TouchEvent) => {
    state = "idle";
    const el = e.target as HTMLElement | null;
    if (props.blocked() || e.touches.length !== 1 || el?.closest("input, textarea, select, .nib-bar, .nib-toolbar")) return;
    const { clientX: x, clientY: y } = e.touches[0];
    start = { x, y, at: position.get(), edge: edgeAt(x) };
    last = { x, time: performance.now(), speed: 0 };
    state = "deciding";
  };

  const onMove = (e: TouchEvent) => {
    if (state === "idle" || state === "refused" || e.touches.length !== 1) return;
    const { clientX: x, clientY: y } = e.touches[0];
    const dx = x - start.x;
    if (state === "deciding") {
      if (Math.hypot(dx, y - start.y) < SLOP) return;
      const closed = Math.abs(start.at) < 0.5;
      const sideways = Math.abs(dx) > Math.abs(y - start.y) * 1.2;
      // Closed, a panel comes out only from its own edge, so swipes on the note stay the note's.
      // Open, it closes with a swipe anywhere.
      const allowed = closed
        ? (dx > 0 && start.edge === "left") || (dx < 0 && start.edge === "right" && rightEnabled())
        : Math.sign(dx) !== Math.sign(start.at);
      if (!sideways || !allowed) {
        state = "refused";
        return;
      }
      side = closed ? Math.sign(dx) : Math.sign(start.at);
      state = "dragging";
      touching = true;
      position.stop();
      start.x = x;
      dismissKeyboard();
    }
    if (e.cancelable) e.preventDefault();
    const now = performance.now();
    const speed = (x - last.x) / Math.max(1, now - last.time);
    last = { x, time: now, speed: last.speed * 0.4 + speed * 0.6 };

    // One gesture moves one panel; it does not run on into the other
    const open = side;
    const at = start.at + (x - start.x) / widthOf(open);
    position.set(open > 0 ? clamp(at, 0, 1) : clamp(at, -1, 0));
  };

  const onEnd = () => {
    if (state !== "dragging") return;
    state = "idle";
    touching = false;
    const at = position.get();
    const width = widthOf(side);
    const speed = performance.now() - last.time > 80 ? 0 : last.speed / width;
    const rest = at + speed * PROJECT_MS;
    const goal = rest * side > 0.5 ? side : 0;
    position.to(goal, goal === 0 ? 0 : speed, 0.001);
    props.store.setLeftVisible(goal === 1);
    props.store.setRightVisible(goal === -1);
  };

  onMount(() => {
    position.set(target());
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
    onCleanup(() => {
      position.stop();
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    });
  });

  return (
    <>
      <div
        ref={backdropRef}
        class={`nib-mobile-drawer-backdrop ${target() !== 0 ? "is-open" : ""}`}
        onClick={() => props.store.closeDrawers()}
      />
      <For each={["left", "right"] as const}>
        {(side) => (
          <Show when={side === "left" || rightEnabled()}>
            <div
              ref={(el) => {
                wraps[side] = el;
                position.set(position.get());
              }}
              inert={target() !== (side === "left" ? 1 : -1)}
              class={`nib-mobile-drawer-wrap is-${side}`}
            >
              <Drawer store={props.store} side={side} />
            </div>
          </Show>
        )}
      </For>
    </>
  );
}
