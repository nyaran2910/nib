import { readProperties, type PropertyValue } from "../../utils/frontmatter";
import {
  listNotes,
  readPluginData,
  rereadNote,
  writeNote,
  writePluginData,
  type NoteInfo,
  type PluginManifest,
} from "../../state/ipc";
import type { WindowStore } from "../../state/store";
import { pluginRegistry } from "../registry";
import type { NibSettingValue } from "../types";

export const PERMISSIONS: Record<string, string> = {
  "notes:read": "Read all notes",
  "notes:write": "Change and create notes",
  network: "Use the internet",
};

export interface NoteSummary extends Omit<NoteInfo, "frontmatter"> {
  folder: string;
  properties: Record<string, PropertyValue>;
}

interface NoteFilter {
  folder?: string;
  tag?: string;
  archived?: boolean;
  sort?: string;
  descending?: boolean;
  limit?: number;
}

function summarize(note: NoteInfo): NoteSummary {
  const { frontmatter, ...rest } = note;
  const properties = Object.fromEntries(
    readProperties(`---\n${frontmatter}\n---\n`).map((p) => [p.key, p.value]),
  );
  return { ...rest, folder: note.path.split("/").slice(0, -1).join("/"), properties };
}

function compare(a: unknown, b: unknown): number {
  if (a === undefined || a === "") return b === undefined || b === "" ? 0 : 1;
  if (b === undefined || b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function filterNotes(notes: NoteInfo[], filter: NoteFilter): NoteSummary[] {
  const tag = filter.tag?.replace(/^#/, "").toLowerCase();
  const folder = filter.folder?.replace(/\/+$/, "");
  const found = notes
    .filter((note) => filter.archived || !note.tags.includes("archive"))
    .filter((note) => !tag || note.tags.some((own) => own === tag || own.startsWith(`${tag}/`)))
    .map(summarize)
    .filter((note) => !folder || note.folder === folder || note.folder.startsWith(`${folder}/`));
  if (filter.sort) {
    const key = filter.sort;
    const value = (note: NoteSummary): unknown =>
      key === "modified" || key === "title" || key === "path" ? note[key] : note.properties[key];
    found.sort((a, b) => compare(value(a), value(b)) * (filter.descending ? -1 : 1));
  }
  return found.slice(0, Math.max(0, filter.limit ?? found.length));
}

/** Turns a path from a plugin into a real one, or refuses: only visible files in the vault. */
export function notePath(root: string | null, path: unknown): string {
  const parts = typeof path === "string" ? path.split("/") : [];
  const fine = parts.length > 0 && parts.every((part) => part && !part.startsWith(".") && !/[\\\0]/.test(part));
  if (!root || !fine) throw new Error(`Not a note in this vault: ${String(path)}`);
  if (!/\.(md|markdown|txt|csv|json|svg)$/i.test(parts[parts.length - 1])) {
    throw new Error(`Not a text file: ${String(path)}`);
  }
  return `${root.replace(/\/+$/, "")}/${path as string}`;
}

/** What a plugin's calls do. Everything checks the permission the user gave. */
export function createPluginApi(store: WindowStore, manifest: PluginManifest, vault: string) {
  const need = (permission: string) => {
    if (!manifest.permissions.includes(permission)) {
      throw new Error(`The plugin has no permission "${permission}"`);
    }
  };
  const path = (value: unknown) => notePath(vault, value);
  const kindOf = (kind: unknown) => `${manifest.id}:${String(kind)}`;

  // One read-change-write at a time, so two quick calls cannot lose each other's value
  let storageTurn: Promise<unknown> = Promise.resolve();
  const readData = async (): Promise<Record<string, unknown>> => {
    const raw = await readPluginData(vault, manifest.id);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  };

  const methods: Record<string, (...args: unknown[]) => unknown> = {
    "ui.toast": (message) => store.showToast(String(message).slice(0, 300)),
    "settings.get": (kind, key) => pluginRegistry.containerSettings(kindOf(kind)).get(String(key)),
    "settings.set": (kind, key, value) =>
      pluginRegistry.containerSettings(kindOf(kind)).set(String(key), value as NibSettingValue),
    "storage.get": async (key) => {
      await storageTurn;
      return (await readData())[String(key)];
    },
    "storage.set": (key, value) => {
      storageTurn = storageTurn
        .catch(() => {})
        .then(async () => {
          const data = { ...(await readData()), [String(key)]: value };
          await writePluginData(vault, manifest.id, `${JSON.stringify(data, null, 2)}\n`);
        });
      return storageTurn;
    },
    "notes.active": () => {
      need("notes:read");
      const note = store.activeEditorContainer();
      if (!note?.path || note.missing) return null;
      return { path: store.toRelativePath(note.path), title: note.title, text: note.content ?? "" };
    },
    "notes.list": async (filter) => {
      need("notes:read");
      return filterNotes(await listNotes(vault), (filter ?? {}) as NoteFilter);
    },
    "notes.read": async (file) => {
      need("notes:read");
      const full = path(file);
      const open = store.editorContainers().find((c) => c.path === full && !c.missing);
      return open ? (open.content ?? "") : await rereadNote(full);
    },
    "notes.write": async (file, text) => {
      need("notes:write");
      if (!(await store.replaceNoteText(path(file), String(text)))) {
        throw new Error(`There is no note ${String(file)}`);
      }
    },
    "notes.create": async (file, text) => {
      need("notes:write");
      const full = path(file);
      if ((await rereadNote(full)) !== null) throw new Error(`${String(file)} already exists`);
      await writeNote(full, String(text ?? ""), true);
      await store.refreshTree();
    },
    "notes.open": (file, line) => store.openFile(path(file), typeof line === "number" ? line : null),
  };

  return async (method: string, args: unknown[]): Promise<unknown> => {
    const run = Object.hasOwn(methods, method) ? methods[method] : undefined;
    if (!run) throw new Error(`Unknown call: ${method}`);
    if (store.rootDir() !== vault) throw new Error("Another vault is open");
    return run(...args);
  };
}

