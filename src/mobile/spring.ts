import { areAnimationsEnabled } from "../utils/longPress";

const STIFFNESS = 340;
const DAMPING = 36;
const FRAME_MS = 1000 / 60;

interface Point {
  value: number;
  /** In units per second */
  velocity: number;
}

function advance({ value, velocity }: Point, target: number, seconds: number): Point {
  // Small fixed steps stay stable when a frame comes late
  for (let left = seconds; left > 0; left -= 0.004) {
    const dt = Math.min(left, 0.004);
    velocity += (STIFFNESS * (target - value) - DAMPING * velocity) * dt;
    value += velocity * dt;
  }
  return { value, velocity };
}

const settled = ({ value, velocity }: Point, target: number, tolerance: number): boolean =>
  Math.abs(target - value) < tolerance && Math.abs(velocity) < tolerance * 20;

/**
 * A value that follows the finger and then settles like a spring, keeping the finger's speed. It is
 * worked out frame by frame, so it suits things that change the layout; use `createGlide` for
 * anything that only moves or fades.
 */
export function createSpring(initial: number, apply: (value: number) => void) {
  let value = initial;
  let frame: number | undefined;

  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  const set = (next: number) => {
    stop();
    value = next;
    apply(value);
  };

  return {
    get: () => value,
    stop,
    set,
    to: (target: number, tolerance: number) => {
      stop();
      if (!areAnimationsEnabled()) return set(target);
      let point: Point = { value, velocity: 0 };
      let last = performance.now();
      const step = (now: number) => {
        point = advance(point, target, Math.min(0.064, (now - last) / 1000));
        last = now;
        if (settled(point, target, tolerance)) return set(target);
        value = point.value;
        apply(value);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    },
  };
}

export type Look = Partial<Record<"transform" | "opacity" | "translate", string>>;
export type Layer = [element: HTMLElement | undefined, look: Look];

/**
 * The same spring for things that only move or fade. Once the finger lets go, the whole movement is
 * handed over to the system's compositor: it runs at the screen's full rate, where JavaScript gets
 * 60 frames a second in an iOS web view, and does not stutter while a note is being loaded.
 */
export function createGlide(initial: number, layers: (value: number) => Layer[]) {
  let value = initial;
  let running: { target: number; path: number[]; animations: Animation[] } | null = null;

  const show = (at: number) => {
    for (const [element, look] of layers(at)) if (element) Object.assign(element.style, look);
  };
  const get = (): number => {
    if (!running) return value;
    const time = Number(running.animations[0]?.currentTime ?? Infinity) / FRAME_MS;
    const index = Math.min(running.path.length - 1, Math.max(0, Math.floor(time)));
    const next = Math.min(running.path.length - 1, index + 1);
    return running.path[index] + (running.path[next] - running.path[index]) * (time - index || 0);
  };
  const cancel = () => {
    const animations = running?.animations ?? [];
    running = null;
    for (const animation of animations) animation.cancel();
  };
  const set = (next: number) => {
    cancel();
    value = next;
    show(value);
  };

  return {
    get,
    set,
    isMoving: () => running !== null,
    /** Catches it where it is. */
    stop: () => running && set(get()),
    /** Settles on `target`; `speed` is the finger's, in units per millisecond. */
    to: (target: number, speed: number, tolerance: number, done?: () => void) => {
      // Already on the way there, and with the finger's speed
      if (running?.target === target && !done) return;
      const from = get();
      cancel();
      if (!areAnimationsEnabled() || (Math.abs(target - from) < tolerance && !speed)) {
        set(target);
        done?.();
        return;
      }
      const path = [from];
      let point: Point = { value: from, velocity: speed * 1000 };
      while (!settled(point, target, tolerance) && path.length < 120) {
        point = advance(point, target, FRAME_MS / 1000);
        path.push(point.value);
      }
      path.push(target);

      const keyframes = new Map<HTMLElement, Look[]>();
      for (const at of path) {
        for (const [element, look] of layers(at)) {
          if (element) keyframes.set(element, [...(keyframes.get(element) ?? []), look]);
        }
      }
      value = target;
      show(target);
      const timing = { duration: (path.length - 1) * FRAME_MS, easing: "linear" };
      const animations = [...keyframes].map(([element, looks]) => element.animate(looks, timing));
      const current = { target, path, animations };
      running = current;
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
        if (running !== current) return;
        running = null;
        done?.();
      });
    },
  };
}
