import { onCleanup } from "solid-js";

type Handlers = Record<string, () => void>;

const mounted = new Map<string, { kind: string; handlers: Handlers }>();

export const containerActionId = (kind: string, action: string): string => `${kind}:${action}`;

/** Connects a container's declared actions to the instance shown in a pane. */
export function connectContainerActions(kind: string, paneId: string, handlers: Handlers): () => void {
  const entry = { kind, handlers };
  mounted.set(paneId, entry);
  return () => {
    if (mounted.get(paneId) === entry) mounted.delete(paneId);
  };
}

export function useContainerActions(kind: string, paneId: string, handlers: Handlers): void {
  onCleanup(connectContainerActions(kind, paneId, handlers));
}

export function runContainerAction(kind: string, action: string, paneId: string): void {
  const target = mounted.get(paneId);
  if (target?.kind === kind) target.handlers[action]?.();
}
