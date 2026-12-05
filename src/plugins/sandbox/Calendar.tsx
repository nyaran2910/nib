import { ChevronLeft, ChevronRight } from "lucide-solid";
import { For, createEffect, createMemo, createSignal, on } from "solid-js";
import { language, t } from "../../i18n";

const MAX_DOTS = 3;
const DAY = /^(\d{4})-(\d{2})-(\d{2})/;

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const readDay = (value: unknown): Date | null => {
  const match = DAY.exec(String(value));
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
};
const firstOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1);

/** 0 is Sunday. Where a week starts depends on the region, not on the language of the interface. */
function weekStart(): number {
  type Week = { firstDay: number };
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
    getWeekInfo?: () => Week;
    weekInfo?: Week;
  };
  return (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7;
}

const dots = (mark: unknown): number => {
  const count = Array.isArray(mark) ? mark.length : Number(mark);
  return Math.min(MAX_DOTS, Math.max(0, Math.floor(count || 0)));
};

/** A month to look through. It turns the pages itself; the plugin gives the marks and hears of taps. */
export function Calendar(props: {
  marks: Record<string, unknown>;
  selected: unknown;
  onSelect: (day: string) => void;
}) {
  let grid: HTMLDivElement | undefined;
  const [month, setMonth] = createSignal(firstOf(readDay(props.selected) ?? new Date()));
  createEffect(
    on(
      () => String(props.selected),
      (selected) => {
        const day = readDay(selected);
        if (day) setMonth(firstOf(day));
      },
      { defer: true },
    ),
  );
  const turn = (by: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + by, 1));
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(language(), options);

  const days = createMemo(() => {
    const first = month();
    const lead = (first.getDay() - weekStart() + 7) % 7;
    const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    return Array.from(
      { length: Math.ceil((lead + length) / 7) * 7 },
      (_, at) => new Date(first.getFullYear(), first.getMonth(), at - lead + 1),
    );
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    const from = readDay((event.target as HTMLElement).dataset.day);
    if (!step || !from) return;
    event.preventDefault();
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + step);
    setMonth(firstOf(to));
    grid?.querySelector<HTMLElement>(`[data-day="${dayOf(to)}"]`)?.focus();
  };

  return (
    <div class="nib-calendar">
      <div class="nib-calendar-head">
        <span aria-live="polite">{format({ year: "numeric", month: "long" }).format(month())}</span>
        <button type="button" onClick={() => setMonth(firstOf(new Date()))}>
          {t("Today")}
        </button>
        <button type="button" aria-label={t("Previous Month")} onClick={() => turn(-1)}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" aria-label={t("Next Month")} onClick={() => turn(1)}>
          <ChevronRight size={16} />
        </button>
      </div>
      <div class="nib-calendar-grid" ref={grid} onKeyDown={onKeyDown}>
        <For each={days().slice(0, 7)}>
          {(day) => <span class="nib-calendar-weekday">{format({ weekday: "narrow" }).format(day)}</span>}
        </For>
        <For each={days()}>
          {(date) => {
            const day = dayOf(date);
            return (
              <button
                type="button"
                class="nib-calendar-day"
                data-day={day}
                classList={{
                  "is-outside": date.getMonth() !== month().getMonth(),
                  "is-today": day === dayOf(new Date()),
                }}
                aria-label={format({ dateStyle: "long" }).format(date)}
                aria-pressed={props.selected === day}
                onClick={() => props.onSelect(day)}
              >
                <span>{date.getDate()}</span>
                <span class="nib-calendar-dots">
                  <For each={Array.from({ length: dots(props.marks[day]) })}>{() => <i />}</For>
                </span>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}
