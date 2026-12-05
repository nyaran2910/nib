import { Search } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { commandCatalog, containerCatalog } from "../containers/catalog";
import { t } from "../i18n";
import type { NibCommand, NibKeymapPreset } from "../plugins/types";
import type { AppConfig } from "../state/ipc";
import { KeybindList, matchesCommandQuery } from "./KeybindList";
import { PresetPicker, withPreset } from "./PresetPicker";
import { KEYMAP_PRESETS, isKeymapPreset, presetLabel } from "./presets";
import {
  GLOBAL_SCOPE,
  canBindIn,
  commandsIn,
  followsGlobal,
  globalPreset,
  homeScope,
  ownPreset,
  sameScope,
  scopeChanged,
  scopeKey,
  withScopeSettings,
  withoutScopeKeys,
  type KeyScope,
} from "./resolve";

export const PANEL_SCOPES: Array<{ id: string; label: string; title: string }> = [
  { id: "center", label: "Main", title: "Main Panel" },
  { id: "left", label: "Left", title: "Left Panel" },
  { id: "right", label: "Right", title: "Right Panel" },
  { id: "bottom", label: "Bottom", title: "Bottom Panel" },
];

/** Search and the other pickers have keys like a container's */
const PICKERS = { kind: "list", title: "Search & Pickers" };

interface ScopeEntry {
  scope: KeyScope;
  /** Short name in the scope map */
  label: string;
  /** Full name, e.g. "Left Panel" */
  title: string;
}

/** Every scope, from the global one to each container. */
export function keyScopes(): ScopeEntry[] {
  return [
    { scope: GLOBAL_SCOPE, label: "Global", title: "Global" },
    ...PANEL_SCOPES.map((p) => ({ scope: { kind: "panel" as const, id: p.id }, label: p.label, title: p.title })),
    ...[...containerCatalog(), PICKERS].map((c) => ({
      scope: { kind: "container" as const, id: c.kind },
      label: c.title,
      title: c.title,
    })),
  ];
}

/** Each scope's commands that match a search, leaving out scopes without any. */
export function matchingKeys(config: AppConfig, query: string, commands: NibCommand[]) {
  return keyScopes()
    .map((entry) => ({
      ...entry,
      commands: commandsIn(config, entry.scope, commands).filter((c) =>
        matchesCommandQuery(config, c, query, entry.scope),
      ),
    }))
    .filter((entry) => entry.commands.length > 0);
}

/** Lists of keys grouped by scope, e.g. for search results. */
export function ScopedKeybinds(props: {
  config: AppConfig;
  query: string;
  onChange: (next: AppConfig) => void;
  onMessage: (text: string) => void;
}) {
  const groups = createMemo(() => matchingKeys(props.config, props.query, commandCatalog()));
  return (
    <Show
      when={groups().length > 0}
      fallback={<div class="nib-keyscope-empty">{t("Nothing found")}</div>}
    >
      <For each={groups()}>
        {(group) => (
          <div class="nib-keyscope-group">
            <div class="nib-keyscope-group-title">{t(group.title)}</div>
            <KeybindList
              showCategory
              config={props.config}
              scope={group.scope}
              commands={group.commands}
              allCommands={commandCatalog()}
              onChange={props.onChange}
              onMessage={props.onMessage}
            />
          </div>
        )}
      </For>
    </Show>
  );
}

/**
 * Settings → Keybinds: the global preset, then one scope at a time (global, a panel or a
 * container) with its own preset, whether global keys work there, and its keys.
 */
export function KeymapSettings(props: {
  config: AppConfig;
  onChange: (next: AppConfig) => void;
  onMessage: (text: string) => void;
  /** The settings search */
  query: string;
  /** Scope to show, e.g. a container's from its own settings */
  target?: KeyScope | null;
}) {
  const [scope, setScope] = createSignal<KeyScope>(GLOBAL_SCOPE);
  const [filter, setFilter] = createSignal("");
  const [added, setAdded] = createSignal<string[]>([]);
  const [recordFor, setRecordFor] = createSignal<string | null>(null);

  createEffect(() => {
    if (props.target) setScope(props.target);
  });
  createEffect(() => {
    scopeKey(scope());
    setAdded([]);
    setRecordFor(null);
  });

  const query = () => props.query || filter().trim().toLowerCase();
  const entries = createMemo(keyScopes);
  const entry = () => entries().find((e) => sameScope(e.scope, scope())) ?? entries()[0];
  const commands = createMemo(() => commandCatalog());

  const listed = createMemo(() => {
    const own = commandsIn(props.config, scope(), commands());
    const extra = added()
      .map((id) => commands().find((c) => c.id === id))
      .filter((c): c is NibCommand => Boolean(c) && !own.includes(c!));
    return [...own, ...extra];
  });
  /** Global commands that this panel or container can give keys of its own */
  const addable = createMemo(() =>
    scope().kind === "global"
      ? []
      : commands().filter(
          (c) => homeScope(c).kind === "global" && canBindIn(c, scope()) && !listed().includes(c),
        ),
  );

  const local = () => scope() as Exclude<KeyScope, { kind: "global" }>;
  const containerId = () => (scope().kind === "container" ? (scope() as { id: string }).id : null);

  const setOwnPreset = (value: string) => {
    const preset: NibKeymapPreset | null = isKeymapPreset(value) ? value : null;
    let next = withScopeSettings(props.config, local(), { preset });
    if (containerId() === "editor") next = withPreset(next, preset ?? globalPreset(next), "editor");
    props.onChange(next);
  };

  const ScopeChip = (chip: { entry: ScopeEntry }) => (
    <button
      type="button"
      role="tab"
      data-setting-row
      aria-selected={sameScope(chip.entry.scope, scope())}
      class="nib-keyscope"
      classList={{
        "is-selected": sameScope(chip.entry.scope, scope()),
        "is-changed": scopeChanged(props.config, chip.entry.scope, commands()),
      }}
      title={t(chip.entry.title)}
      onClick={() => setScope(chip.entry.scope)}
    >
      {t(chip.entry.label)}
    </button>
  );

  return (
    <section class="nib-settings-section nib-keymap-settings">
      <Show when={!props.query}>
        <PresetPicker config={props.config} onChange={props.onChange} />

        <div class="nib-keyscope-map" role="tablist" aria-label={t("Where keys apply")}>
          <div class="nib-keyscope-row">
            <span class="nib-keyscope-row-label" />
            <ScopeChip entry={entries()[0]} />
          </div>
          <div class="nib-keyscope-row">
            <span class="nib-keyscope-row-label">{t("Panels")}</span>
            <div class="nib-keyscope-chips">
              <For each={entries().filter((e) => e.scope.kind === "panel")}>
                {(e) => <ScopeChip entry={e} />}
              </For>
            </div>
          </div>
          <div class="nib-keyscope-row">
            <span class="nib-keyscope-row-label">{t("Containers")}</span>
            <div class="nib-keyscope-chips">
              <For each={entries().filter((e) => e.scope.kind === "container")}>
                {(e) => <ScopeChip entry={e} />}
              </For>
            </div>
          </div>
        </div>

        <Show when={scope().kind !== "global"}>
          <div class="nib-keyscope-settings">
            <div class="nib-container-settings-title">{t(entry().title)}</div>
            <Show when={containerId()}>
              {(kind) => (
                <div data-setting-row class="nib-setting-row">
                  <span>{t("Preset")}</span>
                  <select
                    class="nib-input"
                    value={ownPreset(props.config, kind()) ?? ""}
                    onChange={(e) => setOwnPreset(e.currentTarget.value)}
                  >
                    <option value="" selected={!ownPreset(props.config, kind())}>
                      {t("Global ({preset})", { preset: t(presetLabel(globalPreset(props.config))) })}
                    </option>
                    <For each={KEYMAP_PRESETS}>
                      {(preset) => (
                        <option value={preset.id} selected={ownPreset(props.config, kind()) === preset.id}>
                          {t(preset.label)}
                        </option>
                      )}
                    </For>
                  </select>
                </div>
              )}
            </Show>
            <Show when={containerId() === "editor"}>
              <label data-setting-row class="nib-setting-row">
                <span>{t("Vim mode")}</span>
                <input
                  type="checkbox"
                  checked={props.config.editor.vim_mode}
                  onChange={(e) =>
                    props.onChange({
                      ...props.config,
                      editor: { ...props.config.editor, vim_mode: e.currentTarget.checked },
                    })
                  }
                />
              </label>
            </Show>
            <label data-setting-row class="nib-setting-row">
              <span>{t("Use global keys here")}</span>
              <input
                type="checkbox"
                checked={followsGlobal(props.config, scope())}
                onChange={(e) =>
                  props.onChange(
                    withScopeSettings(props.config, local(), { follow_global: e.currentTarget.checked }),
                  )
                }
              />
            </label>
          </div>
        </Show>
      </Show>

      <div class="nib-keybinds-toolbar">
        <div class="nib-keybinds-filter-wrap">
          <Search size={13} class="nib-settings-search-ico" />
          <input
            class="nib-keybinds-filter-input"
            type="text"
            placeholder={t("Filter by command or key…")}
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
          />
        </div>
        <Show when={!query()}>
          <button
            type="button"
            class="nib-secondary-btn"
            disabled={!scopeChanged(props.config, scope(), commands())}
            onClick={() => {
              let next = withoutScopeKeys(props.config, scope(), commands());
              if (scope().kind !== "global") {
                next = withScopeSettings(next, local(), { preset: null, follow_global: true });
              }
              props.onChange(next);
            }}
          >
            {t("Reset")}
          </button>
        </Show>
      </div>

      <Show
        when={!query()}
        fallback={
          <ScopedKeybinds
            config={props.config}
            query={query()}
            onChange={props.onChange}
            onMessage={props.onMessage}
          />
        }
      >
        <Show when={listed().length === 0}>
          <div class="nib-keyscope-empty">
            {followsGlobal(props.config, scope())
              ? t("No keys of its own. Global keys work here.")
              : t("No keys work here.")}
          </div>
        </Show>
        <KeybindList
          showCategory
          config={props.config}
          scope={scope()}
          commands={listed()}
          allCommands={commands()}
          onChange={props.onChange}
          onMessage={props.onMessage}
          recordFor={recordFor()}
        />
        <Show when={addable().length > 0}>
          <div data-setting-row class="nib-setting-row">
            <span>{t("Give a global command keys here")}</span>
            <select
              class="nib-input"
              value=""
              onChange={(e) => {
                const id = e.currentTarget.value;
                e.currentTarget.value = "";
                if (!id) return;
                setAdded((prev) => [...prev, id]);
                setRecordFor(null);
                queueMicrotask(() => setRecordFor(id));
              }}
            >
              <option value="">{t("Choose a command…")}</option>
              <For each={addable()}>
                {(command) => (
                  <option value={command.id}>
                    {command.category ? `${t(command.category)}: ` : ""}
                    {t(command.title)}
                  </option>
                )}
              </For>
            </select>
          </div>
        </Show>
      </Show>
    </section>
  );
}

/** Whether the keys of any scope match the settings search. */
export const keymapMatches = (config: AppConfig, query: string): boolean =>
  matchingKeys(config, query, commandCatalog()).length > 0;
