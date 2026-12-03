import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Cake, Clock, Pin, Plus, X } from "lucide-react";
import type { CalendarConflict, CalendarItem } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { HOUR_HEIGHT, layoutDay } from "../../utils/weekLayout.ts";
import {
  allDayItemsForDay,
  formatTimeRange,
  hourRangeForDay,
  localDayKey,
  timedItemsForDay,
} from "../../utils/myCalendar.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import { localeFor } from "../../i18n/languages.ts";

interface DayTimelineProps {
  date: Date;
  items: CalendarItem[];
  conflicts?: CalendarConflict[];
  lang: Language;
  t: Translations;
  onCreateAt?: (date: Date, hour: number) => void;
  onSelectItem: (item: CalendarItem) => void;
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
 * Day view with an hour grid, a live "now" line and side-by-side columns for
 * overlapping items. This is the primary screen of the product: a school day is
 * understood vertically, from the first lesson to the evening.
 */
export const DayTimeline: React.FC<DayTimelineProps> = ({
  date,
  items,
  conflicts = [],
  lang,
  t,
  onCreateAt,
  onSelectItem,
}) => {
  const locale = localeFor(lang);
  const allDay = allDayItemsForDay(items, date);
  const timed = timedItemsForDay(items, date);
  const { minHour, maxHour } = hourRangeForDay(items, date);
  const positioned = useMemo(
    () => layoutDay(timed, date, minHour, maxHour),
    [timed, date, minHour, maxHour]
  );
  const conflictSet = useMemo(() => conflictIds(conflicts), [conflicts]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => new Date());
  const isToday = localDayKey(date) === localDayKey(now);
  const bodyHeight = (maxHour - minHour + 1) * HOUR_HEIGHT;
  // On a touch screen a tap on empty grid means "scroll", not "create": the
  // floating button is the explicit way to add an event there.
  const tapToCreate = useMemo(() => {
    if (typeof window.matchMedia !== "function") return true;
    return window.matchMedia("(pointer: fine)").matches;
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const hour = Math.min(Math.max(now.getHours(), minHour), maxHour);
    node.scrollTop = Math.max(0, (hour - minHour - 1) * HOUR_HEIGHT);
    // Only on mount / when the visible window changes, not every minute.
  }, [minHour, maxHour]); // eslint-disable-line react-hooks/exhaustive-deps

  const nowTop = ((now.getHours() * 60 + now.getMinutes() - minHour * 60) / 60) * HOUR_HEIGHT;

  return (
    <section
      className="overflow-hidden rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
      data-testid="day-timeline"
      aria-label={t.day}
    >
      {allDay.length > 0 && (
        <div className="space-y-1.5 border-b border-zinc-200 bg-zinc-50/80 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
          {allDay.map((item) => {
            const color = eventColorOption(item.color);
            return (
              <button
                key={`${item.kind}-${item.id}`}
                type="button"
                onClick={() => onSelectItem(item)}
                data-testid="allday-item"
                className={`flex min-h-9 w-full items-center gap-2 rounded-lg border-l-[3px] px-2 py-1.5 text-left text-[11px] font-bold text-zinc-900 transition hover:brightness-95 dark:text-zinc-100 ${color.tint}`}
                style={{ borderLeftColor: color.hex }}
              >
                <Cake className="h-3 w-3 shrink-0 opacity-60" />
                <span className="truncate">{item.title}</span>
                <span className="ml-auto shrink-0 text-[9px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {t.all_day}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div ref={scrollRef} className="max-h-[68vh] overflow-y-auto overscroll-contain">
        <div className="relative grid grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[56px_minmax(0,1fr)]">
          <div className="sticky start-0 z-10 border-r border-zinc-200 bg-zinc-50/95 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/80">
            {Array.from({ length: maxHour - minHour + 1 }, (_, index) => minHour + index).map(
              (hour) => (
                <div
                  key={hour}
                  className="flex items-start justify-center pt-1 text-[10px] font-mono font-semibold tabular-nums text-zinc-500 dark:text-zinc-400"
                  style={{ height: HOUR_HEIGHT }}
                >
                  {String(hour).padStart(2, "0")}:00
                </div>
              )
            )}
          </div>

          <div
            className="relative"
            style={{ height: bodyHeight }}
            onClick={(event) => {
              if (!onCreateAt || !tapToCreate) return;
              if ((event.target as HTMLElement).closest("button")) return;
              const rect = event.currentTarget.getBoundingClientRect();
              const offset = event.clientY - rect.top;
              const hour = Math.min(maxHour, minHour + Math.floor(offset / HOUR_HEIGHT));
              onCreateAt(date, hour);
            }}
          >
            {Array.from({ length: maxHour - minHour + 1 }, (_, index) => minHour + index).map(
              (hour) => (
                <div
                  key={`line-${hour}`}
                  className={`pointer-events-none absolute inset-x-0 border-t ${
                    hour === minHour
                      ? "border-transparent"
                      : "border-zinc-200/80 dark:border-zinc-800"
                  }`}
                  style={{ top: (hour - minHour) * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                />
              )
            )}

            {isToday && nowTop >= 0 && nowTop <= bodyHeight && (
              <div
                className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-red-500 shadow-[0_0_10px_rgba(239,68,68,0.45)]"
                style={{ top: nowTop }}
                aria-hidden="true"
              >
                <span className="absolute -start-1 -top-1.5 h-2.5 w-2.5 rounded-full bg-red-500" />
              </div>
            )}

            {positioned.map(({ ev, top, height, lane, lanes }) => {
              const color = eventColorOption(ev.color);
              const key = `${ev.kind}:${ev.id}`;
              const hasConflict = conflictSet.has(key);
              const width = 100 / lanes;
              const time = formatTimeRange(ev, locale);
              return (
                <button
                  key={key}
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelectItem(ev);
                  }}
                  data-testid="day-item"
                  data-item-id={ev.id}
                  className={`absolute z-10 overflow-hidden rounded-lg border-y border-r border-l-[3px] px-1.5 py-1 text-left text-[11px] font-semibold text-zinc-900 shadow-sm transition hover:z-30 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/40 dark:text-zinc-100 sm:px-2 ${
                    color.tint
                  } ${hasConflict ? "ring-1 ring-amber-500/70" : ""} ${
                    ev.hidden ? "opacity-45" : ""
                  }`}
                  style={{
                    top,
                    height,
                    insetInlineStart: `calc(${lane * width}% + 2px)`,
                    width: `calc(${width}% - 4px)`,
                    borderLeftColor: color.hex,
                  }}
                  title={`${ev.title}${time ? ` · ${time}` : ""}`}
                >
                  <span className="flex items-start gap-1">
                    {ev.pinned && <Pin className="mt-0.5 h-3 w-3 shrink-0 fill-current opacity-70" />}
                    {hasConflict && (
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600 dark:text-amber-400" />
                    )}
                    <span className="line-clamp-2 leading-tight">{ev.title}</span>
                  </span>
                  {height >= 34 && time && (
                    <span className="mt-0.5 block truncate text-[9px] font-semibold tabular-nums opacity-70">
                      {time}
                    </span>
                  )}
                  {height >= 52 && ev.source_name && (
                    <span className="block truncate text-[9px] font-bold uppercase tracking-wide opacity-60">
                      {ev.source_name}
                    </span>
                  )}
                  {ev.my_rsvp === "not_going" && height >= 52 && (
                    <span className="mt-0.5 inline-flex items-center gap-0.5 text-[9px] font-bold text-rose-700 dark:text-rose-300">
                      <X className="h-2.5 w-2.5" />
                      {t.not_going}
                    </span>
                  )}
                </button>
              );
            })}

            {onCreateAt && (
              <button
                type="button"
                onClick={() => onCreateAt(date, Math.min(maxHour, Math.max(minHour, now.getHours())))}
                className="absolute bottom-3 end-3 z-20 inline-flex h-10 items-center gap-1.5 rounded-full bg-zinc-900 px-3 text-[11px] font-bold text-white shadow-lg transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 sm:hidden"
                aria-label={t.add_personal_event}
              >
                <Plus className="h-3.5 w-3.5" />
                {t.add_personal_event}
              </button>
            )}
          </div>
        </div>
      </div>

      {timed.length === 0 && allDay.length === 0 && (
        <div className="flex flex-col items-center gap-1 border-t border-zinc-200 px-4 py-6 text-center dark:border-zinc-800">
          <Clock className="h-5 w-5 text-zinc-300 dark:text-zinc-600" />
          <p className="text-xs font-bold text-zinc-700 dark:text-zinc-200">{t.no_events_day}</p>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t.no_events_day_hint}</p>
        </div>
      )}
    </section>
  );
};
