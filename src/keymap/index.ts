import { createMemo, createSignal } from "solid-js";
import { commandCatalog } from "../containers/catalog";
import { pluginRegistry } from "../plugins/registry";
import type { AppConfig } from "../state/ipc";
import { matchesKeybinding } from "../utils/keybinds";
import type { PendingKeys } from "./dispatcher";
import { buildKeyRules, homeKeys, type KeyPlace, type KeyRule } from "./resolve";

/** The keys in force right now: presets, panels, containers and the user's changes combined. */
export function createKeymap(config: () => AppConfig) {
  // Built per place on first use, and again after any change to the config or the commands
  const cache = createMemo(() => {
    config();
    commandCatalog();
    return new Map<string, KeyRule[]>();
  });
  const rulesAt = (at: KeyPlace): KeyRule[] => {
    const key = `${at.container ?? ""}|${at.panel ?? ""}`;
    const built = cache();
    let rules = built.get(key);
    if (!rules) {
      rules = buildKeyRules(config(), commandCatalog(), at);
      built.set(key, rules);
    }
    return rules;
  };
  const [pending, setPending] = createSignal<PendingKeys | null>(null);

  return {
    rulesAt,
    /** Keys typed so far of a sequence such as "Ctrl-x Ctrl-s" */
    pending,
    setPending,
    /** First key sequence of a command where it lives, for menus and tooltips; "" when it has none. */
    keyOf: (commandId: string): string => {
      commandCatalog();
      const command = pluginRegistry.getCommand(commandId);
      return command ? (homeKeys(config(), command)[0] ?? "") : "";
    },
    /** The single-chord action of a container or of pickers ("list") that a key stands for. */
    actionFor: (scope: string, e: KeyboardEvent): string | null => {
      const rule = rulesAt({ container: scope }).find(
        (r) =>
          r.command.container === scope &&
          r.chords.length === 1 &&
          matchesKeybinding(e, r.chords[0]),
      );
      return rule ? rule.command.id.slice(scope.length + 1) : null;
    },
  };
}

export type Keymap = ReturnType<typeof createKeymap>;
