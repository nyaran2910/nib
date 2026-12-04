import type { JSX } from "solid-js";
import { t } from "../i18n";
import { translateError } from "../i18n/messages";
import { hasTag, withTag } from "../utils/frontmatter";
import { confirmDialog, copyPaths, rereadNote, writeNote, type FileNode } from "./ipc";
import type { ContainerTab } from "./store";

export const ARCHIVE_TAG = "archive";

export interface QuickPickItem {
  id: string;
  label: string;
  detail?: string;
  /** Extra words that find the item */
  keywords?: string;
  icon?: () => JSX.Element;
}

export interface QuickPickRequest {
  placeholder: string;
  items: QuickPickItem[];
  onPick: (id: string) => void;
}

interface Workspace {
  activeNote: () => ContainerTab | undefined;
  editors: () => ContainerTab[];
  rootDir: () => string | null;
  fileTree: () => FileNode[];
  toRelativePath: (path: string) => string;
  changeNote: (text: string, containerId: string) => void;
  saveNote: (tab: ContainerTab, silent: boolean) => Promise<void>;
  openFile: (path: string) => Promise<void>;
  deleteItem: (path: string) => Promise<void>;
  moveItems: (sources: string[], targetDir: string) => Promise<void>;
  refreshTree: () => Promise<void>;
  pick: (request: QuickPickRequest) => void;
  showToast: (message: string) => void;
}

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

function listFolders(nodes: FileNode[]): string[] {
  return nodes
    .filter((node) => node.is_dir && !node.is_hidden && !node.is_ignored)
    .flatMap((node) => [node.path, ...listFolders(node.children)]);
}

/** Commands that act on the note in the editor, whichever way they are called. */
export function createNoteCommands(ws: Workspace) {
  /** The open note's path, or a hint when nothing with a file is open. */
  const withNote = (run: (path: string, note: ContainerTab) => unknown) => () => {
    const note = ws.activeNote();
    if (note?.path && !note.missing) void run(note.path, note);
    else ws.showToast(t("No note is open"));
  };

  const setArchived = async (paths: string[], archived: boolean): Promise<void> => {
    const notes = paths.filter((path) => /\.(md|markdown|mdx)$/i.test(path));
    try {
      for (const path of notes) {
        const open = ws.editors().find((tab) => tab.path === path && !tab.missing);
        const text = open ? (open.content ?? "") : await rereadNote(path);
        if (text === null || hasTag(text, ARCHIVE_TAG) === archived) continue;
        const next = withTag(text, ARCHIVE_TAG, archived);
        if (!open) {
          await writeNote(path, next);
          continue;
        }
        ws.changeNote(next, open.id);
        const changed = ws.editors().find((tab) => tab.id === open.id);
        if (changed) await ws.saveNote(changed, true);
      }
      if (notes.length > 0) ws.showToast(archived ? t("Archived") : t("Unarchived"));
    } catch (err) {
      ws.showToast(translateError(err));
    }
    await ws.refreshTree();
  };

  return {
    setArchived,
    toggleArchived: withNote((path, note) =>
      setArchived([path], !hasTag(note.content ?? "", ARCHIVE_TAG)),
    ),
    deleteNote: withNote(async (path, note) => {
      const ok = await confirmDialog(t("Delete “{name}”?", { name: note.title }), t("Delete"));
      if (ok) await ws.deleteItem(path);
    }),
    duplicateNote: withNote(async (path, note) => {
      try {
        if (note.dirty) await ws.saveNote(note, true);
        const [copy] = await copyPaths([path], folderOf(path));
        await ws.refreshTree();
        if (copy) await ws.openFile(copy);
      } catch (err) {
        ws.showToast(translateError(err));
      }
    }),
    moveNote: withNote((path) => {
      const root = ws.rootDir();
      if (!root) return;
      const here = folderOf(path);
      ws.pick({
        placeholder: t("Move to folder…"),
        items: [root, ...listFolders(ws.fileTree())]
          .filter((dir) => dir !== here)
          .map((dir) => ({
            id: dir,
            label: dir === root ? "/" : (dir.split("/").pop() ?? dir),
            detail: dir === root ? t("Vault root") : ws.toRelativePath(dir),
          })),
        onPick: (dir) => void ws.moveItems([path], dir),
      });
    }),
    withNote,
  };
}
