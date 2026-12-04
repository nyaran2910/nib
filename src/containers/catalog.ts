import { createSignal } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import type { NibCommand } from "../plugins/types";
import type { ContainerDefinition } from "./types";

// The registry is plain data; reading it through here keeps views up to date as plugins come and go
const [version, setVersion] = createSignal(0);
pluginRegistry.onChange(() => setVersion((v) => v + 1));

export const containerCatalog = (): ContainerDefinition[] => {
  version();
  return pluginRegistry.getContainers();
};

export const containerDefinition = (kind: string): ContainerDefinition | undefined => {
  version();
  return pluginRegistry.getContainer(kind);
};

export const commandCatalog = (): NibCommand[] => {
  version();
  return pluginRegistry.getCommands();
};
