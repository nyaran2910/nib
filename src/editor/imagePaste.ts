import { t } from "../i18n";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { encodeWebp, uploadPastedImage, type StorageConfig } from "../state/ipc";
import { isMobileUI } from "../utils/longPress";

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

interface Payload {
  base64: string;
  mime: string;
}

/** iOS draws nothing on a larger canvas, and says nothing about it */
const MAX_PHONE_PIXELS = 4096 * 4096;

/**
 * Converts through a canvas, which reads every format the system knows and turns photos upright.
 * Keeps the original where WebP would only make it larger, as lossless does with most photos.
 */
async function convertToWebP(file: File, cfg: StorageConfig): Promise<Payload | null> {
  const picture = new Image();
  picture.src = URL.createObjectURL(file);
  try {
    await picture.decode();
    const { naturalWidth: width, naturalHeight: height } = picture;
    if (isMobileUI() && width * height > MAX_PHONE_PIXELS) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")?.drawImage(picture, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) return null;
    const base64 = await encodeWebp(
      await blobToBase64(png),
      cfg.webp_mode === "lossless",
      cfg.webp_quality,
    );
    const readable = file.type === "image/png" || file.type === "image/jpeg";
    return readable && (base64.length * 3) / 4 >= file.size ? null : { base64, mime: "image/webp" };
  } finally {
    URL.revokeObjectURL(picture.src);
  }
}

export interface ImagePasteOptions {
  getStorageConfig: () => StorageConfig;
  getActiveFilePath: () => string | null;
  getRootDir: () => string | null;
  onStatus?: (message: string) => void;
}

export async function insertImages(
  files: File[],
  view: EditorView,
  options: ImagePasteOptions,
  insertPos?: number,
): Promise<void> {
  const cfg = options.getStorageConfig();
  for (const file of files) {
    try {
      options.onStatus?.(t("Adding image…"));
      const shouldConvert =
        cfg.auto_convert_webp &&
        file.type !== "image/webp" &&
        file.type !== "image/svg+xml" &&
        file.type !== "image/gif";

      const converted = shouldConvert
        ? await convertToWebP(file, cfg).catch((error) => {
            console.error("Failed to convert to WebP:", error);
            return null;
          })
        : null;
      const payload = converted ?? {
        base64: await blobToBase64(file),
        mime: file.type || "image/png",
      };

      const rawName = (file.name || "pasted-image").replace(/\.[^.]+$/, "");
      const stem = rawName || "pasted-image";
      const asset = await uploadPastedImage(
        stem,
        payload.mime,
        payload.base64,
        options.getActiveFilePath(),
        options.getRootDir(),
      );

      const markdownLink = `![${stem}](${asset.url})`;
      const sel = view.state.selection.main;
      const from = insertPos ?? sel.from;
      const to = insertPos ?? sel.to;
      view.dispatch({
        changes: { from, to, insert: markdownLink },
        selection: { anchor: from + markdownLink.length },
      });

      options.onStatus?.(
        asset.synced
          ? t("Image uploaded")
          : t("Image saved to {path}", { path: asset.url }),
      );
    } catch (err) {
      console.error("Failed to insert image:", err);
      options.onStatus?.(t("Could not insert the image: {reason}", { reason: String(err) }));
    }
  }
}

/**
 * Handles both clipboard paste AND drag-and-drop of images directly into CodeMirror 6.
 * Converts to WebP as `[storage]` says, then delegates to Rust `StorageProvider`.
 */
export function createImagePasteExtension(options: ImagePasteOptions): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const items = event.clipboardData?.items;
      const filesList = event.clipboardData?.files;

      const imageFiles: File[] = [];
      if (items) {
        for (const item of Array.from(items)) {
          if (item.kind === "file" && item.type.startsWith("image/")) {
            const f = item.getAsFile();
            if (f) imageFiles.push(f);
          }
        }
      }
      if (imageFiles.length === 0 && filesList) {
        for (const f of Array.from(filesList)) {
          if (f.type.startsWith("image/")) {
            imageFiles.push(f);
          }
        }
      }

      if (imageFiles.length === 0) return false;
      event.preventDefault();
      void insertImages(imageFiles, view, options);
      return true;
    },
    dragover(event) {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        return true;
      }
      return false;
    },
    drop(event, view) {
      const filesList = event.dataTransfer?.files;
      if (!filesList || filesList.length === 0) return false;
      const imageFiles = Array.from(filesList).filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return false;

      event.preventDefault();
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined;
      void insertImages(imageFiles, view, options, pos);
      return true;
    },
  });
}
