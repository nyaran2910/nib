import { Puzzle } from "lucide-solid";
import { Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { containerDefinition } from "./catalog";
import type { ContainerDefinition } from "./types";

export function ContainerIcon(props: { kind: string; size: number; icon?: ContainerDefinition["icon"] }) {
  const icon = () => props.icon ?? containerDefinition(props.kind)?.icon ?? Puzzle;
  return (
    <Show
      when={typeof icon() === "string"}
      fallback={<Dynamic component={icon() as typeof Puzzle} size={props.size} />}
    >
      <span
        class="nib-container-svg"
        style={{ width: `${props.size}px`, height: `${props.size}px` }}
        innerHTML={icon() as string}
      />
    </Show>
  );
}
