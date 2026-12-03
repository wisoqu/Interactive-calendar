import React, { useMemo } from "react";
import { AlertTriangle, Pin } from "lucide-react";
import type { CalendarConflict, CalendarItem } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import {
  formatTimeRange,
  allDayItemsForDay,
  localDayKey,
  sortForDay,
  timedItemsForDay,
} from "../../utils/myCalendar.ts";
import { eventColorOption } from "../../utils/eventColors.ts";

interface WeekTimelineProps {
  weekDays: Date[];
  items: CalendarItem[];
  conflicts?: CalendarConflict[];
  lang: Language;
  t: Translations;
  onSelectItem: (item: CalendarItem) => void;
  onOpenDay: (date: Date) => void;
}

/**
 * Week view: seven compact columns. On a phone the columns scroll horizontally
 * with scroll-snap instead of shrinking into unreadable slivers, and tapping a
 * column header opens the full day grid.
 */
export const WeekTimeline: React.FC<WeekTimelineProps> = ({
  weekDays,
  items,
  conflicts = [],
  lang,
  t,
  onSelectItem,
  onOpenDay,
}) => {
  const locale = localeFor(lang);
  const todayKey = localDayKey(new Date());
  const conflictSet = useMemo(() => {
    const set = new Set<string>();
    for (const conflict of conflicts) {
      set.add(`${conflict.first.kind}:${conflict.first.id}`);
      set.add(`${conflict.second.kind}:${conflict.second.id}`);
    }
    return set;
  }, [conflicts]);

  const columns = weekDays.map((day) => {
    const timed = sortForDay(timedItemsForDay(items, day));
    const allDay = allDayItemsForDay(items, day);
    return { day, timed, allDay };
  });

  return (
    <section
      className="rounded-[24px] border border-zinc-200 bg-white p-2 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
      data-testid="week-timeline"
      aria-label={t.week}
    >
      <div className="no-scrollbar flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1 md:grid md:grid-cols-7 md:overflow-visible">
        {columns.map(({ day, timed, allDay }) => {
          const key = localDayKey(day);
          const isToday = key === todayKey;
          return (
            <div
              key={key}
              data-testid="week-column"
              className={`flex min-w-[132px] snap-start flex-col rounded-2xl border p-2 md:min-w-0 ${
                isToday
                  ? "border-zinc-900/20 bg-zinc-50 dark:border-zinc-100/20 dark:bg-zinc-800/50"
                  : "border-zinc-100 dark:border-zinc-800"
              }`}
            >
              <button
                type="button"
                onClick={() => onOpenDay(day)}
                className="mb-2 flex min-h-11 items-center justify-between rounded-xl px-1 text-left transition hover:bg-zinc-100 dark:hover:bg-zinc-800"
                title={t.day}
              >
                <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {day.toLocaleDateString(locale, { weekday: "short" })}
                </span>
                <span
                  className={`flex h-6 min-w-6 items-center justify-center rounded-full text-xs font-extrabold tabular-nums ${
                    isToday
                      ? "bg-zinc-900 px-1 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-800 dark:text-zinc-200"
                  }`}
                >
                  {day.getDate()}
                </span>
              </button>

              {allDay.map((item) => (
                <button
                  key={`allday-${item.kind}-${item.id}`}
                  type="button"
                  onClick={() => onSelectItem(item)}
                  className={`mb-1 min-h-8 truncate rounded-md px-1.5 py-1 text-left text-[10px] font-bold text-zinc-800 dark:text-zinc-100 ${eventColorOption(item.color).tint}`}
                >
                  {item.title}
                </button>
              ))}

              <div className="flex flex-col gap-1">
                {timed.slice(0, 4).map((item) => {
                  const color = eventColorOption(item.color);
                  const hasConflict = conflictSet.has(`${item.kind}:${item.id}`);
                  return (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      onClick={() => onSelectItem(item)}
                      data-testid="week-item"
                      className={`flex min-h-9 flex-col rounded-md border-l-[3px] px-1.5 py-1 text-left transition hover:brightness-95 ${color.tint} ${
                        item.hidden ? "opacity-45" : ""
                      }`}
                      style={{ borderLeftColor: color.hex }}
                    >
                      <span className="flex items-start gap-1 text-[10px] font-bold leading-tight text-zinc-900 dark:text-zinc-100">
                        {item.pinned && <Pin className="mt-0.5 h-2.5 w-2.5 shrink-0 fill-current opacity-70" />}
                        {hasConflict && (
                          <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0 text-amber-600 dark:text-amber-400" />
                        )}
                        <span className="line-clamp-2">{item.title}</span>
                      </span>
                      <span className="text-[9px] font-semibold tabular-nums text-zinc-600 dark:text-zinc-300">
                        {formatTimeRange(item, locale)}
                      </span>
                    </button>
                  );
                })}
                {timed.length > 4 && (
                  <button
                    type="button"
                    onClick={() => onOpenDay(day)}
                    className="rounded-md px-1 py-0.5 text-left text-[10px] font-bold text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  >
                    +{timed.length - 4}
                  </button>
                )}
                {timed.length === 0 && allDay.length === 0 && (
                  <span className="px-1 text-[10px] font-semibold text-zinc-300 dark:text-zinc-600">
                    —
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
