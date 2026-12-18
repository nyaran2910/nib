# Nib Project Guidelines

## UI & Visual Rules (Strict)

1. **NO Accent Borders Anywhere**:
   - **Never** add colored or thick accent borders/stripes to UI elements — including `border-left: 2px/3px solid ...`, `border-top`, `box-shadow: inset 2px/3px 0 0 ...`, or colored outline focus rings (`box-shadow: inset 0 0 0 1.5px var(--nib-accent)`) on rows, cards, settings items, panels, panes, or modals.
   - Use subtle monochrome surface tints (`var(--nib-sidebar-hover)`, `var(--nib-border)`, `var(--nib-border-strong)`) to convey focus, selection, and search matches.
2. **Minimal Monochrome Apple HIG / Obsidian / Zed Aesthetic**:
   - Avoid loud colored backgrounds, dashed boxes, or verbose explanatory paragraphs inside modals and panels.
   - Keep controls compact, crisp, and keyboard-first.
3. **Typography**:
   - Use Obsidian's native system font stack for `--nib-font-sans` (`ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Hiragino Sans", ...`) for all UI chrome, buttons, `<select>`, and prose.
   - Use Obsidian's native monospace stack for `--nib-font-mono` (`ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace`) strictly for code, frontmatter keys/values, shortcuts, and technical paths/URLs — never on regular UI dropdowns or labels.
   - Keep `<html lang="ja">` so CJK characters render with Japanese glyph metrics rather than Chinese fallback glyphs.

## Architecture Rules

1. **Panel → Pane → Container Policy**:
   - **Main Panel (`center`)**: Supports arbitrary 2D horizontal + vertical pane splits (`centerLayout`).
   - **Left / Right Side Panels**: Multiple containers as tabs + up to 2 vertically stacked panes.
   - **Bottom Panel**: Multiple containers as vertical tabs on the left edge (no pane splitting).
2. **State vs Config Separation**:
   - Portable user preferences live in `~/.config/nib/config.toml`.
   - Device-local vault/sync state lives strictly in `state.json`, and secrets/tokens live in `credentials.json` (`0600`).
3. **iOS Sideload Compatibility**:
   - Never add iCloud entitlements to `nib_iOS.entitlements` (breaks free Apple ID 7-day sideload signing).

## Delivery & Build Rules (Strict)

1. **Always Rebuild & Apply macOS App Every Turn**:
   - Whenever code changes are made to Nib, **always** rebuild the macOS app bundle (`pnpm tauri build --bundles app`), install/sync the updated `Nib.app` to the user's macOS app location (and `/Applications/Nib.app` if installed there), and relaunch it if it was running (or launch it cleanly) so the user immediately sees the latest changes on their machine without having to ask.


## CLI parity

Ship corresponding CLI commands and tests with every new GUI feature. Keep GUI and CLI behavior consistent through shared core logic and update CLI help.
