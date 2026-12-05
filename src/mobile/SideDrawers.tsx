import { For, Show, createEffect, onCleanup, onMount } from "solid-js";
import type { WindowStore } from "../state/store";
import { dismissKeyboard } from "../utils/keyboard";
import { Drawer } from "./Drawer";
import type { DrawerSide } from "./layout";
import { createSpring } from "./spring";

const SLOP = 10;
/** Where a flick would come to rest, judged from its speed */
const PROJECT_MS = 160;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Something under the finger that can still scroll the way it is moving keeps the gesture. */
function scrollsSideways(from: HTMLElement | null, dx: number): boolean {
  for (let el = from; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 4) continue;
    if (!/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
    if (dx > 0 ? el.scrollLeft > 0 : el.scrollLeft < el.scrollWidth - el.clientWidth - 1) return true;
  }
  return false;
}

/** The two side panels. One position covers both: 1 is the left one open, -1 the right one. */
export function SideDrawers(props: { store: WindowStore; blocked: () => boolean }) {
  const wraps: Partial<Record<DrawerSide, HTMLDivElement>> = {};
  let backdropRef: HTMLDivElement | undefined;
  let touching = false;

  const rightEnabled = () => props.store.config().mobile.right_panel;
  const target = () => (props.store.leftVisible() ? 1 : props.store.rightVisible() ? -1 : 0);

  const position = createSpring(0, (at) => {
    if (wraps.left) wraps.left.style.transform = `translate3d(${(clamp(at, 0, 1) - 1) * 101}%, 0, 0)`;
    if (wraps.right) wraps.right.style.transform = `translate3d(${(1 - clamp(-at, 0, 1)) * 101}%, 0, 0)`;
    if (backdropRef) backdropRef.style.opacity = String(Math.min(1, Math.abs(at)));
  });

  createEffect(() => {
    const open = target();
    // A focused create or rename field would otherwise keep the keyboard up over the note
    const focused = document.activeElement;
    if (open === 0 && (wraps.left?.contains(focused) || wraps.right?.contains(focused))) dismissKeyboard();
    if (!touching) position.to(open, 0, 0.001);
  });

  const widthOf = (at: number) => (at < 0 ? wraps.right : wraps.left)?.offsetWidth || 330;

  let start = { x: 0, y: 0, at: 0 };
  let last = { x: 0, time: 0, speed: 0 };
  let state: "idle" | "deciding" | "dragging" | "refused" = "idle";

  const onStart = (e: TouchEvent) => {
    state = "idle";
    const el = e.target as HTMLElement | null;
    if (props.blocked() || e.touches.length !== 1 || el?.closest("input, textarea, select, .nib-bar, .nib-toolbar")) return;
    const { clientX: x, clientY: y } = e.touches[0];
    start = { x, y, at: position.get() };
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
      const allowed = closed
        ? (dx > 0 || rightEnabled()) && !scrollsSideways(e.target as HTMLElement, dx)
        : Math.sign(dx) !== Math.sign(start.at);
      if (!sideways || !allowed) {
        state = "refused";
        return;
      }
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
    const open = start.at || Math.sign(dx);
    const at = start.at + (x - start.x) / widthOf(open);
    position.set(open > 0 ? clamp(at, 0, 1) : clamp(at, -1, 0));
  };

  const onEnd = () => {
    if (state !== "dragging") return;
    state = "idle";
    touching = false;
    const at = position.get();
    const width = widthOf(at || start.at);
    const speed = performance.now() - last.time > 80 ? 0 : last.speed / width;
    const rest = at + speed * PROJECT_MS;
    const goal = rest > 0.5 ? 1 : rest < -0.5 ? -1 : 0;
    position.to(goal, speed, 0.001);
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
