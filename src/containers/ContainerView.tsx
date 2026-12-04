import { Show, onCleanup, onMount } from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../i18n";
import { pluginRegistry } from "../plugins/registry";
import { connectContainerActions } from "./actions";
import { containerDefinition } from "./catalog";
import type { ContainerDefinition, ContainerViewProps } from "./types";

/** Hosts a container that draws into an element instead of being a Solid component. */
function MountedContainer(props: ContainerViewProps & { definition: ContainerDefinition }) {
  let host: HTMLDivElement | undefined;

  onMount(() => {
    const { definition, paneId } = props;
    const disposers: Array<() => void> = [];
    const track = (dispose: () => void) => {
      disposers.push(dispose);
      return dispose;
    };
    onCleanup(() => disposers.reverse().forEach((dispose) => dispose()));

    const unmount = definition.mount?.(host!, {
      containerId: props.tab().id,
      paneId,
      api: pluginRegistry.createAPI(`container:${definition.kind}`, track),
      settings: pluginRegistry.containerSettings(definition.kind, track),
      onAction: (handlers) =>
        void track(connectContainerActions(definition.kind, paneId, handlers)),
    });
    if (unmount) track(unmount);
  });

  return <div class="nib-plugin-container" ref={host} tabIndex={-1} />;
}

/** Draws whatever the registry has for the tab's kind. Switching between tabs of one Solid
 *  container keeps its component, so the editor can hold on to each note's undo history. */
export function ContainerView(props: ContainerViewProps) {
  const kind = () => props.tab().kind;
  return (
    <Show
      when={containerDefinition(kind())}
      keyed
      fallback={<div class="nib-prop-empty">{t("“{name}” is not installed", { name: kind() })}</div>}
    >
      {(definition) => (
        <Show
          when={definition.component}
          fallback={
            <Show when={props.tab().id} keyed>
              {(_id) => <MountedContainer {...props} definition={definition} />}
            </Show>
          }
        >
          {(component) => <Dynamic component={component()} {...props} />}
        </Show>
      )}
    </Show>
  );
}
