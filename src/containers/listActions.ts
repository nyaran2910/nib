import type { NibContainerAction } from "../plugins/types";

/** Keys shared by every list-like container */
export const LIST_ACTIONS: NibContainerAction[] = [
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

export const LEAVE_ACTION: NibContainerAction = {
  id: "leave",
  title: "Back to the Editor",
  keys: { default: "Escape", hybrid: ["Escape", "Ctrl-g"], vim: "Escape", emacs: ["Ctrl-g", "Escape"] },
};
