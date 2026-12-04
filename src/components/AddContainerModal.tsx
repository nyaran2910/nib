import { FileText, Files, Puzzle, SlidersHorizontal } from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import type { ContainerKind, PanelId, WindowStore } from "../state/store";
import { createPresence } from "../utils/presence";

interface ContainerOption {
  kind: ContainerKind;
  title: string;
  description: string;
  keywords: string;
}

const BUILTIN_OPTIONS: ContainerOption[] = [
  {
    kind: "editor",
    title: "Editor",
    description: "Markdown note editor (blank tab)",
    keywords: "editor markdown note write text tab",
  },
  {
    kind: "explorer",
    title: "Explorer",
    description: "Workspace file tree",
    keywords: "explorer files folder tree sidebar",
  },
  {
    kind: "properties",
    title: "Properties",
    description: "YAML frontmatter metadata",
    keywords: "properties frontmatter yaml metadata tags",
  },
];

const PANEL_LABELS: Record<PanelId, string> = {
  left: "Left Panel",
  center: "Main Panel",
  right: "Right Panel",
  bottom: "Bottom Panel",
};

export function AddContainerModal(props: { store: WindowStore }) {
  let inputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => Boolean(props.store.addContainerPaneId()));
  const [query, setQuery] = createSignal("");
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [pluginVer, setPluginVer] = createSignal(0);

  const unsub = pluginRegistry.onChange(() => setPluginVer((v) => v + 1));
  onCleanup(unsub);

  const targetPaneId = () => props.store.addContainerPaneId();
  const targetPanelLabel = createMemo(() => {
    const pid = targetPaneId();
    if (!pid) return "Pane";
    return PANEL_LABELS[props.store.panelOfPane(pid)] ?? "Pane";
  });

  const allOptions = createMemo<ContainerOption[]>(() => {
    pluginVer();
    const custom: ContainerOption[] = pluginRegistry.getContainers().map((c) => ({
      kind: c.kind as ContainerKind,
      title: c.title,
      description: `Plugin container (${c.kind})`,
      keywords: (c.keywords ?? [c.title, c.kind]).join(" "),
    }));
    return [...BUILTIN_OPTIONS, ...custom];
  });

  const filtered = createMemo(() => {
    const q = query().trim().toLowerCase();
    const list = allOptions();
    if (!q) return list;
    return list.filter((c) => `${c.title} ${c.description} ${c.keywords}`.toLowerCase().includes(q));
  });

  createEffect(() => {
    if (targetPaneId()) {
      setQuery("");
      setActiveIndex(0);
      queueMicrotask(() => inputRef?.focus());
    }
  });

  createEffect(() => {
    filtered();
    setActiveIndex(0);
  });

  const close = () => {
    props.store.setAddContainerPaneId(null);
  };

  const addKind = (kind?: ContainerKind) => {
    const pid = targetPaneId();
    const chosen = kind ?? filtered()[activeIndex()]?.kind;
    if (!pid || !chosen) return;
    props.store.setAddContainerPaneId(null);
    props.store.openContainerKindInPane(pid, chosen);
  };

  const renderIcon = (kind: ContainerKind) => {
    if (kind === "editor") return <FileText size={14} />;
    if (kind === "explorer") return <Files size={14} />;
    if (kind === "properties") return <SlidersHorizontal size={14} />;
    return <Puzzle size={14} />;
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const list = filtered();
    if (e.key === "Escape" || (e.ctrlKey && e.key === "g")) {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
      e.preventDefault();
      if (list.length > 0) setActiveIndex((i) => (i + 1) % list.length);
    } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      if (list.length > 0) setActiveIndex((i) => (i - 1 + list.length) % list.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      addKind();
    }
  };

  return (
    <Show when={presence.mounted()}>
      <div
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div
          class="nib-palette"
          role="dialog"
          aria-label="Add Container to Pane"
          onKeyDown={handleKeyDown}
        >
          <div class="nib-palette-input-row">
            <span class="nib-palette-prompt">+</span>
            <input
              ref={inputRef}
              class="nib-palette-input"
              type="text"
              placeholder={`Add container to ${targetPanelLabel()}…`}
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              enterkeyhint="go"
              value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)}
            />
            <button
              type="button"
              class="nib-mobile-cancel-btn nib-mobile-only"
              onClick={close}
            >
              Cancel
            </button>
          </div>

          <div class="nib-palette-list">
            <Show
              when={filtered().length > 0}
              fallback={<div class="nib-palette-empty">No matching containers.</div>}
            >
              <For each={filtered()}>
                {(item, idx) => (
                  <div
                    class={`nib-palette-item ${idx() === activeIndex() ? "is-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(idx())}
                    onClick={() => addKind(item.kind)}
                  >
                    <div class="nib-palette-item-top">
                      <span class="nib-palette-title nib-add-container-title">
                        <span class="nib-add-container-ico">{renderIcon(item.kind)}</span>
                        <span>{item.title}</span>
                      </span>
                      <span class="nib-palette-sub">{item.description}</span>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </div>

          <div class="nib-palette-footer">
            <span>Target: {targetPanelLabel()}</span>
            <span>Enter: add · Esc: close</span>
          </div>
        </div>
      </div>
    </Show>
  );
}
