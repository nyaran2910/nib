// Daily notes (named like 2026-12-05) and notes with a date, on a calendar. A ```calendar block shows
// the same inside a note, for example only for the notes with a tag.
const JA = {
  Calendar: "カレンダー",
  "Daily notes and notes with a date": "デイリーノートと日付のあるノート",
  "Folder for daily notes": "デイリーノートのフォルダ",
  "Property with the date": "日付のプロパティ",
  "Open Today’s Note": "今日のノートを開く",
  "New daily note": "デイリーノートを作る",
};
const DAY = /^\d{4}-\d{2}-\d{2}/;

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};

export default {
  activate(nib) {
    const { ui } = nib;
    const t = (text) => (nib.language === "ja" ? (JA[text] ?? text) : text);
    const settings = nib.containers.settings("month");
    const options = async () => {
      const [folder, property] = await Promise.all([settings.get("folder"), settings.get("property")]);
      return { folder, property };
    };

    const pathOf = (day, folder) => [folder.replace(/^\/+|\/+$/g, ""), `${day}.md`].filter(Boolean).join("/");

    async function openDay(day, folder) {
      const path = pathOf(day, folder);
      const exists = (await nib.notes.list()).some((note) => note.path === path);
      if (!exists) await nib.notes.create(path);
      await nib.notes.open(path);
    }

    async function draw({ state, refresh }, { tag, folder, property }) {
      const days = {};
      for (const note of await nib.notes.list({ tag, sort: "title" })) {
        const named = DAY.exec(note.title)?.[0];
        const dated = [note.properties[property]].flat().map((value) => DAY.exec(value)?.[0]);
        for (const day of new Set([named, ...dated])) if (day) (days[day] ??= []).push(note);
      }
      const selected = (state.day ??= today());
      const notes = days[selected] ?? [];
      const daily = pathOf(selected, folder);
      return ui.list([
        ui.calendar({
          marks: Object.fromEntries(Object.entries(days).map(([day, found]) => [day, found.length])),
          selected,
          onSelect: (day) => {
            state.day = day;
            refresh();
          },
        }),
        ...notes.map((note) =>
          ui.row(note.title, { detail: note.folder, onTap: () => nib.notes.open(note.path) }),
        ),
        !tag &&
          !notes.some((note) => note.path === daily) &&
          ui.button(t("New daily note"), () => openDay(selected, folder)),
      ]);
    }

    nib.containers.register({
      kind: "month",
      title: t("Calendar"),
      description: t("Daily notes and notes with a date"),
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 10h18M8 2v4M16 2v4"/></svg>',
      settings: [
        { type: "text", key: "folder", label: t("Folder for daily notes"), default: "Daily" },
        { type: "text", key: "property", label: t("Property with the date"), default: "date" },
      ],
      view: async (context) => draw(context, await options()),
    });

    nib.blocks.register({
      lang: "calendar",
      view: async (block) => draw(block, { ...(await options()), ...block.properties }),
    });

    nib.commands.register({
      id: "today",
      title: t("Open Today’s Note"),
      run: async () => openDay(today(), (await options()).folder),
    });
  },
};
