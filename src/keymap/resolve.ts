import type { NibCommand, NibKeymapPreset, NibPresetKeys } from "../plugins/types";
import type { AppConfig, KeyOverride, ScopeKeymap } from "../state/ipc";
import { splitSequence } from "../utils/keybinds";
import { PRESET_COMMAND_KEYS, PRESET_COMMAND_WHEN, isKeymapPreset } from "./presets";

/**
 * Keys come in three layers. Global keys work everywhere; a panel ("center", "left", "right",
 * "bottom") and a container ("editor", "explorer", ...) each have keys of their own on top.
 * Where the focus is, the container's keys come first, then its panel's, then the global ones,
 * unless the container or panel stops following the global keys.
 *
 * A command's own keys live in one place: a container's actions, and commands with `scope`, in
 * that container; every other command globally. A panel or container can also give any global
 * command keys that only work there.
 */
export type KeyScope =
  | { kind: "global" }
  | { kind: "panel"; id: string }
  | { kind: "container"; id: string };

export const GLOBAL_SCOPE: KeyScope = { kind: "global" };

export const scopeKey = (scope: KeyScope): string =>
  scope.kind === "global" ? "global" : `${scope.kind}:${scope.id}`;

export const sameScope = (a: KeyScope, b: KeyScope): boolean => scopeKey(a) === scopeKey(b);

/** Where the focus is: the container that has it, and the panel that holds that */
export interface KeyPlace {
  container?: string;
  panel?: string;
}

export interface KeyRule {
  command: NibCommand;
  chords: string[];
  when?: string;
  /** When several rules fit, the highest rank wins */
  rank: number;
}

/** Where a command's own keys live */
export function homeScope(command: NibCommand): KeyScope {
  const kind = command.container ?? command.scope;
  return kind ? { kind: "container", id: kind } : GLOBAL_SCOPE;
}

/** Whether a command can have keys in a scope: its home, or any panel or container for a global one */
export function canBindIn(command: NibCommand, scope: KeyScope): boolean {
  const home = homeScope(command);
  return sameScope(home, scope) || (home.kind === "global" && scope.kind !== "global");
}

export const globalPreset = (config: AppConfig): NibKeymapPreset =>
  isKeymapPreset(config.keymap.preset) ? config.keymap.preset : "hybrid";

export function scopeTable(config: AppConfig, scope: KeyScope): ScopeKeymap | undefined {
  if (scope.kind === "panel") return config.keymap.panels?.[scope.id];
  if (scope.kind === "container") return config.keymap.containers?.[scope.id];
  return undefined;
}

/** A container's own preset, or null when it uses the global one. */
export function ownPreset(config: AppConfig, kind: string): NibKeymapPreset | null {
  const preset = config.keymap.containers?.[kind]?.preset;
  return isKeymapPreset(preset) ? preset : null;
}

export const containerPreset = (config: AppConfig, kind: string): NibKeymapPreset =>
  ownPreset(config, kind) ?? globalPreset(config);

/** The preset in force in a scope: a container's own, otherwise the global one. */
export const presetIn = (config: AppConfig, scope: KeyScope): NibKeymapPreset =>
  scope.kind === "container" ? containerPreset(config, scope.id) : globalPreset(config);

/** Whether global keys work in a panel or container too */
export const followsGlobal = (config: AppConfig, scope: KeyScope): boolean =>
  scope.kind === "global" || scopeTable(config, scope)?.follow_global !== false;

function keysFor(keys: NibPresetKeys | undefined, preset: NibKeymapPreset): string[] {
  if (!keys) return [];
  if (typeof keys === "string") return [keys];
  if (Array.isArray(keys)) return keys;
  return keysFor(keys[preset], preset);
}

/** The keys a preset gives a command. */
export function presetKeys(command: NibCommand, preset: NibKeymapPreset): string[] {
  return [
    ...new Set([
      ...keysFor(command.defaultKeybinding, preset),
      ...keysFor(command.keys, preset),
      ...keysFor(PRESET_COMMAND_KEYS[command.id], preset),
    ]),
  ];
}

const whenOf = (command: NibCommand, preset: NibKeymapPreset): string | undefined =>
  PRESET_COMMAND_WHEN[preset]?.[command.id] ?? command.when;

/** The user's keys for a command in a scope, if they changed them. */
export function keyOverride(
  config: AppConfig,
  command: NibCommand,
  scope: KeyScope,
): KeyOverride | undefined {
  if (scope.kind === "global") return config.keymap.bindings[command.id];
  const own = scopeTable(config, scope)?.bindings?.[command.id];
  if (own) return own;
  // A container's keys used to be kept with the global ones
  return sameScope(homeScope(command), scope) ? config.keymap.bindings[command.id] : undefined;
}

/** A command's keys in a scope before any change: only its home has keys from the preset. */
export const defaultKeysIn = (
  config: AppConfig,
  command: NibCommand,
  scope: KeyScope,
  preset = presetIn(config, scope),
): string[] => (sameScope(homeScope(command), scope) ? presetKeys(command, preset) : []);

export const keysIn = (
  config: AppConfig,
  command: NibCommand,
  scope: KeyScope,
  preset?: NibKeymapPreset,
): string[] =>
  keyOverride(config, command, scope)?.keys ?? defaultKeysIn(config, command, scope, preset);

/** A command's keys where they live, for menus and tooltips. */
export const homeKeys = (config: AppConfig, command: NibCommand): string[] =>
  keysIn(config, command, homeScope(command));

const isPlainScope = (table: ScopeKeymap): boolean =>
  !table.preset && table.follow_global !== false && Object.keys(table.bindings ?? {}).length === 0;

function withScopeTable(
  config: AppConfig,
  scope: Exclude<KeyScope, { kind: "global" }>,
  change: (table: ScopeKeymap) => ScopeKeymap,
): AppConfig {
  const field = scope.kind === "panel" ? "panels" : "containers";
  const tables = { ...config.keymap[field] };
  const next = change({ ...tables[scope.id], bindings: { ...tables[scope.id]?.bindings } });
  if (isPlainScope(next)) delete tables[scope.id];
  else tables[scope.id] = next;
  return { ...config, keymap: { ...config.keymap, [field]: tables } };
}

/** Sets a command's keys in a scope, or resets them with null; keys equal to the preset's are not stored. */
export function withKeyOverride(
  config: AppConfig,
  command: NibCommand,
  scope: KeyScope,
  keys: string[] | null,
): AppConfig {
  const value =
    keys && keys.join("\n") !== defaultKeysIn(config, command, scope).join("\n")
      ? { keys }
      : undefined;
  const bindings = { ...config.keymap.bindings };
  if (scope.kind === "global" || sameScope(homeScope(command), scope)) delete bindings[command.id];
  if (scope.kind === "global") {
    if (value) bindings[command.id] = value;
    return { ...config, keymap: { ...config.keymap, bindings } };
  }
  return withScopeTable({ ...config, keymap: { ...config.keymap, bindings } }, scope, (table) => {
    delete table.bindings![command.id];
    if (value) table.bindings![command.id] = value;
    return table;
  });
}

/** Changes a panel's or container's preset or whether it follows the global keys. */
export function withScopeSettings(
  config: AppConfig,
  scope: Exclude<KeyScope, { kind: "global" }>,
  change: { preset?: NibKeymapPreset | null; follow_global?: boolean },
): AppConfig {
  return withScopeTable(config, scope, (table) => {
    if ("preset" in change) {
      if (change.preset) table.preset = change.preset;
      else delete table.preset;
    }
    if ("follow_global" in change) {
      if (change.follow_global === false) table.follow_global = false;
      else delete table.follow_global;
    }
    return table;
  });
}

/** Drops the user's keys in a scope; the global scope keeps the keys of containers' commands. */
export function withoutScopeKeys(config: AppConfig, scope: KeyScope, commands: NibCommand[]): AppConfig {
  if (scope.kind !== "global") {
    const legacy = commands.filter((c) => sameScope(homeScope(c), scope)).map((c) => c.id);
    const bindings = { ...config.keymap.bindings };
    for (const id of legacy) delete bindings[id];
    return withScopeTable({ ...config, keymap: { ...config.keymap, bindings } }, scope, (table) => ({
      ...table,
      bindings: {},
    }));
  }
  const bindings = Object.fromEntries(
    Object.entries(config.keymap.bindings).filter(([id]) => {
      const command = commands.find((c) => c.id === id);
      return command && homeScope(command).kind !== "global";
    }),
  );
  return { ...config, keymap: { ...config.keymap, bindings } };
}

/** Whether the user changed anything in a scope */
export function scopeChanged(config: AppConfig, scope: KeyScope, commands: NibCommand[]): boolean {
  if (scope.kind === "global") {
    return commands.some(
      (c) => homeScope(c).kind === "global" && Boolean(config.keymap.bindings[c.id]),
    );
  }
  const table = scopeTable(config, scope);
  return (
    Boolean(table && !isPlainScope(table)) ||
    commands.some((c) => sameScope(homeScope(c), scope) && Boolean(config.keymap.bindings[c.id]))
  );
}

/** The commands listed in a scope: its own, and global ones given keys there. */
export function commandsIn(config: AppConfig, scope: KeyScope, commands: NibCommand[]): NibCommand[] {
  const local = scopeTable(config, scope)?.bindings ?? {};
  return commands.filter(
    (c) => sameScope(homeScope(c), scope) || (canBindIn(c, scope) && c.id in local),
  );
}

/** The keys in force at a place, most specific first. */
export function buildKeyRules(config: AppConfig, commands: NibCommand[], at: KeyPlace): KeyRule[] {
  const preset = at.container ? containerPreset(config, at.container) : globalPreset(config);
  const layers: Array<[KeyScope, number]> = [];
  const container: KeyScope | null = at.container ? { kind: "container", id: at.container } : null;
  const panel: KeyScope | null = at.panel ? { kind: "panel", id: at.panel } : null;
  if (container) layers.push([container, 3]);
  if (!container || followsGlobal(config, container)) {
    if (panel) layers.push([panel, 2]);
    if (!panel || followsGlobal(config, panel)) layers.push([GLOBAL_SCOPE, 1]);
  }

  return layers.flatMap(([scope, layer]) =>
    commands
      .filter((command) => canBindIn(command, scope))
      .flatMap((command) => {
        const when = whenOf(command, preset);
        const rank = layer * 2 + (when ? 1 : 0);
        return keysIn(config, command, scope, preset)
          .map(splitSequence)
          .filter((chords) => chords.length > 0)
          .map((chords) => ({ command, chords, when, rank }));
      }),
  );
}
