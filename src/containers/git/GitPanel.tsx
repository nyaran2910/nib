import { ArrowUp, ChevronDown, ChevronRight, GitBranch, RefreshCw, RotateCcw } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { language, t } from "../../i18n";
import { translateError } from "../../i18n/messages";
import { pluginRegistry } from "../../plugins/registry";
import {
  confirmDialog,
  gitBranches,
  gitCommitFiles,
  gitDiscard,
  gitHistory,
  gitStatus,
  type CommitRange,
  type FileChange,
  type GitCommit,
  type RepoStatus,
} from "../../state/ipc";
import type { WindowStore } from "../../state/store";
import { isComposingKey } from "../../utils/listCursor";
import { useContainerActions } from "../actions";
import { DiffView, fileTitle, folderName, type DiffTarget } from "./DiffView";

const PAGE = 30;
/** From here on the comparison stands beside the list instead of replacing it */
const WIDE_PX = 600;
const REFRESH_DELAY_MS = 300;

const LETTERS = { added: "A", modified: "M", deleted: "D" } as const;

type Row =
  | { type: "change"; change: FileChange }
  | { type: "commit"; commit: GitCommit }
  | { type: "file"; commit: GitCommit; change: FileChange }
  | { type: "more" };

const rangeOf = (commit: GitCommit): CommitRange => ({ from: commit.parent, to: commit.id });

const keyOf = (row: Row): string =>
  row.type === "change"
    ? `change:${row.change.path}`
    : row.type === "commit"
      ? row.commit.id
      : row.type === "file"
        ? `${row.commit.id}:${row.change.path}`
        : "more";

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 31536000],
  ["month", 2592000],
  ["week", 604800],
  ["day", 86400],
  ["hour", 3600],
  ["minute", 60],
];

function ago(seconds: number): string {
  const passed = Date.now() / 1000 - seconds;
  const format = new Intl.RelativeTimeFormat(language(), { numeric: "auto", style: "narrow" });
  for (const [unit, size] of UNITS) {
    if (passed >= size) return format.format(-Math.floor(passed / size), unit);
  }
  return t("now");
}

/** Changes, history and branches of a vault that is synced with Git. */
export function GitPanel(props: { store: WindowStore; paneId: string }) {
  let panelRef: HTMLDivElement | undefined;
  let listRef: HTMLDivElement | undefined;
  let messageRef: HTMLTextAreaElement | undefined;
  const { store } = props;

  const [status, setStatus] = createSignal<RepoStatus | null>(null);
  const [commits, setCommits] = createSignal<GitCommit[]>([]);
  const [hasMore, setHasMore] = createSignal(false);
  const [problem, setProblem] = createSignal<string | null>(null);
  /** History of the open note only */
  const [onlyNote, setOnlyNote] = createSignal(false);
  const [opened, setOpened] = createSignal<Record<string, FileChange[] | "loading">>({});
  const [message, setMessage] = createSignal("");
  const [cursor, setCursor] = createSignal<string | null>(null);
  const [target, setTarget] = createSignal<DiffTarget | null>(null);
  const [wide, setWide] = createSignal(false);
  const [version, setVersion] = createSignal(0);

  const busy = () => store.syncStatus() === "syncing";
  const root = () => store.rootDir();
  const visible = () =>
    store.isMobile()
      ? store.isPanelVisible(props.paneId === "drawer-right" ? "right" : "left")
      : store.isPanelVisible(store.panelOfPane(props.paneId));
  const isFocused = () =>
    store.activePaneId() === props.paneId &&
    visible() &&
    store.activeContainerInPane(props.paneId)?.kind === "git";
  const notePath = () => {
    const path = store.activeFilePath();
    return path ? store.toRelativePath(path) : null;
  };
  const historyPath = () => (onlyNote() ? notePath() : null);

  const refreshStatus = async () => {
    try {
      setStatus(await gitStatus(root()));
      setProblem(null);
    } catch (error) {
      setProblem(translateError(error));
    }
    setVersion((v) => v + 1);
  };

  let historyTurn = 0;
  const loadHistory = async (more = false) => {
    const turn = ++historyTurn;
    const known = more ? commits() : [];
    try {
      const page = await gitHistory(root(), historyPath(), known.length);
      if (turn !== historyTurn) return;
      setCommits([...known, ...page]);
      setHasMore(page.length === PAGE);
    } catch (error) {
      if (turn === historyTurn) setProblem(translateError(error));
    }
  };

  let timer: number | undefined;
  const refreshSoon = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => visible() && void refreshStatus(), REFRESH_DELAY_MS);
  };
  onCleanup(() => window.clearTimeout(timer));
  onCleanup(pluginRegistry.on("notes:change", refreshSoon));
  createEffect(
    on([visible, root, busy], ([shown, , syncing]) => {
      if (!shown || syncing) return;
      void refreshStatus();
      void loadHistory();
    }),
  );
  createEffect(on(historyPath, () => visible() && void loadHistory(), { defer: true }));

  onMount(() => {
    const observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= WIDE_PX));
    observer.observe(panelRef!);
    onCleanup(() => observer.disconnect());
  });

  const rows = createMemo<Row[]>(() => [
    ...(status()?.changes ?? []).map((change): Row => ({ type: "change", change })),
    ...commits().flatMap((commit): Row[] => {
      const files = opened()[commit.id];
      return [
        { type: "commit", commit },
        ...(Array.isArray(files)
          ? files.map((change): Row => ({ type: "file", commit, change }))
          : []),
      ];
    }),
    ...(hasMore() ? [{ type: "more" } as Row] : []),
  ]);

  const showDiff = (row: Row) => {
    if (row.type === "change") setTarget({ change: row.change, range: null });
    else if (row.type === "file") setTarget({ change: row.change, range: rangeOf(row.commit) });
  };
  const isTarget = (row: Row) => {
    const shown = target();
    return (
      shown !== null &&
      ((row.type === "change" && !shown.range && shown.change.path === row.change.path) ||
        (row.type === "file" &&
          shown.range?.to === row.commit.id &&
          shown.change.path === row.change.path))
    );
  };

  // A file that has no changes left, or was never picked, has nothing to compare
  createEffect(() => {
    const shown = target();
    const changes = status()?.changes;
    if (shown && !shown.range && changes && !changes.some((c) => c.path === shown.change.path)) {
      setTarget(null);
    }
  });
  createEffect(() => {
    if (!wide() || target()) return;
    const first = rows().find((row) => row.type === "change");
    if (first) showDiff(first);
  });

  const toggleCommit = async (commit: GitCommit) => {
    const { [commit.id]: known, ...others } = opened();
    if (known) return setOpened(others);
    setOpened({ ...others, [commit.id]: "loading" });
    const files = await gitCommitFiles(root(), rangeOf(commit)).catch((error) => {
      store.showToast(translateError(error));
      return null;
    });
    setOpened((now) => {
      if (!now[commit.id]) return now;
      const { [commit.id]: _, ...rest } = now;
      return files ? { ...rest, [commit.id]: files } : rest;
    });
  };

  const choose = (row: Row) => {
    setCursor(keyOf(row));
    if (row.type === "commit") void toggleCommit(row.commit);
    else if (row.type === "more") void loadHistory(true);
    else showDiff(row);
  };

  const cursorIndex = () => rows().findIndex((row) => keyOf(row) === cursor());
  const move = (by: number) => {
    if (target() && !wide()) {
      const body = panelRef?.querySelector(".nib-diff-body");
      body?.scrollBy({ top: by * 60 });
      return;
    }
    const at = cursorIndex();
    const next = rows()[at < 0 ? 0 : Math.min(rows().length - 1, Math.max(0, at + by))];
    if (!next) return;
    setCursor(keyOf(next));
    if (wide()) showDiff(next);
    queueMicrotask(() => listRef?.querySelector(".is-cursor")?.scrollIntoView({ block: "nearest" }));
  };
  const cursorRow = () => rows()[cursorIndex()];
  const focusPanel = () => {
    if (!store.isMobile()) panelRef?.focus();
  };
  const back = () => {
    setTarget(null);
    focusPanel();
  };

  const openNote = async (change: FileChange) => {
    const dir = root();
    if (dir) await store.openFile(`${dir.replace(/\/+$/, "")}/${change.path}`);
  };

  const discard = async (change: FileChange) => {
    const name = fileTitle(change.path);
    const question =
      change.kind === "added"
        ? t("Delete “{name}”? It was never committed.", { name })
        : t("Discard the changes to “{name}”?", { name });
    if (!(await confirmDialog(question, change.kind === "added" ? t("Delete") : t("Discard")))) return;
    try {
      await store.flushOpenNotes();
      await gitDiscard(root(), change.path);
    } catch (error) {
      store.showToast(translateError(error));
    }
    await store.refreshTree();
    await store.reconcileOpenNotes();
    await refreshStatus();
  };

  const restore = async (change: FileChange, text: string) => {
    const name = fileTitle(change.path);
    if (!(await confirmDialog(t("Replace “{name}” with this version?", { name }), t("Restore")))) return;
    await store.restoreNote(change.path, text);
    store.showToast(t("Restored “{name}”", { name }));
    await refreshStatus();
  };

  const revert = (text: string | null) => {
    const shown = target();
    if (!shown) return;
    if (!shown.range) void discard(shown.change);
    else if (text !== null) void restore(shown.change, text);
  };

  const commitAll = async () => {
    if (busy()) return;
    const done = await store.syncNow(false, message());
    if (done) setMessage("");
    focusPanel();
  };

  const pickBranch = () => {
    const current = status()?.branch;
    const open = (names: string[]) =>
      store.setQuickPick({
        placeholder: t("Switch branch…"),
        items: names
          .filter((name) => name !== current)
          .map((name) => ({ id: name, label: name, icon: () => <GitBranch size={14} /> })),
        onPick: (name) => void store.switchBranch(name, false),
        create: {
          label: (name) => t("New branch “{name}”", { name }),
          run: (name) => void store.switchBranch(name.replace(/\s+/g, "-"), true),
        },
      });
    const failed = (error: unknown) => store.showToast(translateError(error));
    void gitBranches(root(), false)
      .then(open)
      // What GitHub knows may have changed; the list is only replaced while it is still open
      .then(() => (store.isMobile() ? null : gitBranches(root(), true)))
      .then((names) => {
        if (names && store.quickPick()) open(names);
      })
      .catch(failed);
  };

  useContainerActions("git", props.paneId, {
    down: () => move(1),
    up: () => move(-1),
    open: () => {
      const row = cursorRow();
      if (row) choose(row);
    },
    back: () => {
      const row = cursorRow();
      if (target() && !wide()) back();
      else if (row?.type === "file") {
        setCursor(row.commit.id);
        void toggleCommit(row.commit);
      } else if (row?.type === "commit" && opened()[row.commit.id]) void toggleCommit(row.commit);
    },
    "open-note": () => {
      const change = target()?.change;
      if (change) void openNote(change);
    },
    message: () => messageRef?.focus(),
    discard: () => {
      const row = cursorRow();
      if (row?.type === "change") void discard(row.change);
    },
    sync: () => void commitAll(),
    branch: pickBranch,
    leave: () => (target() && !wide() ? back() : store.focusMainPanel()),
  });
  createEffect(() => {
    if (isFocused() && !store.isMobile() && !panelRef?.contains(document.activeElement)) {
      queueMicrotask(() => panelRef?.focus());
    }
  });

  const FileRow = (row: { row: Row & { change: FileChange }; discardable?: boolean }) => (
    <div
      class={`nib-git-file ${isFocused() && cursor() === keyOf(row.row) ? "is-cursor" : ""} ${isTarget(row.row) && wide() ? "is-selected" : ""}`}
      onClick={() => choose(row.row)}
    >
      <span class={`nib-git-file-name ${row.row.change.kind === "deleted" ? "is-deleted" : ""}`}>
        {fileTitle(row.row.change.path)}
      </span>
      <span class="nib-git-dim">{folderName(row.row.change.path)}</span>
      <Show when={row.discardable}>
        <button
          class="nib-git-discard"
          aria-label={t("Discard Changes")}
          title={t("Discard Changes")}
          onClick={(e) => {
            e.stopPropagation();
            void discard(row.row.change);
          }}
        >
          <RotateCcw size={13} />
        </button>
      </Show>
      <span class="nib-git-letter">{LETTERS[row.row.change.kind]}</span>
    </div>
  );

  return (
    <div
      ref={panelRef}
      class={`nib-git ${wide() ? "is-wide" : ""}`}
      tabIndex={0}
      onFocusIn={() => {
        if (store.activePaneId() !== props.paneId) store.focusPane(props.paneId, false);
      }}
    >
      <Show when={wide() || !target()}>
        <div class="nib-git-list" ref={listRef}>
          <header class="nib-git-header">
            <button class="nib-git-branch" disabled={busy()} onClick={pickBranch}>
              <GitBranch size={14} />
              <span>{status()?.branch ?? "…"}</span>
              <ChevronDown size={13} />
            </button>
            <button
              class="nib-icon-btn"
              aria-label={t("Sync")}
              title={t("Sync")}
              disabled={busy()}
              onClick={() => void store.syncNow(false)}
            >
              <RefreshCw size={14} class={busy() ? "nib-spin" : ""} />
            </button>
          </header>

          <Show when={problem()}>{(text) => <p class="nib-git-empty">{text()}</p>}</Show>

          <Show when={status()}>
            {(now) => (
              <section>
                <h3>
                  {t("Changes")}
                  <span>{now().changes.length}</span>
                </h3>
                <Show
                  when={now().changes.length > 0}
                  fallback={<p class="nib-git-empty">{t("Everything is committed")}</p>}
                >
                  <div class="nib-git-commit">
                    <textarea
                      ref={messageRef}
                      class="nib-input"
                      rows={1}
                      placeholder={t("Message (optional)")}
                      value={message()}
                      onInput={(e) => {
                        const box = e.currentTarget;
                        setMessage(box.value);
                        box.style.height = "auto";
                        box.style.height = `${box.scrollHeight + 2}px`;
                      }}
                      onKeyDown={(e) => {
                        if (isComposingKey(e)) return;
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                          e.preventDefault();
                          void commitAll();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          e.currentTarget.blur();
                          focusPanel();
                        }
                      }}
                    />
                    <button class="nib-primary-btn" disabled={busy()} onClick={() => void commitAll()}>
                      {t("Commit & Sync")}
                    </button>
                  </div>
                  <For each={now().changes}>
                    {(change) => <FileRow row={{ type: "change", change }} discardable />}
                  </For>
                </Show>
              </section>
            )}
          </Show>

          <section>
            <h3>
              {t("History")}
              <button
                class="nib-git-filter"
                aria-pressed={onlyNote()}
                disabled={!notePath() && !onlyNote()}
                onClick={() => setOnlyNote((v) => !v)}
              >
                {t("This note")}
              </button>
            </h3>
            <For
              each={commits()}
              fallback={
                <Show when={status()}>
                  <p class="nib-git-empty">{t("No commits yet")}</p>
                </Show>
              }
            >
              {(commit) => (
                <>
                  <div
                    class={`nib-git-commit-row ${isFocused() && cursor() === commit.id ? "is-cursor" : ""}`}
                    onClick={() => choose({ type: "commit", commit })}
                  >
                    <span class={`nib-git-dot ${commit.pushed ? "" : "is-local"}`} />
                    <div class="nib-git-commit-text">
                      <span class="nib-git-subject">{commit.message.split("\n")[0]}</span>
                      <span class="nib-git-meta">
                        <span class="nib-git-dim">
                          {ago(commit.time)} · {commit.author}
                          <Show when={!commit.pushed}>
                            <ArrowUp size={11} aria-label={t("Not on GitHub yet")} />
                          </Show>
                        </span>
                        <code>{commit.id.slice(0, 7)}</code>
                      </span>
                    </div>
                    <ChevronRight
                      size={13}
                      class={`nib-git-chevron ${opened()[commit.id] ? "is-open" : ""}`}
                    />
                  </div>
                  <Show when={opened()[commit.id]}>
                    {(files) => (
                      <div class="nib-git-commit-files">
                        <Show when={commit.message.includes("\n")}>
                          <p>{commit.message.slice(commit.message.indexOf("\n")).trim()}</p>
                        </Show>
                        <For each={files() === "loading" ? [] : (files() as FileChange[])}>
                          {(change) => <FileRow row={{ type: "file", commit, change }} />}
                        </For>
                      </div>
                    )}
                  </Show>
                </>
              )}
            </For>
            <Show when={hasMore()}>
              <button
                class={`nib-git-more ${isFocused() && cursor() === "more" ? "is-cursor" : ""}`}
                onClick={() => void loadHistory(true)}
              >
                {t("Show more")}
              </button>
            </Show>
          </section>
        </div>
      </Show>

      <Show when={target()} fallback={<Show when={wide()}><div class="nib-diff" /></Show>}>
        {(shown) => (
          <DiffView
            target={shown()}
            root={root()}
            version={version()}
            onBack={wide() ? undefined : back}
            onOpen={() => void openNote(shown().change)}
            onRevert={revert}
          />
        )}
      </Show>
    </div>
  );
}
