import { containerDefinition } from "../containers/catalog";
import type { AppConfig } from "../state/ipc";

export type DrawerSide = "left" | "right";

export const otherSide = (side: DrawerSide): DrawerSide => (side === "left" ? "right" : "left");

/** The side panel's containers, without those whose plugin or feature is off. */
export const drawerKinds = (config: AppConfig, side: DrawerSide): string[] =>
  config.mobile[side].filter((kind) => containerDefinition(kind));

export const drawerOf = (config: AppConfig, kind: string): DrawerSide | null =>
  config.mobile.left.includes(kind) ? "left" : config.mobile.right.includes(kind) ? "right" : null;

/** Puts a container in one of the phone's side panels, or in none. */
export function placeInDrawer(config: AppConfig, kind: string, side: DrawerSide | null): AppConfig {
  const without = (kinds: string[]) => kinds.filter((k) => k !== kind);
  const mobile = {
    ...config.mobile,
    left: without(config.mobile.left),
    right: without(config.mobile.right),
  };
  if (side) mobile[side] = [...mobile[side], kind];
  if (side === "right") mobile.right_panel = true;
  return { ...config, mobile };
}
