import type { NibCommand, NibKeymapPreset, NibPresetKeys } from "../plugins/types";
import type { AppConfig, KeyOverride } from "../state/ipc";
import { splitSequence } from "../utils/keybinds";
import { PRESET_COMMAND_KEYS, PRESET_COMMAND_WHEN, isKeymapPreset } from "./presets";

/** Reserved keys in a container's settings table */
export const CONTAINER_PRESET_KEY = "keymap";
export const CONTAINER_PRIORITY_KEY = "keys_first";

export interface KeyRule {
  command: NibCommand;
  chords: string[];
  when?: string;
  /** When several rules fit, the highest rank wins */
  rank: number;
}

export const activePreset = (config: AppConfig): NibKeymapPreset =>
  isKeymapPreset(config.keymap.preset) ? config.keymap.preset : "default";

/** A container follows the app's preset unless it was given its own. */
export function containerPreset(config: AppConfig, kind: string): NibKeymapPreset {
  const own = config.containers?.[kind]?.[CONTAINER_PRESET_KEY];
  return isKeymapPreset(own) ? own : activePreset(config);
}

/** Whether the container's keys win over app-wide ones while it has the focus. */
export const containerKeysFirst = (config: AppConfig, kind: string): boolean =>
  config.containers?.[kind]?.[CONTAINER_PRIORITY_KEY] !== false;

function keysFor(keys: NibPresetKeys | undefined, preset: NibKeymapPreset): string[] {
  if (!keys) return [];
  if (typeof keys === "string") return [keys];
  if (Array.isArray(keys)) return keys;
  return keysFor(keys[preset], preset);
}

const presetOf = (config: AppConfig, command: NibCommand): NibKeymapPreset =>
  command.container ? containerPreset(config, command.container) : activePreset(config);

/** The command's keys before any change by the user. */
export function defaultKeys(config: AppConfig, command: NibCommand): string[] {
  const preset = presetOf(config, command);
  return [
    ...new Set([
      ...keysFor(command.defaultKeybinding, preset),
      ...keysFor(command.keys, preset),
      ...keysFor(PRESET_COMMAND_KEYS[command.id], preset),
    ]),
  ];
}

const defaultWhen = (config: AppConfig, command: NibCommand): string | undefined =>
  PRESET_COMMAND_WHEN[presetOf(config, command)]?.[command.id] ?? command.when;

export const keyOverride = (config: AppConfig, id: string): KeyOverride | undefined =>
  config.keymap.bindings[id];

export const effectiveKeys = (config: AppConfig, command: NibCommand): string[] =>
  keyOverride(config, command.id)?.keys ?? defaultKeys(config, command);

export const effectiveWhen = (config: AppConfig, command: NibCommand): string | undefined =>
  keyOverride(config, command.id)?.when ?? defaultWhen(config, command);

/** Stores a change to a command's keys, or drops it once it equals the preset again. */
export function withKeyOverride(
  config: AppConfig,
  command: NibCommand,
  change: Partial<KeyOverride> | null,
): AppConfig {
  const bindings = { ...config.keymap.bindings };
  delete bindings[command.id];
  if (change) {
    const keys = change.keys ?? effectiveKeys(config, command);
    const when = "when" in change ? change.when : keyOverride(config, command.id)?.when;
    const sameKeys = keys.join("\n") === defaultKeys(config, command).join("\n");
    const sameWhen = (when ?? "") === (defaultWhen(config, command) ?? "") || when === undefined;
    if (!sameKeys || !sameWhen) {
      bindings[command.id] = sameWhen ? { keys } : { keys, when };
    }
  }
  return { ...config, keymap: { ...config.keymap, bindings } };
}

export function buildKeyRules(config: AppConfig, commands: NibCommand[]): KeyRule[] {
  return commands.flatMap((command) => {
    const when = effectiveWhen(config, command);
    const rank = command.container
      ? containerKeysFirst(config, command.container)
        ? 3
        : 0
      : when
        ? 2
        : 1;
    return effectiveKeys(config, command)
      .map(splitSequence)
      .filter((chords) => chords.length > 0)
      .map((chords) => ({ command, chords, when, rank }));
  });
}
