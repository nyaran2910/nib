/**
 * Copy asynchronously produced text without losing the user gesture on WebKit/iOS.
 * Start clipboard.write synchronously, with a promised blob. Older webviews can
 * still use writeText; let clipboard errors reach the caller.
 */
export async function copyPreparedText(
  load: () => Promise<string>,
  clipboard: Pick<Clipboard, "write" | "writeText"> = navigator.clipboard,
): Promise<void> {
  const pending = load();
  if (typeof ClipboardItem !== "undefined" && typeof clipboard?.write === "function") {
    const item = new ClipboardItem({
      "text/plain": pending.then((text) => new Blob([text], { type: "text/plain" })),
    });
    await Promise.all([clipboard.write([item]), pending]);
  } else {
    await clipboard.writeText(await pending);
  }
}
