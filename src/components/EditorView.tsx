import {
  Columns2,
  Copy,
  FilePlus,
  FileX2,
  FolderOpen,
  Rows2,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from "lucide-solid";
import { Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { t } from "../i18n";
import { createNibEditor, type NibEditorController } from "../editor/createEditor";
import { RENDER_MODE_LABELS } from "../editor/renderModes";
import { pluginRegistry } from "../plugins/registry";
import type { ContainerTab, EditorHandle, WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";
import { isComposingKey } from "../utils/listCursor";
import type { ContextMenuItem } from "./ContextMenu";

function BlankTabView(props: { store: WindowStore; tab: () => ContainerTab }) {
  const sc = (id: string) =>
    formatShortcutInline(props.store.keymap.keyOf(id));

  return (
    <div class="nib-blank-tab">
      <div class="nib-blank-tab-inner">
        <button
          class="nib-blank-tab-action"
          onClick={() => void props.store.createNewNote()}
        >
          <span>{t("Create new note")}</span>
          <span class="nib-blank-tab-kbd">{sc("nib:new-note")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.openSearch("files")}
        >
          <span>{t("Go to file")}</span>
          <span class="nib-blank-tab-kbd">{sc("nib:search-files")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.openSearch("omni")}
        >
          <span>{t("Search notes")}</span>
          <span class="nib-blank-tab-kbd">{sc("nib:search-omni")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.startScratchNote(props.tab().id)}
        >
          <span>{t("Start scratch note")}</span>
        </button>
        <button
          class="nib-blank-tab-action is-subtle nib-desktop-only"
          onClick={() => void props.store.closeTab(props.tab().id)}
        >
          <span>{t("Close")}</span>
          <span class="nib-blank-tab-kbd">{sc("nib:close-tab")}</span>
        </button>
      </div>
    </div>
  );
}

function EditorCanvas(props: {
  store: WindowStore;
  tab: () => ContainerTab;
  onControllerReady: (ctrl: NibEditorController | undefined) => void;
}) {
  let hostRef: HTMLDivElement | undefined;
  let shellRef: HTMLDivElement | undefined;
  let titleRef: HTMLInputElement | undefined;
  let controller: NibEditorController | undefined;
  let handle: EditorHandle | undefined;
  const [titleDraft, setTitleDraft] = createSignal(props.tab().title);

  createEffect(() => {
    setTitleDraft(props.tab().title);
  });

  const commitTitleRename = () => {
    const t = props.tab();
    const next = titleDraft().trim();
    if (!next || next === t.title) {
      setTitleDraft(t.title);
      return;
    }
    if (t.path) {
      void props.store.renameItem(t.path, next);
    } else {
      setTitleDraft(t.title);
    }
  };

  onMount(() => {
    if (!hostRef) return;
    const initialTab = props.tab();

    controller = createNibEditor({
      parent: hostRef,
      initialContent: initialTab.content ?? "",
      config: props.store.config(),
      getStorageConfig: () => props.store.config().storage,
      getActiveFilePath: () => props.tab().path ?? null,
      getRootDir: () => props.store.rootDir(),
      isReadOnly: () => Boolean(props.tab().missing),
      onSave: () => void props.store.saveActiveFile(),
      onQuit: () => void props.store.closeTab(props.tab().id),
      onStatus: (msg) => props.store.showToast(msg),
      onChange: (next) => props.store.onEditorContentChange(next, props.tab().id),
      onCursorChange: (metrics) => {
        if (props.tab().id === props.store.activeEditorId()) {
          props.store.setCursor(metrics);
        }
      },
      onVimModeChange: (mode) => {
        if (props.tab().id === props.store.activeEditorId()) {
          props.store.setVimMode(mode);
        }
      },
    });
    controller.switchDocument(initialTab.id, initialTab.content ?? "");
    props.onControllerReady(controller);

    const { view } = controller;
    handle = {
      view,
      focus: () => view.focus(),
      editTitle: () => {
        titleRef?.focus();
        titleRef?.select();
      },
    };
    props.store.registerEditor(initialTab.id, handle);

    const unsubPlugins = pluginRegistry.onChange(() => controller?.syncPlugins());
    onCleanup(() => {
      props.onControllerReady(undefined);
      props.store.unregisterEditor(lastTabId);
      unsubPlugins();
      controller?.destroy();
    });
  });

  // Sync tab switch (preserving isolated per-tab Undo history) or external content updates
  const scrollPositions = new Map<string, [shell: number, editor: number]>();
  /** Notes share one scroller (the shell on phones, the editor elsewhere), so each keeps its place. */
  const restoreScroll = (id: string) => {
    const [shell, editor] = scrollPositions.get(id) ?? [0, 0];
    const apply = () => {
      if (shellRef) shellRef.scrollTop = shell;
      if (controller) controller.view.scrollDOM.scrollTop = editor;
    };
    apply();
    // Once more when the lines around that place have their real height
    if (shell || editor) requestAnimationFrame(() => lastTabId === id && apply());
  };

  let lastTabId = props.tab().id;
  let lastLoadVersion = props.store.fileLoadVersion();
  createEffect(() => {
    const t = props.tab();
    const ver = props.store.fileLoadVersion();
    const tabChanged = t.id !== lastTabId;
    const verChanged = ver !== lastLoadVersion;

    if (tabChanged) {
      scrollPositions.set(lastTabId, [shellRef?.scrollTop ?? 0, controller?.view.scrollDOM.scrollTop ?? 0]);
      props.store.unregisterEditor(lastTabId);
      if (handle) props.store.registerEditor(t.id, handle);
      lastTabId = t.id;
      lastLoadVersion = ver;
      controller?.switchDocument(t.id, t.content ?? "");
      restoreScroll(t.id);
      return;
    }

    lastLoadVersion = ver;
    controller?.setContent(t.content ?? "", verChanged);
  });

  createEffect(() => {
    const line = props.store.pendingJumpLine();
    if (line !== null && props.tab().id === props.store.activeEditorId()) {
      controller?.scrollToLine(line);
      props.store.setPendingJumpLine(null);
    }
  });

  createEffect(() => {
    const cfg = props.store.config();
    controller?.applyConfig(cfg);
  });

  createEffect(
    on(
      () => props.tab().missing,
      () => controller?.syncReadOnly(),
      { defer: true },
    ),
  );

  const widthClass = () =>
    props.store.config().editor.editor_width === "full"
      ? "nib-width-full"
      : "nib-width-centered";

  return (
    <div class="nib-editor-scroll-shell" ref={shellRef}>
      <div class={`nib-editor-inline-title-wrap ${widthClass()}`}>
        <input
          ref={titleRef}
          class="nib-editor-inline-title"
          type="text"
          autocorrect="off"
          spellcheck={false}
          enterkeyhint="done"
          value={titleDraft()}
          readOnly={!props.tab().path || props.tab().missing}
          aria-label={t("Note title")}
          onInput={(e) => setTitleDraft(e.currentTarget.value)}
          onBlur={commitTitleRename}
          onKeyDown={(e) => {
            if (isComposingKey(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitleRename();
              controller?.view.focus();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setTitleDraft(props.tab().title);
              controller?.view.focus();
            }
          }}
        />
      </div>
      <Show when={props.tab().missing}>
        <div class={`nib-missing-note ${widthClass()}`} role="status">
          <div class="nib-missing-note-bar">
            <FileX2 size={15} />
            <span class="nib-missing-note-label">{t("This note was deleted")}</span>
            <button
              class="nib-missing-note-btn"
              onClick={() => void props.store.restoreMissingNote(props.tab().id)}
            >
              {t("Restore")}
            </button>
            <button
              class="nib-missing-note-btn"
              onClick={() => void props.store.closeTab(props.tab().id, { skipConfirm: true })}
            >
              {t("Close")}
            </button>
          </div>
        </div>
      </Show>
      <div
        class="nib-cm-host"
        ref={hostRef}
        onClick={(e) => {
          // Mobile: a tap below the last line starts writing there
          if (!controller || !props.store.isMobile()) return;
          if ((e.target as HTMLElement).closest(".cm-content")) return;
          const { view } = controller;
          view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
          view.focus();
        }}
      />
    </div>
  );
}

export function EditorView(props: { store: WindowStore; tab: () => ContainerTab }) {
  let activeController: NibEditorController | undefined;

  const openEditorContextMenu = (e: MouseEvent) => {
    // Allow native Cut/Copy/Paste on title input & form fields
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

    e.preventDefault();
    e.stopPropagation();
    const note = props.tab();
    const sc = (id: string) => formatShortcutInline(props.store.keymap.keyOf(id));

    const view = activeController?.view;
    const sel = view ? view.state.selection.main : null;
    const hasSelection = Boolean(sel && !sel.empty);
    const selectedText = view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : "";

    const items: ContextMenuItem[] = [];
    if (!note.isBlank && view) {
      items.push(
        {
          label: t("Cut"),
          shortcut: formatShortcutInline("Mod-x"),
          icon: () => <Scissors size={13} />,
          disabled: !hasSelection,
          onSelect: () => {
            if (!sel || sel.empty) return;
            const text = view.state.sliceDoc(sel.from, sel.to);
            void navigator.clipboard
              .writeText(text)
              .then(() => {
                view.dispatch({
                  changes: { from: sel.from, to: sel.to, insert: "" },
                  selection: { anchor: sel.from },
                });
                view.focus();
              })
              .catch(() => props.store.showToast(t("Cut failed")));
          },
        },
        {
          label: t("Copy"),
          shortcut: formatShortcutInline("Mod-c"),
          icon: () => <Copy size={13} />,
          disabled: !hasSelection,
          onSelect: () => {
            if (selectedText) void props.store.copyToClipboard(selectedText, t("Copied"));
          },
        },
        {
          label: t("Paste"),
          shortcut: formatShortcutInline("Mod-v"),
          onSelect: () => {
            void navigator.clipboard
              .readText()
              .then((txt) => {
                if (!txt) return;
                const curSel = view.state.selection.main;
                view.dispatch({
                  changes: { from: curSel.from, to: curSel.to, insert: txt },
                  selection: { anchor: curSel.from + txt.length },
                });
                view.focus();
              })
              .catch(() => props.store.showToast(t("Paste failed")));
          },
        },
        { type: "separator" },
      );
    }

    items.push(
      {
        label: t("New Note"),
        shortcut: sc("nib:new-note"),
        icon: () => <FilePlus size={13} />,
        onSelect: () => void props.store.createNewNote(),
      },
      {
        label: t("Display: {mode}", {
          mode: t(RENDER_MODE_LABELS[props.store.config().editor.render_mode] ?? "Rich"),
        }),
        shortcut: sc("nib:cycle-render-mode"),
        icon: () => <Sparkles size={13} />,
        onSelect: () => void props.store.cycleRenderMode(),
      },
      {
        label: props.store.config().editor.vim_mode ? t("Disable Vim Mode") : t("Enable Vim Mode"),
        shortcut: sc("nib:toggle-vim"),
        icon: () => <Terminal size={13} />,
        onSelect: () => void props.store.toggleVimMode(),
      },
      { type: "separator" },
      {
        label: t("Split Right"),
        shortcut: sc("nib:split-pane"),
        icon: () => <Columns2 size={13} />,
        onSelect: () => props.store.splitPane(note.paneId, "horizontal"),
      },
      {
        label: t("Split Down"),
        shortcut: sc("nib:split-pane-vertical"),
        icon: () => <Rows2 size={13} />,
        onSelect: () => props.store.splitPane(note.paneId, "vertical"),
      },
      {
        label: t("Focus Properties"),
        icon: () => <SlidersHorizontal size={13} />,
        onSelect: () => props.store.focusKind("properties"),
      },
    );

    if (note.path) {
      const p = note.path;
      items.push(
        { type: "separator" },
        {
          label: t("Copy Path"),
          onSelect: () => void props.store.copyToClipboard(p, t("Copied path")),
        },
        {
          label: t("Reveal in Finder"),
          icon: () => <FolderOpen size={13} />,
          onSelect: () => void props.store.revealItem(p),
        },
      );
    }

    props.store.openContextMenu(e.clientX, e.clientY, items);
  };

  return (
    <div
      class="nib-editor-container"
      onContextMenu={openEditorContextMenu}
      onMouseDown={() => {
        const t = props.tab();
        if (props.store.activeEditorId() !== t.id) {
          void props.store.selectContainer(t.id, false);
        }
      }}
    >
      <Show
        when={!props.tab().isBlank}
        fallback={<BlankTabView store={props.store} tab={props.tab} />}
      >
        <EditorCanvas
          store={props.store}
          tab={props.tab}
          onControllerReady={(ctrl) => {
            activeController = ctrl;
          }}
        />
      </Show>
    </div>
  );
}
