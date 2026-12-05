import { ChevronRight } from "lucide-solid";
import { For, Match, Show, Switch } from "solid-js";
import { isComposingKey } from "../../utils/listCursor";

/** A screen as a plugin describes it. On phones the same description can become native controls. */
export interface ViewNode {
  kind?: string;
  text?: unknown;
  title?: unknown;
  detail?: unknown;
  indent?: unknown;
  value?: unknown;
  placeholder?: unknown;
  children?: unknown;
  columns?: unknown;
  rows?: unknown;
  onTap?: unknown;
  onChange?: unknown;
}

type Call = (id: number, ...args: unknown[]) => void;

const text = (value: unknown): string =>
  value === null || value === undefined
    ? ""
    : Array.isArray(value)
      ? value.map(text).join(", ")
      : String(value);
const list = (value: unknown): ViewNode[] => (Array.isArray(value) ? (value as ViewNode[]) : []);
const functionId = (value: unknown): number | null => {
  const id = (value as { $fn?: unknown } | null | undefined)?.$fn;
  return typeof id === "number" ? id : null;
};

/** Draws a description. Everything in it is text, so a plugin cannot bring markup into Nib. */
export function ViewTree(props: { node: ViewNode; call: Call }) {
  const run = (handler: unknown, ...args: unknown[]) => {
    const id = functionId(handler);
    if (id !== null) props.call(id, ...args);
  };
  const children = () => (
    <For each={list(props.node.children)}>
      {(child) => <ViewTree node={child} call={props.call} />}
    </For>
  );

  return (
    <Switch fallback={<p class="nib-view-text">{text(props.node.text ?? props.node)}</p>}>
      <Match when={props.node.kind === "list"}>
        <div class="nib-view-list">{children()}</div>
      </Match>
      <Match when={props.node.kind === "group"}>
        <section class="nib-view-group">
          <h3>{text(props.node.title)}</h3>
          {children()}
        </section>
      </Match>
      <Match when={props.node.kind === "heading"}>
        <h3 class="nib-view-heading">{text(props.node.text)}</h3>
      </Match>
      <Match when={props.node.kind === "row"}>
        <button
          class="nib-view-row"
          disabled={functionId(props.node.onTap) === null}
          style={{ "padding-left": `${10 + Math.min(8, Number(props.node.indent) || 0) * 14}px` }}
          onClick={() => run(props.node.onTap)}
        >
          <span>{text(props.node.text)}</span>
          <Show when={props.node.detail !== undefined}>
            <span class="nib-view-detail">{text(props.node.detail)}</span>
          </Show>
          <Show when={functionId(props.node.onTap) !== null}>
            <ChevronRight size={13} />
          </Show>
        </button>
      </Match>
      <Match when={props.node.kind === "button"}>
        <button class="nib-secondary-btn nib-view-button" onClick={() => run(props.node.onTap)}>
          {text(props.node.text)}
        </button>
      </Match>
      <Match when={props.node.kind === "toggle"}>
        <label class="nib-view-toggle">
          <input
            type="checkbox"
            checked={props.node.value === true}
            onChange={(e) => run(props.node.onChange, e.currentTarget.checked)}
          />
          <span>{text(props.node.text)}</span>
        </label>
      </Match>
      <Match when={props.node.kind === "input"}>
        <input
          class="nib-input nib-view-input"
          type="text"
          placeholder={text(props.node.placeholder)}
          value={text(props.node.value)}
          onChange={(e) => run(props.node.onChange, e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && !isComposingKey(e) && e.currentTarget.blur()}
        />
      </Match>
      <Match when={props.node.kind === "table"}>
        <div class="nib-view-table">
          <table>
            <thead>
              <tr>
                <For each={list(props.node.columns)}>{(column) => <th>{text(column)}</th>}</For>
              </tr>
            </thead>
            <tbody>
              <For each={list(props.node.rows)}>
                {(row) => (
                  <tr
                    class={functionId(row.onTap) !== null ? "is-link" : ""}
                    onClick={() => run(row.onTap)}
                  >
                    <For each={list((row as { cells?: unknown }).cells ?? row)}>
                      {(cell) => <td>{text(cell)}</td>}
                    </For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      </Match>
    </Switch>
  );
}
