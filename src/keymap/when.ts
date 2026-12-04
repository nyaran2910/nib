/**
 * Where a key applies, written like VS Code's "when": names joined with `&&` and `||`, negated
 * with `!`. Names are the focused container's kind ("editor", "explorer", ...), "input" for any
 * other text field, "list" for an open picker, and "vim.normal" / "vim.insert" / "vim.visual".
 */
export type KeyContext = ReadonlySet<string>;

export function matchesWhen(expression: string | undefined, context: KeyContext): boolean {
  if (!expression?.trim()) return true;
  return expression.split("||").some((all) =>
    all.split("&&").every((raw) => {
      const term = raw.trim();
      return term.startsWith("!") ? !context.has(term.slice(1).trim()) : context.has(term);
    }),
  );
}
