import { createSignal } from "solid-js";

/** The note page while it is pulled up from the bar on its way into the tab overview. */
export interface OverviewPull {
  /** Where the page is now */
  rect: DOMRect;
  /** 0 at the start of the pull, 1 halfway up the screen */
  progress: number;
}

/** Set by the bar while the finger pulls, read by the overview to draw itself around the page. */
export const [overviewPull, setOverviewPull] = createSignal<OverviewPull | null>(null);
