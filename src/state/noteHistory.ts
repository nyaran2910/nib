import { createEffect, createSignal, on } from "solid-js";

const LIMIT = 100;

/** Back and forward through the notes shown so far, like a browser. */
export function createNoteHistory(
  current: () => string | null,
  open: (path: string) => Promise<void>,
) {
  const [trail, setTrail] = createSignal<{ paths: string[]; at: number }>({ paths: [], at: -1 });

  createEffect(
    on(current, (path) => {
      const { paths, at } = trail();
      if (!path || paths[at] === path) return;
      const next = [...paths.slice(0, at + 1), path].slice(-LIMIT);
      setTrail({ paths: next, at: next.length - 1 });
    }),
  );

  const canGo = (step: 1 | -1): boolean => {
    const { paths, at } = trail();
    return at + step >= 0 && at + step < paths.length;
  };

  const go = async (step: 1 | -1): Promise<void> => {
    let { paths, at } = trail();
    let target = at + step;
    while (target >= 0 && target < paths.length) {
      // Moved first, so showing the note is not recorded as a new visit
      setTrail({ paths, at: target });
      try {
        await open(paths[target]);
        return;
      } catch {
        // Deleted meanwhile: forget it and look further
        paths = paths.filter((_, i) => i !== target);
        if (step === -1) {
          at -= 1;
          target -= 1;
        }
      }
    }
    setTrail({ paths, at });
  };

  return {
    /** How far along the trail the note in front is */
    place: () => trail().at,
    canGoBack: () => canGo(-1),
    canGoForward: () => canGo(1),
    goBack: () => go(-1),
    goForward: () => go(1),
    renamed: (path: string, next: string) =>
      setTrail(({ paths, at }) => ({ paths: paths.map((p) => (p === path ? next : p)), at })),
  };
}
