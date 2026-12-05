import { ChevronRight, Plus, X } from "lucide-solid";
import { For, Match, Show, Switch, createEffect, onCleanup, onMount } from "solid-js";
import { t } from "../i18n";
import type { NibContainerSetting, NibSettingValue } from "../plugins/types";
import type { AppConfig } from "../state/ipc";
import { isComposingKey } from "../utils/listCursor";
import { ContainerIcon } from "./ContainerIcon";
import { containerCatalog } from "./catalog";
import { readContainerSetting, withContainerSetting } from "./settings";
import type { ContainerDefinition } from "./types";

type FieldOf<T extends NibContainerSetting["type"]> = Extract<NibContainerSetting, { type: T }>;

function ListField(props: {
  field: FieldOf<"list">;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  let inputRef: HTMLInputElement | undefined;
  const clean = (value: string) => props.field.normalize?.(value) ?? value.trim();
  const toggle = (value: string) =>
    props.onChange(
      props.value.includes(value) ? props.value.filter((v) => v !== value) : [...props.value, value],
    );
  const addTyped = () => {
    const typed = clean(inputRef?.value ?? "");
    if (inputRef) inputRef.value = "";
    if (typed && !props.value.includes(typed)) props.onChange([...props.value, typed]);
  };

  return (
    <div class="nib-setting-block">
      <div class="nib-setting-block-header">
        <span>{t(props.field.label)}</span>
      </div>
      <Show
        when={props.field.suggestions}
        fallback={
          <Show when={props.value.length > 0}>
            <div class="nib-hidden-path-list">
              <For each={props.value}>
                {(value) => (
                  <div class="nib-hidden-path-row">
                    <span class="nib-hidden-path-text">{value}</span>
                    <button
                      type="button"
                      class="nib-row-btn"
                      title={t("Remove")}
                      onClick={() => toggle(value)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
        }
      >
        {(suggestions) => (
          <div class="nib-ext-chips">
            <For each={[...new Set([...suggestions(), ...props.value])]}>
              {(value) => (
                <button
                  type="button"
                  class={`nib-ext-chip ${props.value.includes(value) ? "is-selected" : ""}`}
                  aria-pressed={props.value.includes(value)}
                  onClick={() => toggle(value)}
                >
                  {value}
                </button>
              )}
            </For>
          </div>
        )}
      </Show>
      <div class="nib-ext-add-row">
        <input
          ref={inputRef}
          class="nib-input nib-input-mono"
          type="text"
          autocapitalize="none"
          autocorrect="off"
          spellcheck={false}
          placeholder={t(props.field.placeholder ?? "Add")}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || isComposingKey(e)) return;
            e.preventDefault();
            e.stopPropagation();
            addTyped();
          }}
        />
        <button type="button" class="nib-secondary-btn" title={t("Add")} onClick={addTyped}>
          <Plus size={13} />
        </button>
      </div>
    </div>
  );
}

function CustomField(props: {
  field: FieldOf<"custom">;
  value: NibSettingValue;
  onChange: (value: NibSettingValue) => void;
}) {
  let host: HTMLDivElement | undefined;
  onMount(() => {
    const unmount = props.field.mount(host!, {
      get: () => props.value,
      set: (value) => props.onChange(value),
    });
    if (unmount) onCleanup(unmount);
  });
  return (
    <div class="nib-setting-block">
      <div class="nib-setting-block-header">
        <span>{t(props.field.label)}</span>
      </div>
      <div ref={host} />
    </div>
  );
}

function SettingField(props: {
  field: NibContainerSetting;
  value: NibSettingValue;
  onChange: (value: NibSettingValue) => void;
}) {
  const as = <T extends NibContainerSetting["type"]>(type: T) =>
    props.field.type === type ? (props.field as FieldOf<T>) : undefined;
  const Row = (row: { children: unknown }) => (
    <div data-setting-row class="nib-setting-row">
      <span>{t(props.field.label)}</span>
      {row.children as Element}
    </div>
  );

  return (
    <Switch>
      <Match when={as("toggle")}>
        <Row>
          <input
            type="checkbox"
            checked={props.value === true}
            onChange={(e) => props.onChange(e.currentTarget.checked)}
          />
        </Row>
      </Match>
      <Match when={as("select")}>
        {(field) => (
          <Row>
            <select
              class="nib-input"
              value={String(props.value)}
              onChange={(e) => props.onChange(e.currentTarget.value)}
            >
              <For each={field().options}>
                {(option) => (
                  <option value={option.value} selected={option.value === props.value}>
                    {t(option.label)}
                  </option>
                )}
              </For>
            </select>
          </Row>
        )}
      </Match>
      <Match when={as("number")}>
        {(field) => (
          <Row>
            <input
              class="nib-input nib-input-number"
              type="number"
              min={field().min}
              max={field().max}
              step={field().step}
              value={Number(props.value)}
              onChange={(e) => {
                const value = e.currentTarget.valueAsNumber;
                if (Number.isFinite(value)) props.onChange(value);
              }}
            />
          </Row>
        )}
      </Match>
      <Match when={as("text")}>
        {(field) => (
          <Row>
            <input
              class="nib-input"
              type="text"
              placeholder={t(field().placeholder ?? "")}
              value={String(props.value)}
              onChange={(e) => props.onChange(e.currentTarget.value)}
            />
          </Row>
        )}
      </Match>
      <Match when={as("list")}>
        {(field) => (
          <ListField
            field={field()}
            value={props.value as string[]}
            onChange={(value) => props.onChange(value)}
          />
        )}
      </Match>
      <Match when={as("custom")}>
        {(field) => (
          <CustomField field={field()} value={props.value} onChange={(value) => props.onChange(value)} />
        )}
      </Match>
    </Switch>
  );
}

interface ContainerSettingsProps {
  config: AppConfig;
  onChange: (next: AppConfig) => void;
  onMessage: (text: string) => void;
  query: string;
  mobile: boolean;
  /** Container to open and scroll to */
  target?: string;
  /** Opens Keybinds at a container's keys */
  onShowKeys?: (kind: string) => void;
}

const searchText = (parts: Array<string | undefined>): string =>
  parts.filter(Boolean).flatMap((part) => [part!, t(part!)]).join(" ").toLowerCase();

function ContainerGroup(props: ContainerSettingsProps & { definition: ContainerDefinition }) {
  let groupRef: HTMLDivElement | undefined;
  const kind = () => props.definition.kind;
  const named = () => searchText([props.definition.title, kind()]).includes(props.query);

  const fields = () =>
    (props.definition.settings ?? []).filter(
      (field) =>
        (!field.platform || field.platform === (props.mobile ? "mobile" : "desktop")) &&
        (named() || searchText([field.label, field.keywords]).includes(props.query)),
    );
  const set = (key: string, value: NibSettingValue | undefined) =>
    props.onChange(withContainerSetting(props.config, kind(), key, value));

  createEffect(() => {
    if (props.target === kind()) queueMicrotask(() => groupRef?.scrollIntoView({ block: "start" }));
  });

  return (
    <Show when={fields().length > 0 || (!props.mobile && (named() || !props.query))}>
      <div class="nib-container-settings" ref={groupRef}>
        <div class="nib-container-settings-title">
          <ContainerIcon kind={kind()} icon={props.definition.icon} size={14} />
          <span>{t(props.definition.title)}</span>
        </div>

        <For each={fields()}>
          {(field) => (
            <SettingField
              field={field}
              value={readContainerSetting(props.config, props.definition, field.key)}
              onChange={(value) => set(field.key, value)}
            />
          )}
        </For>

        <Show when={!props.mobile && props.onShowKeys && (named() || !props.query)}>
          <button
            type="button"
            data-setting-row
            class="nib-setting-row nib-disclosure"
            onClick={() => props.onShowKeys?.(kind())}
          >
            <span>{t("Keybindings")}</span>
            <ChevronRight size={14} />
          </button>
        </Show>
      </div>
    </Show>
  );
}

/** Every container's settings, drawn from what the containers declare. Their keys are in Keybinds. */
export function ContainerSettings(props: ContainerSettingsProps) {
  return (
    <section class="nib-settings-section">
      <For each={containerCatalog()}>
        {(definition) => <ContainerGroup {...props} definition={definition} />}
      </For>
    </section>
  );
}

/** Words the settings search can find in this section. */
export const containerSettingsText = (): string =>
  searchText([
    "Containers",
    ...containerCatalog().flatMap((c) => [
      c.title,
      ...(c.settings ?? []).flatMap((s) => [s.label, s.keywords]),
    ]),
  ]);
