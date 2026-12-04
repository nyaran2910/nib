import { FileText, Files, SlidersHorizontal } from "lucide-solid";
import { EditorView } from "../components/EditorView";
import { ExplorerPane } from "../components/ExplorerPane";
import { PropertiesPanel } from "../components/PropertiesPanel";
import { pluginRegistry } from "../plugins/registry";
import type { NibContainerAction } from "../plugins/types";
import type { ContainerDefinition } from "./types";

const normalizeExtension = (value: string): string => value.replace(/^\./, "").trim().toLowerCase();

/** Keys shared by every list-like container */
const LIST_ACTIONS: NibContainerAction[] = [
  {
    id: "down",
    title: "Move Down",
    keys: { default: "Down", hybrid: ["j", "Ctrl-n", "Down"], vim: ["j", "Down"], emacs: ["Ctrl-n", "Down"] },
  },
  {
    id: "up",
    title: "Move Up",
    keys: { default: "Up", hybrid: ["k", "Ctrl-p", "Up"], vim: ["k", "Up"], emacs: ["Ctrl-p", "Up"] },
  },
];

const LEAVE_ACTION: NibContainerAction = {
  id: "leave",
  title: "Back to the Editor",
  keys: { default: "Escape", hybrid: ["Escape", "Ctrl-g"], vim: "Escape", emacs: ["Ctrl-g", "Escape"] },
};

const editor: ContainerDefinition = {
  kind: "editor",
  title: "Editor",
  description: "Markdown note",
  keywords: ["editor", "markdown", "note", "write", "text", "tab"],
  icon: FileText,
  singleton: false,
  component: (props) => <EditorView store={props.store} tab={props.tab} />,
};

const explorer: ContainerDefinition = {
  kind: "explorer",
  title: "Explorer",
  description: "Files and folders",
  keywords: ["explorer", "files", "folder", "tree", "sidebar"],
  icon: Files,
  component: (props) => <ExplorerPane store={props.store} paneId={props.paneId} />,
  settings: [
    {
      type: "select",
      key: "sort",
      label: "Sort by",
      default: "name",
      options: [
        { value: "name", label: "Name (A to Z)" },
        { value: "name_desc", label: "Name (Z to A)" },
        { value: "modified", label: "Last modified" },
      ],
    },
    { type: "toggle", key: "folders_first", label: "Folders first", default: true },
    { type: "toggle", key: "auto_reveal", label: "Reveal the open note", default: false },
    { type: "toggle", key: "show_icons", label: "Show icons", default: true },
    { type: "toggle", key: "show_guides", label: "Show indent guides", default: true },
    {
      type: "toggle",
      key: "show_hidden",
      label: "Show hidden files",
      keywords: "dotfiles",
      default: false,
    },
    {
      type: "toggle",
      key: "show_ignored",
      label: "Show gitignored files",
      keywords: ".gitignore",
      default: false,
    },
    { type: "toggle", key: "show_archived", label: "Show archived notes", default: false },
    {
      type: "list",
      key: "hidden_extensions",
      label: "Hidden file types",
      default: [],
      placeholder: "Add extension (e.g. bak, csv)",
      suggestions: [
        "png", "jpg", "jpeg", "webp", "gif", "svg", "pdf", "json", "toml", "yaml", "log", "lock",
        "zip", "mp4", "mp3",
      ],
      normalize: normalizeExtension,
    },
    {
      type: "list",
      key: "hidden_paths",
      label: "Hidden files & folders",
      default: [],
      placeholder: "Add path in the vault",
    },
  ],
  actions: [
    ...LIST_ACTIONS,
    {
      id: "half-page-down",
      title: "Half Page Down",
      keys: {
        default: "PageDown",
        hybrid: ["Ctrl-d", "PageDown"],
        vim: ["Ctrl-d", "PageDown"],
        emacs: ["Ctrl-v", "PageDown"],
      },
    },
    {
      id: "half-page-up",
      title: "Half Page Up",
      keys: {
        default: "PageUp",
        hybrid: ["Ctrl-u", "PageUp"],
        vim: ["Ctrl-u", "PageUp"],
        emacs: ["Alt-v", "PageUp"],
      },
    },
    {
      id: "first",
      title: "First Item",
      keys: { default: "Home", hybrid: ["g g", "Home"], vim: ["g g", "Home"], emacs: ["Alt-Shift-,", "Home"] },
    },
    {
      id: "last",
      title: "Last Item",
      keys: { default: "End", hybrid: ["G", "End"], vim: ["G", "End"], emacs: ["Alt-Shift-.", "End"] },
    },
    { id: "open", title: "Open", keys: "Enter", noRepeat: true },
    {
      id: "expand",
      title: "Expand or Open",
      keys: {
        default: "Right",
        hybrid: ["l", "Ctrl-f", "Right"],
        vim: ["l", "Right"],
        emacs: ["Ctrl-f", "Right"],
      },
    },
    {
      id: "collapse",
      title: "Collapse or Go to Parent",
      keys: {
        default: "Left",
        hybrid: ["h", "Ctrl-b", "Ctrl-h", "Left"],
        vim: ["h", "Left"],
        emacs: ["Ctrl-b", "Ctrl-h", "Left"],
      },
    },
    { id: "open-external", title: "Open in Default App", keys: { hybrid: "o", vim: "o" }, noRepeat: true },
    { id: "new-note", title: "New Note Here", keys: { hybrid: "a", vim: "a", emacs: "N" }, noRepeat: true },
    { id: "new-folder", title: "New Folder Here", keys: { hybrid: "A", vim: "A", emacs: "+" }, noRepeat: true },
    {
      id: "rename",
      title: "Rename, or Move Marked Items Here",
      keys: { default: "F2", hybrid: ["m", "F2"], vim: ["m", "F2"], emacs: "R" },
      noRepeat: true,
    },
    {
      id: "duplicate",
      title: "Duplicate, or Copy Marked Items Here",
      keys: { default: "Mod-d", hybrid: "c", vim: "c", emacs: "C" },
      noRepeat: true,
    },
    {
      id: "archive",
      title: "Archive or Unarchive",
      keys: { hybrid: "z", vim: "z", emacs: "Z" },
      noRepeat: true,
    },
    {
      id: "delete",
      title: "Delete",
      keys: { default: "Mod-Backspace", hybrid: "d", vim: "d", emacs: "D" },
      noRepeat: true,
    },
    { id: "mark", title: "Mark Item", keys: { hybrid: "Tab", vim: "Tab", emacs: "m" } },
    { id: "parent-dir", title: "Go Up One Directory", keys: { hybrid: "-", vim: "-", emacs: "^" } },
    { id: "toggle-hidden", title: "Show or Hide Hidden Files", keys: { hybrid: "H", vim: "H" }, noRepeat: true },
    { id: "toggle-ignored", title: "Show or Hide Gitignored Files", keys: { hybrid: "I", vim: "I" }, noRepeat: true },
    { id: "toggle-archived", title: "Show or Hide Archived Notes", keys: { hybrid: "Z", vim: "Z" }, noRepeat: true },
    LEAVE_ACTION,
  ],
};

const properties: ContainerDefinition = {
  kind: "properties",
  title: "Properties",
  description: "Frontmatter of the open note",
  keywords: ["properties", "frontmatter", "yaml", "metadata", "tags"],
  icon: SlidersHorizontal,
  component: (props) => <PropertiesPanel store={props.store} paneId={props.paneId} />,
  settings: [
    {
      type: "select",
      key: "layout",
      label: "Layout",
      default: "columns",
      options: [
        { value: "columns", label: "Side by side" },
        { value: "stacked", label: "Stacked" },
      ],
    },
    { type: "toggle", key: "show_icons", label: "Show icons", default: true },
    {
      type: "list",
      key: "hidden_keys",
      label: "Hidden properties",
      default: [],
      placeholder: "Add property name",
    },
  ],
  actions: [
    ...LIST_ACTIONS,
    {
      id: "left",
      title: "Go to Name",
      keys: { default: "Left", hybrid: ["h", "Ctrl-b", "Left"], vim: ["h", "Left"], emacs: ["Ctrl-b", "Left"] },
    },
    {
      id: "right",
      title: "Go to Value",
      keys: { default: "Right", hybrid: ["l", "Ctrl-f", "Right"], vim: ["l", "Right"], emacs: ["Ctrl-f", "Right"] },
    },
    { id: "edit", title: "Edit", keys: { default: "Enter", hybrid: ["Enter", "i", "a"], vim: ["Enter", "i", "a"], emacs: "Enter" } },
    { id: "add", title: "Add Property", keys: { default: "Mod-Enter", hybrid: "o", vim: "o", emacs: "+" }, noRepeat: true },
    {
      id: "delete",
      title: "Delete Property",
      keys: { default: "Mod-Backspace", hybrid: ["d", "x"], vim: ["d d", "x"], emacs: "D" },
      noRepeat: true,
    },
    LEAVE_ACTION,
  ],
};

/** Keys of search, the command palette and other pickers, shown in Settings like a container's */
const PICKER_ACTIONS: NibContainerAction[] = [
  {
    id: "next",
    title: "Next Item",
    keys: { default: "Down", hybrid: ["Ctrl-n", "Down"], vim: ["Ctrl-n", "Ctrl-j", "Down"], emacs: ["Ctrl-n", "Down"] },
  },
  {
    id: "previous",
    title: "Previous Item",
    keys: { default: "Up", hybrid: ["Ctrl-p", "Up"], vim: ["Ctrl-p", "Ctrl-k", "Up"], emacs: ["Ctrl-p", "Up"] },
  },
  {
    id: "page-down",
    title: "Page Down",
    keys: { default: "PageDown", hybrid: "PageDown", vim: ["Ctrl-d", "PageDown"], emacs: ["Ctrl-v", "PageDown"] },
  },
  {
    id: "page-up",
    title: "Page Up",
    keys: { default: "PageUp", hybrid: "PageUp", vim: ["Ctrl-u", "PageUp"], emacs: ["Alt-v", "PageUp"] },
  },
  {
    id: "next-mode",
    title: "Next Search Mode",
    keys: { default: "Tab", hybrid: ["Tab", "Ctrl-f"], vim: "Tab", emacs: ["Tab", "Ctrl-f"] },
  },
  {
    id: "previous-mode",
    title: "Previous Search Mode",
    keys: {
      default: "Shift-Tab",
      hybrid: ["Shift-Tab", "Ctrl-b"],
      vim: "Shift-Tab",
      emacs: ["Shift-Tab", "Ctrl-b"],
    },
  },
  {
    id: "close",
    title: "Close",
    keys: { default: "Escape", hybrid: ["Escape", "Ctrl-g"], vim: "Escape", emacs: ["Ctrl-g", "Escape"] },
  },
];

export function registerBuiltinContainers(): () => void {
  const disposers = [editor, explorer, properties].map((d) => pluginRegistry.registerContainer(d));
  for (const action of PICKER_ACTIONS) {
    disposers.push(
      pluginRegistry.registerCommand({
        id: `list:${action.id}`,
        title: action.title,
        category: "Lists",
        keys: action.keys,
        container: "list",
        run: () => {},
      }),
    );
  }
  return () => disposers.forEach((dispose) => dispose());
}
