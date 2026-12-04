import type { Component } from "solid-js";
import type { NibContainerDefinition, NibContainerMountContext } from "../plugins/types";
import type { ContainerTab, WindowStore } from "../state/store";

export interface ContainerViewProps {
  store: WindowStore;
  paneId: string;
  tab: () => ContainerTab;
}

/**
 * A container as the registry keeps it. Built-in ones are Solid components, plugins draw into an
 * element; everything else (title, icon, settings, actions and their keys) works the same way.
 */
export interface ContainerDefinition extends Omit<NibContainerDefinition, "mount" | "icon"> {
  icon?: string | Component<{ size?: number }>;
  component?: Component<ContainerViewProps>;
  mount?: (el: HTMLElement, ctx: NibContainerMountContext) => void | (() => void);
}
