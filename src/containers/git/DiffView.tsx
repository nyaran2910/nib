import { ArrowLeft, FileText, RotateCcw } from "lucide-solid";
import { For, Match, Show, Switch, createMemo, createResource } from "solid-js";
import { t } from "../../i18n";
import { translateError } from "../../i18n/messages";
import { gitCompare, type CommitRange, type FileChange } from "../../state/ipc";
import { diffTexts } from "./diff";

export interface DiffTarget {
  change: FileChange;
  /** `null`: the edits since the last commit */
  range: CommitRange | null;
}

interface DiffViewProps {
  target: DiffTarget;
  root: string | null;
  /** Changes when the notes did, so edits are compared anew */
  version: number;
  onBack?: () => void;
  onOpen: () => void;
  onRevert: (before: string | null) => void;
}

const PROSE = /(^|\/)[^./]+$|\.(md|markdown|mdx|txt)$/i;

export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const fileTitle = (path: string): string => fileName(path).replace(/\.(md|markdown)$/i, "");
export const folderName = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** What changed in one file. */
export function DiffView(props: DiffViewProps) {
  const source = () => ({
    path: props.target.change.path,
    range: props.target.range,
    version: props.target.range ? 0 : props.version,
  });
  const key = createMemo(source, undefined, {
    equals: (a, b) => a.path === b.path && a.range?.to === b.range?.to && a.version === b.version,
  });
  const [versions] = createResource(key, ({ path, range }) => gitCompare(props.root, path, range));

  const binary = () => {
    const now = versions.latest;
    return Boolean((now?.before && now.before.text === null) || (now?.after && now.after.text === null));
  };
  const diff = createMemo(() => {
    if (versions.error) return undefined;
    const now = versions.latest;
    return now && !binary() ? diffTexts(now.before?.text ?? "", now.after?.text ?? "") : undefined;
  });

  return (
    <div class="nib-diff">
      <header class="nib-diff-header">
        <Show when={props.onBack}>
          <button class="nib-icon-btn" aria-label={t("Back")} onClick={() => props.onBack?.()}>
            <ArrowLeft size={15} />
          </button>
        </Show>
        <div class="nib-diff-title">
          <span>{fileTitle(props.target.change.path)}</span>
          <Show when={folderName(props.target.change.path)}>
            {(folder) => <span class="nib-git-dim">{folder()}</span>}
          </Show>
        </div>
        <Show when={diff()}>
          {(now) => (
            <span class="nib-diff-counts">
              <span class="is-add">+{now().added}</span>
              <span class="is-del">−{now().removed}</span>
            </span>
          )}
        </Show>
        <button
          class="nib-icon-btn"
          aria-label={props.target.range ? t("Restore This Version") : t("Discard Changes")}
          title={props.target.range ? t("Restore This Version") : t("Discard Changes")}
          disabled={
            !versions.latest || (props.target.range !== null && !versions.latest.after?.text)
          }
          onClick={() => props.onRevert(versions.latest?.after?.text ?? null)}
        >
          <RotateCcw size={14} />
        </button>
        <button
          class="nib-icon-btn"
          aria-label={t("Open Note")}
          title={t("Open Note")}
          onClick={() => props.onOpen()}
        >
          <FileText size={14} />
        </button>
      </header>
      <div class={`nib-diff-body ${PROSE.test(props.target.change.path) ? "" : "is-code"}`}>
        <Switch>
          <Match when={versions.error}>
            <p class="nib-git-empty">{translateError(versions.error)}</p>
          </Match>
          <Match when={binary()}>
            <p class="nib-git-empty">{t("Not a text file")}</p>
          </Match>
          <Match when={diff()?.rows.length === 0}>
            <p class="nib-git-empty">{t("No differences in the text")}</p>
          </Match>
          <Match when={diff()}>
            {(now) => (
              <For each={now().rows}>
                {(row) =>
                  row.kind === "gap" ? (
                    <div class="nib-diff-gap">{t("{count} lines", { count: row.count })}</div>
                  ) : (
                    <div class={`nib-diff-line is-${row.kind}`}>
                      <span class="nib-diff-number">{row.line}</span>
                      <span class="nib-diff-text">
                        <For each={row.parts}>
                          {(part) => (part.changed ? <mark>{part.text}</mark> : part.text)}
                        </For>
                      </span>
                    </div>
                  )
                }
              </For>
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}
