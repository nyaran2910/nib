import { GitBranch } from "lucide-solid";
import { pluginRegistry } from "../../plugins/registry";
import { LEAVE_ACTION, LIST_ACTIONS } from "../listActions";
import type { ContainerDefinition } from "../types";
import { GitPanel } from "./GitPanel";

const git: ContainerDefinition = {
  kind: "git",
  title: "Git",
  description: "Changes, history and branches",
  keywords: ["git", "github", "diff", "commit", "branch", "history", "version", "source control"],
  icon: GitBranch,
  component: (props) => <GitPanel store={props.store} paneId={props.paneId} />,
  actions: [
    ...LIST_ACTIONS,
    { id: "open", title: "Show Changes", keys: { default: "Enter", hybrid: ["Enter", "l"], vim: ["Enter", "l"], emacs: "Enter" } },
    {
      id: "back",
      title: "Back or Collapse",
      keys: { default: "Left", hybrid: ["h", "Ctrl-b", "Left"], vim: ["h", "Left"], emacs: ["Ctrl-b", "Left"] },
    },
    { id: "open-note", title: "Open Note", keys: { hybrid: "o", vim: "o", emacs: "o" }, noRepeat: true },
    { id: "message", title: "Write Commit Message", keys: { default: "Mod-Enter", hybrid: "c", vim: "c", emacs: "c" }, noRepeat: true },
    { id: "sync", title: "Commit and Sync", keys: { hybrid: "s", vim: "s", emacs: "P" }, noRepeat: true },
    { id: "discard", title: "Discard Changes", keys: { hybrid: "x", vim: "x", emacs: "k" }, noRepeat: true },
    { id: "branch", title: "Switch Branch", keys: { hybrid: "b", vim: "b", emacs: "b" }, noRepeat: true },
    LEAVE_ACTION,
  ],
};

/** There only while the vault is synced with GitHub. */
export function registerGitContainer(focus: () => void): () => void {
  const container = pluginRegistry.registerContainer(git);
  const command = pluginRegistry.registerCommand({
    id: "nib:focus-git",
    title: "Show Git",
    category: "Container",
    run: focus,
  });
  return () => {
    command();
    container();
  };
}
