// Lists of notes and tasks, like a small Dataview. The panels take their options from the settings,
// and ```notes / ```tasks blocks from the lines inside them.
const JA = {
  Notes: "ノート一覧",
  "Notes as a table": "ノートの表",
  Tasks: "タスク",
  "Tasks of all notes": "すべてのノートのタスク",
  Tag: "タグ",
  Columns: "列",
  "Add property": "プロパティを追加",
  Note: "ノート",
  "No notes": "ノートがありません",
  "Nothing to do": "やることはありません",
  "The note has changed": "ノートが変わっています",
  "Unknown option": "使えない項目です",
  "Not a condition": "条件として読めません",
  "Count Open Tasks": "残りのタスクを数える",
  "open tasks": "件のタスクが残っています",
};

const NOTE_OPTIONS = ["tag", "folder", "where", "columns", "sort", "limit", "view"];
const TASK_OPTIONS = ["tag", "folder", "where", "sort", "limit", "done"];
const CONDITION = /^(.+?)\s*(!=|>=|<=|=|>|<|~)\s*(.*)$/;

const items = (value) =>
  (Array.isArray(value) ? value : String(value ?? "").split(","))
    .map((item) => String(item).trim())
    .filter(Boolean);

const day = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");

/** `today`, `today+7` and `today-7` stand for dates. */
function readValue(text) {
  const match = /^today(?:\s*([+-])\s*(\d+))?$/.exec(text);
  if (!match) return text.replace(/^"(.*)"$/, "$1");
  const date = new Date();
  date.setDate(date.getDate() + Number(`${match[1] ?? "+"}${match[2] ?? 0}`));
  return day(date);
}

function field(note, name) {
  if (name === "modified") return day(new Date(note.modified));
  return ["title", "path", "folder", "tags"].includes(name) ? note[name] : note.properties[name];
}

const isNumber = (value) => value.trim() !== "" && Number.isFinite(Number(value));

function compare(a, b) {
  if (isNumber(a) && isNumber(b)) return Number(a) - Number(b);
  return a.localeCompare(b, undefined, { numeric: true });
}

/** `status = reading`, `due <= today`, `title ~ plan`; a name alone asks whether it is filled in. */
function readCondition(text) {
  const match = CONDITION.exec(text);
  if (!match) {
    const [, not, name] = /^(!?)(\S+)$/.exec(text) ?? [];
    if (!name) return null;
    return (note) => {
      const value = field(note, name);
      return (value === undefined || value === "" || value === false) === Boolean(not);
    };
  }
  const [, name, sign] = match;
  const wanted = readValue(match[3].trim());
  return (note) => {
    const value = field(note, name) ?? "";
    const some = (test) => (Array.isArray(value) ? value : [value]).some((one) => test(String(one)));
    if (sign === "~") return some((one) => one.toLowerCase().includes(wanted.toLowerCase()));
    if (sign === "=") return some((one) => one.toLowerCase() === wanted.toLowerCase());
    if (sign === "!=") return !some((one) => one.toLowerCase() === wanted.toLowerCase());
    if (value === "") return false;
    return some((one) => {
      const order = compare(one, wanted);
      return sign[0] === ">" ? order > 0 || (sign === ">=" && order === 0) : order < 0 || (sign === "<=" && order === 0);
    });
  };
}

export default {
  activate(nib) {
    const { ui } = nib;
    const t = (text) => (nib.language === "ja" ? (JA[text] ?? text) : text);

    /** Notes for the options of a block, or what is wrong with them. */
    async function query({ properties, path }, known) {
      const unknown = Object.keys(properties).find((name) => !known.includes(name));
      if (unknown) return { problem: `${t("Unknown option")}: ${unknown}` };
      const texts = items(properties.where);
      const conditions = texts.map(readCondition);
      const bad = conditions.indexOf(null);
      if (bad >= 0) return { problem: `${t("Not a condition")}: ${texts[bad]}` };

      const here = path?.split("/").slice(0, -1).join("/") ?? "";
      const folder = properties.folder === "this" ? here : properties.folder;
      const [sort = "modified", order] = String(properties.sort ?? "modified desc").split(/\s+/);
      const notes = await nib.notes.list({ tag: properties.tag, folder, sort, descending: order === "desc" });
      return {
        notes: notes.filter((note) => note.path !== path && conditions.every((fits) => fits(note))),
        limit: Number(properties.limit) || 200,
      };
    }

    function noteList(notes, columns) {
      if (notes.length === 0) return ui.text(t("No notes"));
      const open = (note) => () => nib.notes.open(note.path);
      if (columns.length === 0) {
        return ui.list(notes.map((note) => ui.row(note.title, { detail: note.folder, onTap: open(note) })));
      }
      return ui.table(
        [t("Note"), ...columns],
        notes.map((note) => ({
          cells: [note.title, ...columns.map((name) => field(note, name) ?? "")],
          onTap: open(note),
        })),
      );
    }

    function taskList(notes, wanted, limit) {
      let left = limit;
      const groups = notes.flatMap((note) => {
        const tasks = note.tasks.filter((task) => wanted === "all" || task.done === wanted).slice(0, left);
        left -= tasks.length;
        if (tasks.length === 0) return [];
        return ui.group(
          note.title,
          tasks.map((task) => ui.toggle(task.text, task.done, (done) => tick(note.path, task, done))),
        );
      });
      return groups.length > 0 ? ui.list(groups) : ui.text(t("Nothing to do"));
    }

    async function tick(path, task, done) {
      const lines = (await nib.notes.read(path)).split("\n");
      const line = lines[task.line - 1];
      // The note may have changed since the list was drawn
      if (!line?.includes(task.text)) return ui.toast(t("The note has changed"));
      lines[task.line - 1] = line.replace(/\[[ xX]\]/, done ? "[x]" : "[ ]");
      await nib.notes.write(path, lines.join("\n"));
    }

    nib.blocks.register({
      lang: "notes",
      async view(block) {
        const { notes, limit, problem } = await query(block, NOTE_OPTIONS);
        if (problem) return ui.text(problem);
        const { columns, view } = block.properties;
        return noteList(notes.slice(0, limit), view === "list" ? [] : items(columns ?? "modified"));
      },
    });

    nib.blocks.register({
      lang: "tasks",
      async view(block) {
        const { notes, limit, problem } = await query({ ...block, path: null }, TASK_OPTIONS);
        if (problem) return ui.text(problem);
        return taskList(notes, block.properties.done ?? false, limit);
      },
    });

    nib.containers.register({
      kind: "notes",
      title: t("Notes"),
      description: t("Notes as a table"),
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 4v16"/></svg>',
      settings: [
        { type: "text", key: "tag", label: t("Tag"), default: "" },
        { type: "list", key: "columns", label: t("Columns"), default: ["modified"], placeholder: t("Add property") },
      ],
      async view({ settings }) {
        const [tag, columns] = await Promise.all([settings.get("tag"), settings.get("columns")]);
        return noteList(await nib.notes.list({ tag, sort: "modified", descending: true, limit: 200 }), columns);
      },
    });

    nib.containers.register({
      kind: "tasks",
      title: t("Tasks"),
      description: t("Tasks of all notes"),
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h12M9 12h12M9 18h12"/><path d="M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"/></svg>',
      view: async () => taskList(await nib.notes.list({ sort: "modified", descending: true }), false, 200),
    });

    nib.commands.register({
      id: "count",
      title: t("Count Open Tasks"),
      async run() {
        const notes = await nib.notes.list();
        const open = notes.flatMap((note) => note.tasks).filter((task) => !task.done).length;
        ui.toast(nib.language === "ja" ? `${open}${t("open tasks")}` : `${open} open tasks`);
      },
    });
  },
};
