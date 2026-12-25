import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-solid";
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { t } from "../i18n";

/** Windows-only caption controls. The app keeps the usual window close event and save checks. */
export function WindowControls(props: { showError: (message: string) => void }) {
  const appWindow = getCurrentWindow();
  const [maximized, setMaximized] = createSignal(false);
  const updateMaximized = async () => {
    setMaximized(await appWindow.isMaximized());
  };

  onMount(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
    void appWindow.onResized(() => {
      void updateMaximized().catch(() => {});
    }).then((stop) => {
      if (disposed) stop();
      else {
        unlisten = stop;
        void updateMaximized().catch(() => {});
      }
    }).catch(() => {});
  });

  const run = (action: () => Promise<void>) => {
    void action().catch((error) => props.showError(String(error)));
  };
  const maximizeLabel = () => maximized() ? t("Restore Window") : t("Maximize Window");

  return (
    <div class="nib-window-controls" role="group" aria-label={t("Window Controls")}>
      <button type="button" title={t("Minimize Window")} aria-label={t("Minimize Window")}
        onClick={() => run(() => appWindow.minimize())}>
        <Minus size={13} aria-hidden="true" />
      </button>
      <button type="button" title={maximizeLabel()} aria-label={maximizeLabel()}
        onClick={() => run(async () => {
          await appWindow.toggleMaximize();
          await updateMaximized();
        })}>
        <Show when={maximized()} fallback={<Square size={11} aria-hidden="true" />}>
          <Copy size={11} aria-hidden="true" />
        </Show>
      </button>
      <button type="button" title={t("Close Window")} aria-label={t("Close Window")}
        onClick={() => run(() => appWindow.close())}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
