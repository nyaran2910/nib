import { areAnimationsEnabled } from "./longPress";

const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * Lets the items of a list glide to their new places when a change moves them, and fades in those
 * that are new. Only what is on screen is animated, so the length of the list does not matter.
 */
export async function rearrange(
  list: HTMLElement | undefined,
  selector: string,
  change: () => unknown,
  { duration = 300, enterFrom = "none" } = {},
): Promise<void> {
  if (!list || !areAnimationsEnabled()) {
    await change();
    return;
  }
  const items = () => Array.from(list.querySelectorAll<HTMLElement>(selector));
  const before = new Map(items().map((item) => [item, item.getBoundingClientRect()]));
  const pending = change();
  if (pending instanceof Promise) await pending;
  const view = list.getBoundingClientRect();
  for (const item of items()) {
    const to = item.getBoundingClientRect();
    const from = before.get(item);
    const onScreen = (rect: DOMRect) => rect.bottom > view.top && rect.top < view.bottom;
    if (!onScreen(to) && !(from && onScreen(from))) continue;
    if (!from) {
      item.animate([{ opacity: 0, transform: enterFrom }, {}], { duration, easing: EASE });
    } else if (from.left !== to.left || from.top !== to.top) {
      const transform = `translate3d(${from.left - to.left}px, ${from.top - to.top}px, 0)`;
      item.animate([{ transform }, { transform: "none" }], { duration, easing: EASE });
    }
  }
}
