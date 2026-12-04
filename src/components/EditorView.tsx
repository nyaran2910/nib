import {
  Columns2,
  Copy,
  FilePlus,
  FolderOpen,
  Rows2,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Terminal,
} from "lucide-solid";
import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { createNibEditor, type NibEditorController } from "../editor/createEditor";
import { pluginRegistry } from "../plugins/registry";
import type { ContainerTab, WindowStore } from "../state/store";
import { formatShortcutInline } from "../utils/keybinds";
import type { ContextMenuItem } from "./ContextMenu";

function BlankTabView(props: { store: WindowStore; tab: () => ContainerTab }) {
  const sc = (id: string, fallback: string) =>
    formatShortcutInline(props.store.config().keybindings[id] ?? fallback);

  return (
    <div class="nib-blank-tab">
      <div class="nib-blank-tab-inner">
        <button
          class="nib-blank-tab-action"
          onClick={() => void props.store.createNewNote()}
        >
          <span>Create new note</span>
          <span class="nib-blank-tab-kbd">{sc("nib:new-note", "Mod-n")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.openSearch("files")}
        >
          <span>Go to file</span>
          <span class="nib-blank-tab-kbd">{sc("nib:search-files", "Mod-Shift-o")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.openSearch("omni")}
        >
          <span>Search notes</span>
          <span class="nib-blank-tab-kbd">{sc("nib:search-omni", "Mod-k")}</span>
        </button>
        <button
          class="nib-blank-tab-action"
          onClick={() => props.store.startScratchNote(props.tab().id)}
        >
          <span>Start scratch note</span>
        </button>
        <button
          class="nib-blank-tab-action is-subtle nib-desktop-only"
          onClick={() => void props.store.closeTab(props.tab().id)}
        >
          <span>Close</span>
          <span class="nib-blank-tab-kbd">{sc("nib:close-tab", "Mod-w")}</span>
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
  let controller: NibEditorController | undefined;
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

    const id = initialTab.id;
    props.store.registerEditorFocus(id, () => controller?.view.focus());

    const unsubPlugins = pluginRegistry.onChange(() => controller?.syncPlugins());
    onCleanup(() => {
      props.onControllerReady(undefined);
      props.store.unregisterEditorFocus(id);
      unsubPlugins();
      controller?.destroy();
    });
  });

  // Sync tab switch (preserving isolated per-tab Undo history) or external content updates
  let lastTabId = props.tab().id;
  let lastLoadVersion = props.store.fileLoadVersion();
  createEffect(() => {
    const t = props.tab();
    const ver = props.store.fileLoadVersion();
    const tabChanged = t.id !== lastTabId;
    const verChanged = ver !== lastLoadVersion;

    if (tabChanged) {
      props.store.unregisterEditorFocus(lastTabId);
      props.store.registerEditorFocus(t.id, () => controller?.view.focus());
      lastTabId = t.id;
      lastLoadVersion = ver;
      controller?.switchDocument(t.id, t.content ?? "");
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

  const widthClass = () =>
    props.store.config().editor.editor_width === "full"
      ? "nib-width-full"
      : "nib-width-centered";

  return (
    <div class="nib-editor-scroll-shell">
      <div class={`nib-editor-inline-title-wrap ${widthClass()}`}>
        <input
          class="nib-editor-inline-title"
          type="text"
          autocorrect="off"
          spellcheck={false}
          enterkeyhint="done"
          value={titleDraft()}
          readOnly={!props.tab().path}
          aria-label="Note title"
          onInput={(e) => setTitleDraft(e.currentTarget.value)}
          onBlur={commitTitleRename}
          onKeyDown={(e) => {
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
    const t = props.tab();
    const kb = props.store.config().keybindings;
    const sc = (id: string, fallback: string) => formatShortcutInline(kb[id] ?? fallback);

    const view = activeController?.view;
    const sel = view ? view.state.selection.main : null;
    const hasSelection = Boolean(sel && !sel.empty);
    const selectedText = view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : "";

    const items: ContextMenuItem[] = [];
    if (!t.isBlank && view) {
      items.push(
        {
          label: "Cut",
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
              .catch(() => props.store.showToast("Cut failed"));
          },
        },
        {
          label: "Copy",
          shortcut: formatShortcutInline("Mod-c"),
          icon: () => <Copy size={13} />,
          disabled: !hasSelection,
          onSelect: () => {
            if (selectedText) void props.store.copyToClipboard(selectedText, "Copied");
          },
        },
        {
          label: "Paste",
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
              .catch(() => props.store.showToast("Paste failed"));
          },
        },
        { type: "separator" },
      );
    }

    items.push(
      {
        label: "New Note",
        shortcut: sc("nib:new-note", "Mod-n"),
        icon: () => <FilePlus size={13} />,
        onSelect: () => void props.store.createNewNote(),
      },
      {
        label: `Render Mode: ${props.store.config().editor.render_mode}`,
        shortcut: sc("nib:cycle-render-mode", "Mod-Shift-m"),
        icon: () => <Sparkles size={13} />,
        onSelect: () => void props.store.cycleRenderMode(),
      },
      {
        label: props.store.config().editor.vim_mode ? "Disable Vim Mode" : "Enable Vim Mode",
        shortcut: sc("nib:toggle-vim", "Mod-Shift-v"),
        icon: () => <Terminal size={13} />,
        onSelect: () => void props.store.toggleVimMode(),
      },
      { type: "separator" },
      {
        label: "Split Right",
        shortcut: sc("nib:split-pane", "Mod-\\"),
        icon: () => <Columns2 size={13} />,
        onSelect: () => props.store.splitPane(t.paneId, "horizontal"),
      },
      {
        label: "Split Down",
        shortcut: sc("nib:split-pane-vertical", "Mod-Alt-\\"),
        icon: () => <Rows2 size={13} />,
        onSelect: () => props.store.splitPane(t.paneId, "vertical"),
      },
      {
        label: "Focus Properties",
        icon: () => <SlidersHorizontal size={13} />,
        onSelect: () => props.store.focusKind("properties"),
      },
    );

    if (t.path) {
      const p = t.path;
      items.push(
        { type: "separator" },
        {
          label: "Copy Path",
          onSelect: () => void props.store.copyToClipboard(p, "Copied path"),
        },
        {
          label: "Reveal in Finder",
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
