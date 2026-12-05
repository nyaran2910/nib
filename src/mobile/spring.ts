import { areAnimationsEnabled } from "../utils/longPress";

const STIFFNESS = 340;
const DAMPING = 36;

/** A value that follows the finger and then settles like a spring, keeping the finger's speed. */
export function createSpring(initial: number, apply: (value: number) => void) {
  let value = initial;
  let velocity = 0;
  let frame: number | undefined;

  const stop = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  const set = (next: number) => {
    stop();
    velocity = 0;
    value = next;
    apply(value);
  };

  return {
    get: () => value,
    isMoving: () => frame !== undefined,
    stop,
    set,
    /** Settles on `target`; `speed` is the finger's, in units per millisecond. */
    to: (target: number, speed = 0, tolerance = 0.3, done?: () => void) => {
      stop();
      if (!areAnimationsEnabled()) {
        set(target);
        done?.();
        return;
      }
      velocity = speed * 1000;
      let last = performance.now();
      const step = (now: number) => {
        // Small fixed steps stay stable when a frame comes late
        let left = Math.min(0.064, (now - last) / 1000);
        last = now;
        while (left > 0) {
          const dt = Math.min(left, 0.004);
          velocity += (STIFFNESS * (target - value) - DAMPING * velocity) * dt;
          value += velocity * dt;
          left -= dt;
        }
        if (Math.abs(target - value) < tolerance && Math.abs(velocity) < tolerance * 20) {
          set(target);
          done?.();
          return;
        }
        apply(value);
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    },
  };
}
