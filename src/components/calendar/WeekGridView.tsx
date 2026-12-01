import React, { useEffect, useMemo, useRef, useState } from "react";
import { Cake } from "lucide-react";
import type { BirthdayOccurrence, CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import {
  formatLocalDatePart,
  getEventsForDate,
  getWeekHourSlots,
  isTodayDate,
} from "../../utils/calendarDate.ts";
import { HOUR_HEIGHT, layoutDay } from "../../utils/weekLayout.ts";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";

interface WeekGridViewProps {
  weekDays: Date[];
  events: CalendarEvent[];
  birthdays?: BirthdayOccurrence[];
  canManage: boolean;
  lang: Language;
  t: Translations;
  onCreateForDateHour: (date: Date, hour: number) => void;
  onSelectEvent: (ev: CalendarEvent) => void;
}

function formatDuration(minutes: number, t: Translations): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours > 0 && rest > 0) return t.duration_hm.replace("{h}", String(hours)).replace("{m}", String(rest));
  if (hours > 0) return t.duration_h.replace("{h}", String(hours));
  return t.duration_m.replace("{m}", String(rest));
}

export const WeekGridView: React.FC<WeekGridViewProps> = ({
  weekDays,
  events,
  birthdays = [],
  canManage,
  lang,
  t,
  onCreateForDateHour,
  onSelectEvent,
}) => {
  const hourSlots = getWeekHourSlots(weekDays, events);
  const minHour = hourSlots[0] ?? 8;
  const maxHour = hourSlots[hourSlots.length - 1] ?? 22;
  const locale = localeFor(lang);
  const birthdaysByDate = new Map<string, BirthdayOccurrence[]>();
  for (const birthday of birthdays) {
    const key = birthday.date_at;
    birthdaysByDate.set(key, [...(birthdaysByDate.get(key) || []), birthday]);
  }
  const bodyHeight = (maxHour - minHour + 1) * HOUR_HEIGHT;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Keep the current hour in view on first render instead of starting at 08:00.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const hour = Math.min(Math.max(now.getHours(), minHour), maxHour);
    node.scrollTop = Math.max(0, (hour - minHour - 1) * HOUR_HEIGHT);
  }, [minHour, maxHour]); // eslint-disable-line react-hooks/exhaustive-deps

  const layouts = useMemo(
    () =>
      weekDays.map((day) =>
        layoutDay(getEventsForDate(events, day), day, minHour, maxHour)
      ),
    [weekDays, events, minHour, maxHour]
  );

  return (
    <div className="overflow-hidden rounded-[28px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
      <div className="min-w-[760px]">
        <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-zinc-200 bg-gradient-to-b from-zinc-50 to-zinc-100/70 dark:border-zinc-700 dark:from-zinc-800 dark:to-zinc-800/60">
          <div className="flex items-center justify-center border-r border-zinc-200 py-2.5 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
            {t.time}
          </div>
          {weekDays.map((day) => {
            const today = isTodayDate(day);
            const dayBirthdays = birthdaysByDate.get(formatLocalDatePart(day)) || [];
            return (
              <div
                key={day.toISOString()}
                className={`border-r border-zinc-200 py-2 text-center last:border-r-0 dark:border-zinc-700 ${
                  today
                    ? "bg-gradient-to-b from-amber-100/80 to-amber-50/40 dark:from-amber-950/30 dark:to-zinc-800/40"
                    : ""
                }`}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  {day.toLocaleDateString(locale, { weekday: "short" })}
                </div>
                <div
                  className={`mt-0.5 text-sm font-extrabold tabular-nums ${
                    today
                      ? "mx-auto flex h-6 w-6 items-center justify-center rounded-full bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-900 dark:text-zinc-100"
                  }`}
                >
                  {day.getDate()}
                </div>
                {dayBirthdays.length > 0 && (
                  <div className="mt-1 flex items-center justify-center gap-0.5 px-1 text-rose-600 dark:text-rose-300">
                    <Cake className="h-3 w-3" />
                    <span className="max-w-full truncate text-[9px] font-bold">
                      {dayBirthdays.map((birthday) => birthday.display_name).join(", ")}
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div ref={scrollRef} className="max-h-[70vh] overflow-y-auto">
          <div className="relative grid grid-cols-[56px_repeat(7,minmax(0,1fr))]">
            {/* Hour gutter + horizontal rules */}
            <div className="sticky start-0 z-10 border-r border-zinc-200 bg-zinc-50/90 backdrop-blur dark:border-zinc-700 dark:bg-zinc-950/80">
              {hourSlots.map((hour) => (
                <div
                  key={hour}
                  className="flex items-start justify-center pt-1 text-[10px] font-mono font-semibold tabular-nums text-zinc-500 dark:text-zinc-400"
                  style={{ height: HOUR_HEIGHT }}
                >
                  {hour < 10 ? `0${hour}:00` : `${hour}:00`}
                </div>
              ))}
            </div>

            {weekDays.map((day, dayIndex) => {
              const today = isTodayDate(day);
              const positioned = layouts[dayIndex];
              const nowTop =
                ((now.getHours() * 60 + now.getMinutes() - minHour * 60) / 60) * HOUR_HEIGHT;
              return (
                <div
                  key={`body-${day.toISOString()}`}
                  className={`relative border-r border-zinc-200 last:border-r-0 dark:border-zinc-800 ${
                    today
                      ? "bg-gradient-to-b from-amber-50/70 via-amber-50/30 to-transparent dark:from-amber-950/15 dark:via-zinc-800/30 dark:to-transparent"
                      : ""
                  }`}
                  style={{ height: bodyHeight }}
                  onClick={(event) => {
                    if (!canManage) return;
                    if ((event.target as HTMLElement).closest("button")) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const offset = event.clientY - rect.top;
                    const hour = Math.min(
                      maxHour,
                      minHour + Math.floor(offset / HOUR_HEIGHT)
                    );
                    onCreateForDateHour(day, hour);
                  }}
                >
                  {hourSlots.map((hour) => (
                    <div
                      key={hour}
                      className={`absolute inset-x-0 border-t ${
                        hour === minHour
                          ? "border-transparent"
                          : "border-zinc-200/80 dark:border-zinc-800"
                      }`}
                      style={{ top: (hour - minHour) * HOUR_HEIGHT, height: HOUR_HEIGHT }}
                    />
                  ))}

                  {today && nowTop >= 0 && nowTop <= bodyHeight && (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-red-500 shadow-[0_0_10px_rgba(239,68,68,0.55)]"
                      style={{ top: nowTop }}
                      aria-hidden="true"
                    >
                      <span className="absolute -start-1 -top-1.5 h-2.5 w-2.5 rounded-full bg-red-500" />
                    </div>
                  )}

                  {positioned.map(({ ev, top, height, lane, lanes, startsHere, endsHere }) => {
                    const colorStyle = eventColorOption(ev.color);
                    const start = new Date(ev.starts_at);
                    const end = new Date(ev.ends_at);
                    const duration = Math.max(
                      1,
                      Math.round((end.getTime() - start.getTime()) / 60_000)
                    );
                    const time = `${start.toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}–${end.toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}`;
                    const width = 100 / lanes;
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onSelectEvent(ev);
                        }}
                        className={`absolute z-10 overflow-hidden rounded-lg border-y border-r border-l-[3px] border-zinc-300 px-1.5 py-1 text-left text-[11px] font-semibold text-zinc-900 shadow-sm transition hover:z-30 hover:shadow-md hover:brightness-95 dark:border-zinc-600 dark:text-zinc-100 ${colorStyle.tint}`}
                        style={{
                          top,
                          height,
                          left: `calc(${lane * width}% + 2px)`,
                          width: `calc(${width}% - 4px)`,
                          borderLeftColor: colorStyle.hex,
                        }}
                        title={`${ev.title} (${time})`}
                      >
                        <span className="block truncate leading-tight">{ev.title}</span>
                        {height >= 36 && (
                          <span className="mt-0.5 block truncate font-mono text-[9px] font-medium tabular-nums text-zinc-600 dark:text-zinc-300">
                            {startsHere ? time : `→ ${time}`}
                            {endsHere ? "" : " →"}
                          </span>
                        )}
                        {height >= 58 && (
                          <span className="mt-0.5 block truncate text-[9px] font-medium text-zinc-500 dark:text-zinc-400">
                            {formatDuration(duration, t)}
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
  );
};
