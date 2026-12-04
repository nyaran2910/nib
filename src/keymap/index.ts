import { createMemo, createSignal } from "solid-js";
import { commandCatalog } from "../containers/catalog";
import { pluginRegistry } from "../plugins/registry";
import type { AppConfig } from "../state/ipc";
import { matchesKeybinding } from "../utils/keybinds";
import type { PendingKeys } from "./dispatcher";
import { buildKeyRules, effectiveKeys } from "./resolve";

/** The keys in force right now: preset, container presets and the user's changes combined. */
export function createKeymap(config: () => AppConfig) {
  const rules = createMemo(() => buildKeyRules(config(), commandCatalog()));
  const [pending, setPending] = createSignal<PendingKeys | null>(null);

  return {
    rules,
    /** Keys typed so far of a sequence such as "Ctrl-x Ctrl-s" */
    pending,
    setPending,
    /** First key sequence of a command, for menus and tooltips; "" when it has none. */
    keyOf: (commandId: string): string => {
      commandCatalog();
      const command = pluginRegistry.getCommand(commandId);
      return command ? (effectiveKeys(config(), command)[0] ?? "") : "";
    },
    /** The single-chord action of a container or of pickers ("list") that a key stands for. */
    actionFor: (scope: string, e: KeyboardEvent): string | null => {
      const rule = rules().find(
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
