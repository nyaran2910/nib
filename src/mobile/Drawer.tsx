import { FolderPlus, Search, Settings, SquarePen } from "lucide-solid";
import { For, Show, createMemo } from "solid-js";
import { ContainerView } from "../containers/ContainerView";
import { containerDefinition } from "../containers/catalog";
import { t } from "../i18n";
import type { WindowStore } from "../state/store";

/** The side panel on phones: every container but the editor, one at a time. */
export function Drawer(props: { store: WindowStore }) {
  const containers = createMemo(() =>
    props.store.containers().filter((c) => c.kind !== "editor"),
  );
  const selected = createMemo(() => {
    const pane = props.store.panesInPanel("left")[0];
    const active = pane && props.store.activeContainerInPane(pane.id);
    return containers().find((c) => c.id === active?.id) ?? containers()[0];
  });
  const vaultName = () => props.store.rootDir()?.split("/").filter(Boolean).pop() ?? "Nib";

  const create = (mode: "note" | "folder") => {
    const explorer = containers().find((c) => c.kind === "explorer");
    if (explorer) void props.store.selectContainer(explorer.id, false);
    props.store.setSidebarCreateMode(mode);
  };

  return (
    <aside class="nib-drawer" aria-label={t("Sidebar")}>
      <header class="nib-drawer-header">
        <h1>{vaultName()}</h1>
        <button
          class="nib-drawer-icon-btn"
          aria-label={t("Settings")}
          onClick={() => props.store.openSettings()}
        >
          <Settings size={21} />
        </button>
      </header>

      <button class="nib-drawer-search" onClick={() => props.store.openSearch("omni")}>
        <Search size={17} />
        <span>{t("Search")}</span>
      </button>

      <Show when={containers().length > 1}>
        <div class="nib-segments nib-drawer-segments" role="tablist">
          <For each={containers()}>
            {(container) => (
              <button
                role="tab"
                aria-selected={container.id === selected()?.id}
                class={container.id === selected()?.id ? "is-selected" : ""}
                onClick={() => void props.store.selectContainer(container.id, false)}
              >
                {t(containerDefinition(container.kind)?.title ?? container.title)}
              </button>
            )}
          </For>
        </div>
      </Show>

      <div class="nib-drawer-body">
        <Show when={selected()}>
          {(tab) => <ContainerView store={props.store} paneId={tab().paneId} tab={tab} />}
        </Show>
      </div>

      <Show when={selected()?.kind === "explorer"}>
        <div class="nib-glass nib-drawer-actions">
          <button aria-label={t("New Folder")} onClick={() => create("folder")}>
            <FolderPlus size={21} />
          </button>
          <button aria-label={t("New Note")} onClick={() => create("note")}>
            <SquarePen size={21} />
          </button>
        </div>
      </Show>
    </aside>
  );
}
