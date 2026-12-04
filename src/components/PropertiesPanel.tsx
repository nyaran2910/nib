import {
  Braces,
  Calendar,
  Copy,
  CornerUpRight,
  Hash,
  List,
  Pencil,
  Plus,
  Settings2,
  SquareCheck,
  Tag,
  Text,
  Trash2,
  X,
} from "lucide-solid";
import { For, Index, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Dynamic } from "solid-js/web";
import { containerActionId, useContainerActions } from "../containers/actions";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";
import {
  addProperty,
  readProperties,
  removeProperty,
  renameProperty,
  setProperty,
  type Property,
  type PropertyValue,
} from "../utils/frontmatter";
import { formatShortcutInline } from "../utils/keybinds";
import { isComposingKey } from "../utils/listCursor";
import type { ContextMenuItem } from "./ContextMenu";

type Column = "key" | "value";

function propertyIcon(property: Property) {
  if (/^tags?$/i.test(property.key)) return Tag;
  if (/^alias(es)?$/i.test(property.key)) return CornerUpRight;
  if (property.kind === "list") return List;
  if (property.kind === "toggle") return SquareCheck;
  if (property.kind === "complex") return Braces;
  if (/^\d{4}-\d{2}-\d{2}/.test(String(property.value))) return Calendar;
  if (/^-?\d+(\.\d+)?$/.test(String(property.value))) return Hash;
  return Text;
}

const valueText = (value: PropertyValue): string =>
  Array.isArray(value) ? value.join(", ") : String(value);

export function PropertiesPanel(props: { store: WindowStore; paneId: string }) {
  let panelRef: HTMLDivElement | undefined;
  const [cursorRow, setCursorRow] = createSignal(0);
  const [cursorCol, setCursorCol] = createSignal<Column>("value");
  const [draftKey, setDraftKey] = createSignal<string | null>(null);

  const setting = <T extends string | boolean | string[]>(key: string) =>
    props.store.containerSetting<T>("properties", key);
  const shortcut = (action: string) =>
    formatShortcutInline(props.store.keymap.keyOf(containerActionId("properties", action)));

  const isFocused = () =>
    props.store.activePaneId() === props.paneId &&
    props.store.isPanelVisible(props.store.panelOfPane(props.paneId)) &&
    props.store.activeContainerInPane(props.paneId)?.kind === "properties";

  const editable = () => {
    const note = props.store.activeEditorContainer();
    return Boolean(note && !note.isBlank && !note.missing);
  };

  /** Properties on display, with their position among all of them */
  const rows = createMemo(() => {
    const hidden = new Set(setting<string[]>("hidden_keys").map((key) => key.toLowerCase()));
    return readProperties(props.store.content())
      .map((property, index) => ({ property, index }))
      .filter((row) => !hidden.has(row.property.key.toLowerCase()));
  });

  createEffect(() => {
    if (cursorRow() > rows().length) setCursorRow(rows().length);
  });
  createEffect(() => {
    if (isFocused() && !props.store.isMobile() && !panelRef?.contains(document.activeElement)) {
      queueMicrotask(() => panelRef?.focus());
    }
  });
  createEffect(() => {
    const row = cursorRow();
    if (isFocused()) {
      queueMicrotask(() => rowElement(row)?.scrollIntoView({ block: "nearest" }));
    }
  });

  const rowElement = (row: number) =>
    panelRef?.querySelector<HTMLElement>(`[data-prop-row="${row}"]`) ?? null;

  const commit = (next: string) => {
    if (editable() && next !== props.store.content()) props.store.onEditorContentChange(next);
  };
  const setValue = (row: number, value: PropertyValue) => {
    const target = rows()[row];
    if (target && valueText(target.property.value) !== valueText(value)) {
      commit(setProperty(props.store.content(), target.index, value));
    }
  };
  const remove = (row: number) => {
    const target = rows()[row];
    if (target) commit(removeProperty(props.store.content(), target.index));
    backToPanel();
  };

  const backToPanel = () => {
    if (!props.store.isMobile()) panelRef?.focus();
  };
  const focusField = (row: number, column: Column) => {
    setCursorRow(row);
    setCursorCol(column);
    queueMicrotask(() =>
      rowElement(row)?.querySelector<HTMLInputElement>(`[data-prop-col="${column}"]`)?.focus(),
    );
  };
  const startAdding = () => {
    if (!editable()) return;
    setDraftKey("");
    setCursorRow(rows().length);
    queueMicrotask(() => panelRef?.querySelector<HTMLInputElement>(".nib-prop-new input")?.focus());
  };
  /** Adds the typed name with an empty value and moves on to the value. */
  const finishAdding = (andEdit: boolean) => {
    const key = draftKey()?.trim();
    setDraftKey(null);
    if (!key) return backToPanel();
    const existing = rows().findIndex((r) => r.property.key.toLowerCase() === key.toLowerCase());
    if (existing < 0) commit(addProperty(props.store.content(), key, ""));
    if (andEdit) focusField(existing < 0 ? rows().length - 1 : existing, "value");
  };

  const editCursorField = () => {
    const row = cursorRow();
    const property = rows()[row]?.property;
    if (!property) startAdding();
    else if (cursorCol() === "value" && property.kind === "toggle") setValue(row, !property.value);
    else focusField(row, cursorCol());
  };

  useContainerActions("properties", props.paneId, {
    down: () => setCursorRow((r) => Math.min(rows().length, r + 1)),
    up: () => setCursorRow((r) => Math.max(0, r - 1)),
    left: () => setCursorCol("key"),
    right: () => setCursorCol("value"),
    edit: editCursorField,
    add: startAdding,
    delete: () => remove(cursorRow()),
    leave: () => props.store.focusMainPanel(),
  });

  /** Enter moves on and Escape gives up, in every field of the panel. */
  const fieldKeys = (onEnter: () => void, onEscape: () => void) => (e: KeyboardEvent) => {
    if (isComposingKey(e)) return;
    if (e.key === "Enter") onEnter();
    else if (e.key === "Escape") onEscape();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const openMenu = (e: MouseEvent, row?: number) => {
    e.preventDefault();
    e.stopPropagation();
    const property = row === undefined ? undefined : rows()[row]?.property;
    const items: ContextMenuItem[] = [];
    if (property && row !== undefined) {
      setCursorRow(row);
      items.push(
        {
          label: t("Rename Property"),
          icon: () => <Pencil size={13} />,
          onSelect: () => focusField(row, "key"),
        },
        {
          label: t("Copy Value"),
          icon: () => <Copy size={13} />,
          onSelect: () =>
            void props.store.copyToClipboard(valueText(property.value), t("Copied value")),
        },
        {
          label: t("Delete Property"),
          shortcut: shortcut("delete"),
          danger: true,
          icon: () => <Trash2 size={13} />,
          onSelect: () => remove(row),
        },
        { type: "separator" },
      );
    }
    items.push(
      {
        label: t("Add Property"),
        shortcut: shortcut("add"),
        icon: () => <Plus size={13} />,
        disabled: !editable(),
        onSelect: startAdding,
      },
      {
        label: t("Properties Settings…"),
        icon: () => <Settings2 size={13} />,
        onSelect: () => props.store.openSettings({ container: "properties" }),
      },
    );
    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  const ListField = (field: { row: number; values: string[] }) => {
    const addTyped = (input: HTMLInputElement) => {
      const typed = input.value.trim().replace(/^#/, "");
      input.value = "";
      if (typed && !field.values.includes(typed)) setValue(field.row, [...field.values, typed]);
      return Boolean(typed);
    };
    return (
      <div class="nib-prop-chips">
        <For each={field.values}>
          {(value) => (
            <span class="nib-prop-chip">
              <span>{value}</span>
              <button
                tabIndex={-1}
                aria-label={t("Remove {name}", { name: value })}
                onClick={() => setValue(field.row, field.values.filter((v) => v !== value))}
              >
                <X size={11} />
              </button>
            </span>
          )}
        </For>
        <input
          data-prop-col="value"
          class="nib-prop-field"
          size={1}
          autocapitalize="none"
          autocorrect="off"
          spellcheck={false}
          enterkeyhint="done"
          aria-label={t("Add item")}
          onBlur={(e) => addTyped(e.currentTarget)}
          onKeyDown={(e) => {
            const input = e.currentTarget;
            if (isComposingKey(e)) return;
            if (e.key === "," && input.value.trim()) {
              e.preventDefault();
              addTyped(input);
              return;
            }
            if (e.key === "Backspace" && !input.value && field.values.length > 0) {
              setValue(field.row, field.values.slice(0, -1));
              return;
            }
            fieldKeys(
              () => {
                if (!addTyped(input)) input.blur(), backToPanel();
              },
              () => {
                input.value = "";
                backToPanel();
              },
            )(e);
          }}
        />
      </div>
    );
  };

  return (
    <div
      ref={panelRef}
      class="nib-properties-panel"
      tabIndex={0}
      onContextMenu={(e) => openMenu(e)}
      onFocusIn={() => {
        if (props.store.activePaneId() !== props.paneId) {
          props.store.focusPane(props.paneId, false);
        }
      }}
    >
      <Show
        when={editable()}
        fallback={<div class="nib-prop-empty">{t("Open a note to see its properties")}</div>}
      >
        <div class={`nib-prop-list ${setting<string>("layout") === "stacked" ? "is-stacked" : ""}`}>
          <Index each={rows()}>
            {(row, at) => {
              const property = () => row().property;
              const isCursor = (column: Column) =>
                isFocused() && cursorRow() === at && cursorCol() === column;
              return (
                <div
                  data-prop-row={at}
                  class={`nib-prop-row ${isFocused() && cursorRow() === at ? "is-cursor" : ""}`}
                  onMouseDown={() => setCursorRow(at)}
                  onContextMenu={(e) => openMenu(e, at)}
                >
                  <div class={`nib-prop-name ${isCursor("key") ? "is-field-cursor" : ""}`}>
                    <Show when={setting<boolean>("show_icons")}>
                      <span class="nib-prop-icon">
                        <Dynamic component={propertyIcon(property())} size={13} />
                      </span>
                    </Show>
                    <input
                      data-prop-col="key"
                      class="nib-prop-field"
                      autocapitalize="none"
                      autocorrect="off"
                      spellcheck={false}
                      enterkeyhint="next"
                      aria-label={t("Property name")}
                      value={property().key}
                      onFocus={() => setCursorCol("key")}
                      onChange={(e) => {
                        const name = e.currentTarget.value.trim();
                        if (name) commit(renameProperty(props.store.content(), row().index, name));
                        else e.currentTarget.value = property().key;
                      }}
                      onKeyDown={(e) =>
                        fieldKeys(
                          () => focusField(at, "value"),
                          () => {
                            (e.currentTarget as HTMLInputElement).value = property().key;
                            backToPanel();
                          },
                        )(e)
                      }
                    />
                  </div>
                  <div
                    class={`nib-prop-value ${isCursor("value") ? "is-field-cursor" : ""}`}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) focusField(at, "value");
                    }}
                  >
                    <Show
                      when={property().kind === "list"}
                      fallback={
                        <Show
                          when={property().kind === "toggle"}
                          fallback={
                            <input
                              data-prop-col="value"
                              class="nib-prop-field"
                              autocapitalize="none"
                              autocorrect="off"
                              spellcheck={false}
                              enterkeyhint="done"
                              placeholder={t("Empty")}
                              readOnly={property().kind === "complex"}
                              title={
                                property().kind === "complex"
                                  ? t("Edit nested values in the note")
                                  : undefined
                              }
                              value={valueText(property().value).replace(/\s*\n\s*/g, "  ")}
                              onFocus={() => setCursorCol("value")}
                              onChange={(e) => setValue(at, e.currentTarget.value)}
                              onKeyDown={(e) =>
                                fieldKeys(
                                  () => {
                                    (e.currentTarget as HTMLInputElement).blur();
                                    backToPanel();
                                  },
                                  () => {
                                    (e.currentTarget as HTMLInputElement).value = valueText(
                                      property().value,
                                    );
                                    backToPanel();
                                  },
                                )(e)
                              }
                            />
                          }
                        >
                          <input
                            data-prop-col="value"
                            type="checkbox"
                            checked={property().value === true}
                            aria-label={property().key}
                            onChange={(e) => setValue(at, e.currentTarget.checked)}
                          />
                        </Show>
                      }
                    >
                      <ListField row={at} values={property().value as string[]} />
                    </Show>
                  </div>
                </div>
              );
            }}
          </Index>

          <Show when={draftKey() !== null}>
            <div class="nib-prop-row nib-prop-new">
              <div class="nib-prop-name">
                <Show when={setting<boolean>("show_icons")}>
                  <span class="nib-prop-icon">
                    <Text size={13} />
                  </span>
                </Show>
                <input
                  class="nib-prop-field"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck={false}
                  enterkeyhint="next"
                  placeholder={t("Property name")}
                  value={draftKey() ?? ""}
                  onInput={(e) => setDraftKey(e.currentTarget.value)}
                  onBlur={() => draftKey() !== null && finishAdding(false)}
                  onKeyDown={fieldKeys(
                    () => finishAdding(true),
                    () => {
                      setDraftKey(null);
                      backToPanel();
                    },
                  )}
                />
              </div>
            </div>
          </Show>
        </div>

        <button
          data-prop-row={rows().length}
          class={`nib-prop-add ${isFocused() && cursorRow() === rows().length ? "is-cursor" : ""}`}
          onClick={startAdding}
        >
          <Plus size={13} />
          <span>{t("Add property")}</span>
        </button>
      </Show>
    </div>
  );
}
