import type { NibCommand } from "../plugins/types";
import { isPlainChord, matchesKeybinding } from "../utils/keybinds";
import { isComposingKey } from "../utils/listCursor";
import type { KeyPlace, KeyRule } from "./resolve";
import { matchesWhen, type KeyContext } from "./when";

/** How long "g" waits for a possible "g g" before it runs on its own */
const AMBIGUOUS_MS = 500;
const MODIFIERS = new Set(["Meta", "Control", "Shift", "Alt", "AltGraph", "CapsLock", "Fn"]);

export interface KeyFocus {
  /** The container and panel whose keys apply */
  at: KeyPlace;
  /** Names a command's `when` can test: the container, "input", "list", the Vim mode */
  context: KeyContext;
  /** A plain key would end up as text, so sequences starting with one stay off */
  typing: boolean;
}

export interface PendingKeys {
  chords: string[];
  next: KeyRule[];
}

export interface KeyDispatcherOptions {
  rules: (at: KeyPlace) => KeyRule[];
  /** Where the focus is, or null when the open window handles its own keys */
  focus: () => KeyFocus | null;
  run: (command: NibCommand) => void;
  onPending: (pending: PendingKeys | null) => void;
}

export function createKeyDispatcher(options: KeyDispatcherOptions) {
  let pending: PendingKeys | null = null;
  let ambiguous: number | undefined;

  const setPending = (next: PendingKeys | null) => {
    window.clearTimeout(ambiguous);
    if (pending !== next) options.onPending(next);
    pending = next;
  };

  const applicable = (focus: KeyFocus): KeyRule[] =>
    options.rules(focus.at).filter((rule) => {
      if (focus.typing && isPlainChord(rule.chords[0])) return false;
      return matchesWhen(rule.when, focus.context);
    });

  const handle = (e: KeyboardEvent): void => {
    if (MODIFIERS.has(e.key) || isComposingKey(e)) return;
    const focus = options.focus();
    if (!focus) {
      setPending(null);
      return;
    }

    const depth = pending?.chords.length ?? 0;
    const fits = (pending?.next ?? applicable(focus)).filter((rule) =>
      matchesKeybinding(e, rule.chords[depth]),
    );
    if (fits.length === 0) {
      if (!pending) return;
      // The sequence leads nowhere: swallow the key rather than run half of it
      setPending(null);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    const complete = fits
      .filter((rule) => rule.chords.length === depth + 1)
      .reduce<KeyRule | null>((best, rule) => (best && best.rank >= rule.rank ? best : rule), null);
    const longer = fits.filter((rule) => rule.chords.length > depth + 1);

    // Pickers move their own selection, with the same keys
    if (complete?.command.container === "list") return;

    e.preventDefault();
    e.stopPropagation();
    if (complete && !longer.some((rule) => rule.rank >= complete.rank)) {
      setPending(null);
      if (!(e.repeat && complete.command.noRepeat)) options.run(complete.command);
      return;
    }

    setPending({
      chords: [...(pending?.chords ?? []), fits[0].chords[depth]],
      next: longer,
    });
    if (complete) {
      ambiguous = window.setTimeout(() => {
        setPending(null);
        options.run(complete.command);
      }, AMBIGUOUS_MS);
    }
  };

  return { handle, cancel: () => setPending(null) };
}
