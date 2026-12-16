import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../state/ipc";

/** A strip along the top of a modal backdrop, so the window can still be moved while a modal is open */
export default function ModalDragStrip() {
  const onMouseDown = (e: MouseEvent) => {
    if (!isTauriRuntime() || e.button !== 0) return;
    e.preventDefault();
    if (e.detail === 2) void getCurrentWindow().toggleMaximize().catch(() => {});
    else void getCurrentWindow().startDragging().catch(() => {});
  };
  return <div class="nib-modal-drag-strip" data-tauri-drag-region="" onMouseDown={onMouseDown} />;
}
