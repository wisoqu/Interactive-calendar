import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Pin, Plus } from "lucide-react";
import type { CalendarConflict, CalendarItem } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { HOUR_HEIGHT, layoutDay } from "../../utils/weekLayout.ts";
import {
  allDayItemsForDay,
  formatTimeRange,
  hourRangeForDay,
  localDayKey,
  timedItemsForDay,
  formatDayTitle,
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
  onCreateAt?: (date: Date, hour: number) => void;
}

function conflictIds(conflicts: CalendarConflict[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const conflict of conflicts ?? []) {
    set.add(`${conflict.first.kind}:${conflict.first.id}`);
    set.add(`${conflict.second.kind}:${conflict.second.id}`);
  }
  return set;
}

/**
 * Week view with the same hour geometry as the day view: one time gutter, seven
 * day columns, all-day items above the grid. On a phone the grid keeps readable
 * column widths and scrolls horizontally with the gutter pinned, because a
 * seven-column sliver chart is useless and hiding the hours loses the point of
 * the week view.
 */
export const WeekTimeline: React.FC<WeekTimelineProps> = ({
  weekDays,
  items,
  conflicts = [],
  lang,
  t,
  onSelectItem,
  onOpenDay,
  onCreateAt,
}) => {
  const locale = localeFor(lang);
  const todayKey = localDayKey(new Date());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const tapToCreate = useMemo(() => {
    if (typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(pointer: fine)").matches;
  }, []);

  const conflictSet = useMemo(() => conflictIds(conflicts), [conflicts]);

  const columns = useMemo(
    () =>
      weekDays.map((day) => ({
        day,
        allDay: allDayItemsForDay(items, day),
        timed: timedItemsForDay(items, day),
        range: hourRangeForDay(items, day),
      })),
    [weekDays, items]
  );

  const minHour = Math.min(...columns.map((column) => column.range.minHour));
  const maxHour = Math.max(...columns.map((column) => column.range.maxHour));
  const bodyHeight = (maxHour - minHour + 1) * HOUR_HEIGHT;
  const hasAllDay = columns.some((column) => column.allDay.length > 0);
  const todayIndex = columns.findIndex((column) => localDayKey(column.day) === todayKey);
  const nowTop = ((now.getHours() * 60 + now.getMinutes() - minHour * 60) / 60) * HOUR_HEIGHT;

  // Keep «now» in view on first render, like the day grid.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const hour = Math.min(Math.max(now.getHours(), minHour), maxHour);
    node.scrollTop = Math.max(0, (hour - minHour - 1) * HOUR_HEIGHT);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minHour, maxHour]);

  const gridTemplate = "grid-cols-[40px_repeat(7,minmax(96px,1fr))] sm:grid-cols-[48px_repeat(7,minmax(88px,1fr))]";

  return (
    <section
      className="overflow-hidden rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
      data-testid="week-timeline"
      aria-label={t.week}
    >
      <div className="no-scrollbar overflow-x-auto overscroll-x-contain">
        <div className="min-w-[724px] sm:min-w-[700px]">
          {/* Day headers */}
          <div className={`grid ${gridTemplate} border-b border-zinc-200 dark:border-zinc-800`}>
            <div className="sticky start-0 z-20 bg-white dark:bg-zinc-900" aria-hidden="true" />
            {columns.map(({ day }) => {
              const key = localDayKey(day);
              const isToday = key === todayKey;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onOpenDay(day)}
                  className={`flex min-h-11 flex-col items-center justify-center gap-0.5 border-s border-zinc-100 px-1 py-1.5 text-center transition hover:bg-zinc-100 dark:border-zinc-800 dark:hover:bg-zinc-800 ${
                    isToday ? "bg-zinc-50 dark:bg-zinc-800/60" : ""
                  }`}
                  title={formatDayTitle(day, lang)}
                >
                  <span className="text-[9px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    {day.toLocaleDateString(locale, { weekday: "short" })}
                  </span>
                  <span
                    className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[11px] font-extrabold tabular-nums ${
                      isToday
                        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                        : "text-zinc-800 dark:text-zinc-200"
                    }`}
                  >
                    {day.getDate()}
                  </span>
                </button>
              );
            })}
          </div>

          {/* All-day strip */}
          {hasAllDay && (
            <div className={`grid ${gridTemplate} border-b border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-950/30`}>
              <div className="sticky start-0 z-20 flex items-start justify-center bg-zinc-50 pt-1 text-[8px] font-bold uppercase text-zinc-400 dark:bg-zinc-950/30 dark:text-zinc-500">
                {t.all_day}
              </div>
              {columns.map(({ day, allDay }) => (
                <div key={`allday-${localDayKey(day)}`} className="min-w-0 space-y-1 border-s border-zinc-100 p-1 dark:border-zinc-800">
                  {allDay.map((item) => {
                    const color = eventColorOption(item.color);
                    return (
                      <button
                        key={`allday-${item.kind}-${item.id}`}
                        type="button"
                        onClick={() => onSelectItem(item)}
                        className={`block min-h-7 w-full truncate rounded-md border-l-[3px] px-1.5 py-1 text-left text-[10px] font-bold text-zinc-900 dark:text-zinc-100 ${color.tint}`}
                        style={{ borderLeftColor: color.hex }}
                      >
                        {item.title}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          )}

          {/* Hour grid */}
          <div ref={scrollRef} className="max-h-[68vh] overflow-y-auto overscroll-contain">
            <div className={`grid ${gridTemplate}`}>
              <div className="sticky start-0 z-20 bg-zinc-50/95 backdrop-blur dark:bg-zinc-950/80">
                {Array.from({ length: maxHour - minHour + 1 }, (_, index) => minHour + index).map(
                  (hour) => (
                    <div
                      key={hour}
                      className="flex items-start justify-center pt-1 font-mono text-[9px] font-semibold tabular-nums text-zinc-500 dark:text-zinc-400"
                      style={{ height: HOUR_HEIGHT }}
                    >
                      {String(hour).padStart(2, "0")}
                    </div>
                  )
                )}
              </div>

              {columns.map(({ day, timed }, columnIndex) => {
                const isToday = localDayKey(day) === todayKey;
                const positioned = layoutDay(timed, day, minHour, maxHour);
                return (
                  <div
                    key={`column-${localDayKey(day)}`}
                    data-testid="week-column"
                    className={`relative border-s border-zinc-100 dark:border-zinc-800 ${
                      isToday ? "bg-zinc-50/60 dark:bg-zinc-800/20" : ""
                    }`}
                    style={{ height: bodyHeight }}
                    onClick={(event) => {
                      if (!onCreateAt || !tapToCreate) return;
                      if ((event.target as HTMLElement).closest("button")) return;
                      const rect = event.currentTarget.getBoundingClientRect();
                      const offset = event.clientY - rect.top;
                      const hour = Math.min(maxHour, minHour + Math.floor(offset / HOUR_HEIGHT));
                      onCreateAt(day, hour);
                    }}
                  >
                    {Array.from({ length: maxHour - minHour + 1 }, (_, index) => minHour + index).map(
                      (hour) => (
                        <div
                          key={`line-${hour}`}
                          className={`pointer-events-none absolute inset-x-0 border-t ${
                            hour === minHour
                              ? "border-transparent"
                              : "border-zinc-200/70 dark:border-zinc-800"
                          }`}
                          style={{ top: (hour - minHour) * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                        />
                      )
                    )}

                    {isToday && nowTop >= 0 && nowTop <= bodyHeight && (
                      <div
                        className="pointer-events-none absolute inset-x-0 z-30 border-t-2 border-red-500"
                        style={{ top: nowTop }}
                        aria-hidden="true"
                      >
                        <span className="absolute -start-1 -top-1 h-2 w-2 rounded-full bg-red-500" />
                      </div>
                    )}

                    {positioned.map(({ ev, top, height, lane, lanes }) => {
                      const color = eventColorOption(ev.color);
                      const hasConflict = conflictSet.has(`${ev.kind}:${ev.id}`);
                      const width = 100 / lanes;
                      const time = formatTimeRange(ev, locale);
                      return (
                        <button
                          key={`${ev.kind}:${ev.id}`}
                          type="button"
                          data-testid="week-item"
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectItem(ev);
                          }}
                          className={`absolute z-10 overflow-hidden rounded-md border-y border-r border-l-[3px] px-1 py-0.5 text-left text-[10px] font-semibold text-zinc-900 shadow-sm transition hover:z-30 hover:shadow-md ${color.tint} ${
                            hasConflict ? "ring-1 ring-amber-500/70" : ""
                          } ${ev.hidden ? "opacity-45" : ""}`}
                          style={{
                            top,
                            height,
                            insetInlineStart: `calc(${lane * width}% + 1px)`,
                            width: `calc(${width}% - 2px)`,
                            borderLeftColor: color.hex,
                          }}
                          title={`${ev.title}${time ? ` · ${time}` : ""}`}
                        >
                          <span className="flex items-start gap-0.5">
                            {ev.pinned && <Pin className="mt-0.5 h-2.5 w-2.5 shrink-0 fill-current opacity-70" />}
                            {hasConflict && (
                              <AlertTriangle className="mt-0.5 h-2.5 w-2.5 shrink-0 text-amber-600 dark:text-amber-400" />
                            )}
                            <span className="line-clamp-2 leading-tight">{ev.title}</span>
                          </span>
                          {height >= 30 && time && (
                            <span className="mt-0.5 block truncate font-mono text-[8px] tabular-nums opacity-70">
                              {time}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {onCreateAt && (
        <button
          type="button"
          onClick={() => onCreateAt(weekDays[Math.max(0, todayIndex)] ?? weekDays[0], new Date().getHours())}
          className="fixed bottom-5 end-5 z-30 inline-flex h-11 items-center gap-1.5 rounded-full bg-zinc-900 px-3.5 text-[11px] font-bold text-white shadow-lg transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 sm:hidden"
          aria-label={t.add_personal_event}
        >
          <Plus className="h-4 w-4" />
          {t.add_personal_event}
        </button>
      )}
    </section>
  );
};
