import { For, createEffect, on, onCleanup, onMount } from "solid-js";
import { areAnimationsEnabled, createLongPress } from "../utils/longPress";

export interface Segment {
  id: string;
  label: string;
}

/** The choice between a few views, with a highlight that slides from one to the next. */
export function Segments(props: {
  class: string;
  segments: Segment[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  onMenu?: (x: number, y: number, id: string) => void;
}) {
  let listRef: HTMLDivElement | undefined;
  let thumbRef: HTMLSpanElement | undefined;
  let last: { left: number; width: number } | null = null;

  const place = (animate: boolean) => {
    const button = listRef?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!thumbRef) return;
    thumbRef.style.opacity = button ? "1" : "0";
    if (!button?.offsetWidth) return;
    const next = { left: button.offsetLeft, width: button.offsetWidth };
    thumbRef.style.transform = `translate3d(${next.left}px, 0, 0)`;
    thumbRef.style.width = `${next.width}px`;
    if (animate && last && last.left !== next.left && areAnimationsEnabled()) {
      // Grown by scaling rather than by its width, which the compositor cannot animate
      const scale = last.width / next.width;
      thumbRef.animate(
        [
          { transform: `translate3d(${last.left}px, 0, 0) scaleX(${scale})` },
          { transform: `translate3d(${next.left}px, 0, 0)` },
        ],
        { duration: 320, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
      );
    }
    last = next;
  };

  createEffect(
    on(
      () => props.selected,
      () => place(true),
      { defer: true },
    ),
  );
  onMount(() => {
    const observer = new ResizeObserver(() => place(false));
    observer.observe(listRef!);
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class={`nib-segments ${props.class}`} role="tablist" ref={listRef}>
      <span class="nib-segments-thumb" ref={thumbRef} />
      <For each={props.segments.map((segment) => segment.id)}>
        {(id) => {
          const press = props.onMenu && createLongPress((x, y) => props.onMenu?.(x, y, id));
          return (
            <button
              role="tab"
              aria-selected={id === props.selected}
              onTouchStart={press?.onTouchStart}
              onTouchMove={press?.onTouchMove}
              onTouchEnd={press?.onTouchEnd}
              onTouchCancel={press?.onTouchCancel}
              onClick={() => !press?.wasLongPress() && props.onSelect(id)}
            >
              {props.segments.find((segment) => segment.id === id)?.label}
            </button>
          );
        }}
      </For>
    </div>
  );
}
