// A small Dataview: one panel with notes as a table, one with the open tasks of all notes.
export default {
  activate(nib) {
    const { ui } = nib;

    nib.containers.register({
      kind: "table",
      title: "Note Table",
      description: "Notes with a tag",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>',
      settings: [
        { type: "text", key: "tag", label: "Tag", default: "" },
        { type: "list", key: "columns", label: "Columns", default: ["status"], placeholder: "Add property" },
      ],
      async view({ settings }) {
        const [tag, columns] = await Promise.all([settings.get("tag"), settings.get("columns")]);
        const notes = await nib.notes.list({ tag, sort: "modified", descending: true, limit: 100 });
        if (notes.length === 0) return ui.text("No notes");
        return ui.table(
          ["Note", ...columns],
          notes.map((note) => ({
            cells: [note.title, ...columns.map((name) => note.properties[name] ?? "")],
            onTap: () => nib.notes.open(note.path),
          })),
        );
      },
    });

    nib.containers.register({
      kind: "tasks",
      title: "Tasks",
      description: "Open tasks of all notes",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h12M9 12h12M9 18h12"/><path d="M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"/></svg>',
      async view() {
        const notes = (await nib.notes.list({ sort: "modified", descending: true })).filter((note) =>
          note.tasks.some((task) => !task.done),
        );
        if (notes.length === 0) return ui.text("Nothing to do");
        return ui.list(
          notes.map((note) =>
            ui.group(
              note.title,
              note.tasks
                .filter((task) => !task.done)
                .map((task) => ui.toggle(task.text, false, () => finish(note.path, task))),
            ),
          ),
        );
      },
    });

    async function finish(path, task) {
      const lines = (await nib.notes.read(path)).split("\n");
      // The note may have changed since the list was drawn
      if (!lines[task.line - 1]?.includes(task.text)) return ui.toast("The note has changed");
      lines[task.line - 1] = lines[task.line - 1].replace("[ ]", "[x]");
      await nib.notes.write(path, lines.join("\n"));
    }

    nib.commands.register({
      id: "count",
      title: "Count Open Tasks",
      async run() {
        const notes = await nib.notes.list();
        const open = notes.flatMap((note) => note.tasks).filter((task) => !task.done).length;
        ui.toast(`${open} open tasks`);
      },
    });
  },
};
