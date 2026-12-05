import { ArrowLeftRight, FolderPlus, MoreHorizontal, Plus, Settings, Settings2, SquarePen, Trash2 } from "lucide-solid";
import { Show, createEffect, createMemo, on } from "solid-js";
import type { ContextMenuItem } from "../components/ContextMenu";
import { ContainerView } from "../containers/ContainerView";
import { containerDefinition } from "../containers/catalog";
import { t } from "../i18n";
import type { ContainerTab, WindowStore } from "../state/store";
import { areAnimationsEnabled } from "../utils/longPress";
import { Segments } from "./Segments";
import { drawerKinds, otherSide, placeInDrawer, type DrawerSide } from "./layout";

/** A side panel on phones: its containers, one at a time, and what can be done with them. */
export function Drawer(props: { store: WindowStore; side: DrawerSide }) {
  const kinds = () => drawerKinds(props.store.config(), props.side);
  const selected = () => {
    const chosen = props.store.drawerKind()[props.side];
    return chosen && kinds().includes(chosen) ? chosen : kinds()[0];
  };
  const titleOf = (kind: string) => t(containerDefinition(kind)?.title ?? kind);
  const heading = () =>
    props.side === "left"
      ? (props.store.rootDir()?.split("/").filter(Boolean).pop() ?? "Nib")
      : selected()
        ? titleOf(selected())
        : t("Right Panel");

  // Containers are written for a pane; on phones each side panel is one
  const tab = createMemo<ContainerTab | undefined>(() => {
    const kind = selected();
    if (!kind) return undefined;
    const paneId = `drawer-${props.side}`;
    return { id: `${paneId}-${kind}`, kind, paneId, title: titleOf(kind) };
  });

  let bodyRef: HTMLDivElement | undefined;
  // The next container comes from the side its button is on
  createEffect(
    on(
      selected,
      (kind, before) => {
        if (!kind || !before || !areAnimationsEnabled()) return;
        const from = kinds().indexOf(kind) < kinds().indexOf(before) ? -1 : 1;
        bodyRef?.firstElementChild?.animate(
          [{ opacity: 0, transform: `translate3d(${from * 28}px, 0, 0)` }, {}],
          { duration: 280, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
        );
      },
      { defer: true },
    ),
  );

  const create = (mode: "note" | "folder") => props.store.setSidebarCreateMode(mode);

  const openMenu = (x: number, y: number, kind: string | undefined) => {
    const items: ContextMenuItem[] = [
      {
        label: t("Add Container…"),
        icon: () => <Plus size={18} />,
        onSelect: () => props.store.addToDrawer(props.side),
      },
    ];
    if (kind) {
      const definition = containerDefinition(kind);
      if (definition?.settings?.length) {
        items.push({
          label: t("{name} Settings…", { name: titleOf(kind) }),
          icon: () => <Settings2 size={18} />,
          onSelect: () => props.store.openSettings({ container: kind }),
        });
      }
      const place = (side: DrawerSide | null) =>
        void props.store.updateConfig(placeInDrawer(props.store.config(), kind, side));
      items.push(
        {
          label: props.side === "left" ? t("Move to Right Panel") : t("Move to Left Panel"),
          icon: () => <ArrowLeftRight size={18} />,
          onSelect: () => place(otherSide(props.side)),
        },
        { type: "separator" },
        {
          label: t("Remove {name}", { name: titleOf(kind) }),
          danger: true,
          icon: () => <Trash2 size={18} />,
          onSelect: () => place(null),
        },
      );
    }
    props.store.openContextMenu(x, y, items);
  };

  return (
    <aside class={`nib-drawer is-${props.side}`} aria-label={props.side === "left" ? t("Sidebar") : t("Right Panel")}>
      <header class="nib-drawer-header">
        <h1>{heading()}</h1>
        <button
          class="nib-drawer-icon-btn"
          aria-label={t("Containers")}
          onClick={(e) => {
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            openMenu(left, bottom + 4, selected());
          }}
        >
          <MoreHorizontal size={22} />
        </button>
        <Show when={props.side === "left"}>
          <button
            class="nib-drawer-icon-btn"
            aria-label={t("Settings")}
            onClick={() => props.store.openSettings()}
          >
            <Settings size={21} />
          </button>
        </Show>
      </header>

      <Show when={kinds().length > 1}>
        <Segments
          class="nib-drawer-segments"
          segments={kinds().map((kind) => ({ id: kind, label: titleOf(kind) }))}
          selected={selected()}
          onSelect={(kind) => props.store.selectInDrawer(kind)}
          onMenu={openMenu}
        />
      </Show>

      <div class="nib-drawer-body" ref={bodyRef}>
        <Show
          when={tab()}
          fallback={
            <div class="nib-drawer-empty">
              <button onClick={() => props.store.addToDrawer(props.side)}>
                <Plus size={18} />
                <span>{t("Add Container…")}</span>
              </button>
            </div>
          }
        >
          {(shown) => <ContainerView store={props.store} paneId={shown().paneId} tab={shown} />}
        </Show>
      </div>

      <Show when={selected() === "explorer"}>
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
