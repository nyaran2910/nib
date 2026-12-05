import type { NibKeymapPreset, NibPresetKeys } from "../plugins/types";

/** From Vim to Emacs; ⌘ shortcuts work in all of them. Hybrid is the default. */
export const KEYMAP_PRESETS: Array<{
  id: NibKeymapPreset;
  label: string;
  description: string;
  /** Whether choosing the preset turns Vim editing on in notes */
  vim: boolean;
}> = [
  { id: "vim", label: "Vim", description: "Neovim-style, Space as leader", vim: true },
  { id: "hybrid", label: "Hybrid", description: "Vim with Emacs-style Ctrl keys", vim: true },
  { id: "emacs", label: "Emacs", description: "Ctrl-x and Alt-x sequences", vim: false },
];

export const presetLabel = (id: NibKeymapPreset): string =>
  KEYMAP_PRESETS.find((p) => p.id === id)?.label ?? id;

export const isKeymapPreset = (value: unknown): value is NibKeymapPreset =>
  KEYMAP_PRESETS.some((p) => p.id === value);

/**
 * Keys of the app-wide commands that differ between presets, added to the command's own
 * `keys`. Sequences starting with a plain key (the Space leader) never fire while typing.
 */
export const PRESET_COMMAND_KEYS: Record<string, NibPresetKeys> = {
  "nib:save": { vim: "Space w", emacs: "Ctrl-x Ctrl-s" },
  "nib:new-note": { vim: "Space f n", emacs: "Ctrl-x n" },
  "nib:new-tab": { vim: "Space Tab" },
  "nib:rename-note": { vim: "Space f r", emacs: "Ctrl-x Ctrl-r" },
  "nib:delete-note": { vim: "Space f d", emacs: "Ctrl-x Ctrl-d" },
  "nib:duplicate-note": { vim: "Space f c" },
  "nib:move-note": { vim: "Space f m", emacs: "Ctrl-x Ctrl-w" },
  "nib:archive-note": { vim: "Space f a" },
  "nib:copy-path": { vim: "Space f y" },
  "nib:search-files": { vim: ["Space Space", "Space f f"], emacs: ["Ctrl-x Ctrl-f", "Ctrl-x b"] },
  "nib:search-content": { vim: ["Space /", "Space s g"], emacs: "Alt-s" },
  "nib:search-omni": { vim: "Space s s" },
  "nib:search-tags": { vim: "Space s t" },
  "nib:command-palette": { vim: "Space :", emacs: "Alt-x" },
  "nib:close-tab": { vim: "Space b d", emacs: "Ctrl-x k" },
  "nib:close-other-tabs": { vim: "Space b o" },
  "nib:reopen-tab": { vim: "Space b u" },
  "nib:next-tab": { vim: "L", emacs: "Ctrl-x Right" },
  "nib:prev-tab": { vim: "H", emacs: "Ctrl-x Left" },
  "nib:go-back": { vim: "Space [" },
  "nib:go-forward": { vim: "Space ]" },
  "nib:split-pane": { vim: ["Space |", "Space w v"], emacs: "Ctrl-x 3" },
  "nib:split-pane-vertical": { vim: ["Space -", "Space w s"], emacs: "Ctrl-x 2" },
  "nib:close-pane": { vim: "Space w d", emacs: "Ctrl-x 0" },
  "nib:focus-next-pane": { emacs: "Ctrl-x o" },
  "nib:focus-pane-left": { vim: "Ctrl-h" },
  "nib:focus-pane-down": { vim: "Ctrl-j" },
  "nib:focus-pane-up": { vim: "Ctrl-k" },
  "nib:focus-pane-right": { vim: "Ctrl-l" },
  "nib:focus-explorer": { vim: "Space e", emacs: "Ctrl-x d" },
  "nib:focus-properties": { vim: "Space p" },
  "nib:toggle-left-panel": { vim: "Space u e" },
  "nib:cycle-line-numbers": { vim: "Space u l" },
  "nib:cycle-render-mode": { vim: "Space u m" },
  "nib:toggle-editor-width": { vim: "Space u w" },
  "nib:toggle-archived": { vim: "Space u a" },
  "nib:sync-now": { vim: "Space g g", emacs: "Ctrl-x g" },
  "nib:close-window": { vim: "Space q q", emacs: "Ctrl-x Ctrl-c" },
  "nib:open-settings": { vim: "Space ," },
  "nib:shortcuts": { vim: "Space ?", emacs: "Ctrl-h b" },
};

/** Vim-only pane keys would swallow typing shortcuts, so they wait for normal mode. */
export const PRESET_COMMAND_WHEN: Partial<Record<NibKeymapPreset, Record<string, string>>> = {
  vim: Object.fromEntries(
    ["left", "down", "up", "right"].map((side) => [
      `nib:focus-pane-${side}`,
      "!vim.insert && !input && !list",
    ]),
  ),
};
