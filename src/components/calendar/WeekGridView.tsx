import React, { useEffect, useMemo, useRef, useState } from "react";
import { Cake, Plus } from "lucide-react";
import type { BirthdayOccurrence, CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import {
  formatLocalDatePart,
  getEventsForDate,
  getWeekHourSlots,
  isTodayDate,
} from "../../utils/calendarDate.ts";
import {
  HOUR_HEIGHT,
  hourHeightVars,
  hourSpan,
  layoutDay,
  printHourHeightVars,
} from "../../utils/weekLayout.ts";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import { useIsMobile } from "../../hooks/useIsMobile.ts";
import { swipeDirection } from "../../utils/swipe.ts";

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

  // All-day items have no hour slot: they live in the band above the grid.
  const allDayFor = (day: Date) =>
    getEventsForDate(events, day).filter((event) => Boolean(event.all_day));
  const layouts = useMemo(
    () =>
      weekDays.map((day) =>
        layoutDay(
          getEventsForDate(events, day).filter((event) => !event.all_day),
          day,
          minHour,
          maxHour
        )
      ),
    [weekDays, events, minHour, maxHour]
  );
  const isMobile = useIsMobile();

  return (
    <>
      {isMobile && (
        <div className="print:hidden">
          <MobileWeekGrid
            weekDays={weekDays}
            events={events}
            birthdays={birthdays}
            canManage={canManage}
            lang={lang}
            t={t}
            onCreateForDateHour={onCreateForDateHour}
            onSelectEvent={onSelectEvent}
          />
        </div>
      )}
      <div className={isMobile ? "hidden print:block" : undefined}>
        <div
          id="week-grid"
          className="overflow-hidden rounded-[28px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
          style={
            {
              ...hourHeightVars,
              // The printed week keeps all its hours on the one landscape sheet.
              ...printHourHeightVars(maxHour - minHour + 1, 36, 56),
            } as React.CSSProperties
          }
        >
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
                    ? "bg-gradient-to-b from-zinc-100/80 to-zinc-100/40 dark:from-zinc-900/30 dark:to-zinc-800/40"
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

        {weekDays.some((day) => allDayFor(day).length > 0) && (
          <div
            id="week-grid-all-day"
            className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-zinc-200 bg-amber-50/60 dark:border-zinc-700 dark:bg-amber-950/20"
          >
            <div className="flex items-center justify-center border-r border-zinc-200 px-1 py-1.5 text-center text-[9px] font-bold uppercase tracking-wide text-amber-700 dark:border-zinc-700 dark:text-amber-300">
              {t.all_day}
            </div>
            {weekDays.map((day) => (
              <div
                key={`allday-${day.toISOString()}`}
                className="space-y-1 border-r border-zinc-200 p-1 last:border-r-0 dark:border-zinc-700"
              >
                {allDayFor(day).map((event) => {
                  const color = eventColorOption(event.color);
                  return (
                    <button
                      key={event.id}
                      type="button"
                      onClick={() => onSelectEvent(event)}
                      title={event.title}
                      className="block w-full truncate rounded-md px-1.5 py-0.5 text-start text-[10px] font-extrabold text-white shadow-sm"
                      style={{ backgroundColor: color.hex }}
                    >
                      {event.title}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        <div ref={scrollRef} className="max-h-[70vh] overflow-y-auto">
          <div className="relative grid grid-cols-[56px_repeat(7,minmax(0,1fr))]">
            {/* Hour gutter + horizontal rules */}
            <div className="sticky start-0 z-10 border-r border-zinc-200 bg-zinc-50/90 backdrop-blur dark:border-zinc-700 dark:bg-zinc-950/80">
              {hourSlots.map((hour) => (
                <div
                  key={hour}
                  className="flex items-start justify-center pt-1 text-[10px] font-mono font-semibold tabular-nums text-zinc-500 dark:text-zinc-400"
                  style={{ height: "var(--hour-height)" }}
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
                      ? "bg-gradient-to-b from-zinc-100/70 via-zinc-100/30 to-transparent dark:from-zinc-900/15 dark:via-zinc-800/30 dark:to-transparent"
                      : ""
                  }`}
                  style={{ height: hourSpan(maxHour - minHour + 1) }}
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
                      style={{ top: hourSpan(hour - minHour), height: "var(--hour-height)" }}
                    />
                  ))}

                  {today && nowTop >= 0 && nowTop <= bodyHeight && (
                    <div
                      className="pointer-events-none absolute inset-x-0 z-20 border-t-2 border-red-500 shadow-[0_0_10px_rgba(239,68,68,0.55)]"
                      data-now-line
                      style={{ top: hourSpan(nowTop / HOUR_HEIGHT) }}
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
                        className={`absolute z-10 overflow-hidden rounded-lg border-y border-r border-l-[3px] border-zinc-300 px-1.5 py-1 text-left text-[11px] font-semibold text-zinc-900 shadow-sm transition hover:z-30 hover:shadow-md hover:brightness-95 dark:border-zinc-600 dark:text-white ${colorStyle.block}`}
                        style={{
                          top: hourSpan(top / HOUR_HEIGHT),
                          height: `max(${hourSpan(height / HOUR_HEIGHT)}, var(--event-min-height))`,
                          left: `calc(${lane * width}% + 2px)`,
                          width: `calc(${width}% - 4px)`,
                          borderLeftColor: colorStyle.hex,
                        }}
                        title={`${ev.title} (${time})`}
                      >
                        <span className="block truncate leading-tight">{ev.title}</span>
                        {height >= 36 && (
                          <span className="mt-0.5 block truncate font-mono text-[9px] font-medium tabular-nums text-zinc-700 dark:text-white/80">
                            {startsHere ? time : `→ ${time}`}
                            {endsHere ? "" : " →"}
                          </span>
                        )}
                        {height >= 58 && (
                          <span className="mt-0.5 block truncate text-[9px] font-medium text-zinc-700 dark:text-white/80">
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
      </div>
    </>
  );
};


/**
 * Phone week view. The seven-day time grid is unusable at 320–390 px, so the
 * same data becomes a day strip plus a readable agenda for the selected day.
 * Horizontal swipes inside the agenda move between days, not between weeks.
 */
const MobileWeekGrid: React.FC<WeekGridViewProps> = ({
  weekDays,
  events,
  birthdays = [],
  canManage,
  lang,
  t,
  onCreateForDateHour,
  onSelectEvent,
}) => {
  const locale = localeFor(lang);
  const todayIndex = weekDays.findIndex((day) => isTodayDate(day));
  const [selectedIndex, setSelectedIndex] = useState(todayIndex >= 0 ? todayIndex : 0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const weekKey = weekDays[0]?.getTime() ?? 0;

  useEffect(() => {
    const index = weekDays.findIndex((day) => isTodayDate(day));
    setSelectedIndex(index >= 0 ? index : 0);
  }, [weekKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedDay = weekDays[selectedIndex] || weekDays[0];
  const dayEvents = getEventsForDate(events, selectedDay).sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
  );
  const dayBirthdays = birthdays.filter(
    (birthday) => birthday.date_at === formatLocalDatePart(selectedDay)
  );
  const selectedBirthdayCount = dayBirthdays.length;

  return (
    <div id="week-grid-mobile" className="space-y-3">
      <div
        className="grid grid-cols-7 gap-1 rounded-2xl border border-zinc-200 bg-white p-1 shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
        role="tablist"
        aria-label={t.week}
      >
        {weekDays.map((day, index) => {
          const active = index === selectedIndex;
          const today = isTodayDate(day);
          const count = getEventsForDate(events, day).length;
          return (
            <button
              key={day.toISOString()}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedIndex(index)}
              className={`relative flex min-h-[54px] flex-col items-center justify-center rounded-xl px-0.5 py-1.5 transition ${
                active
                  ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              }`}
            >
              <span className="text-[9px] font-extrabold uppercase tracking-wide opacity-70">
                {day.toLocaleDateString(locale, { weekday: "short" })}
              </span>
              <span
                className={`mt-0.5 flex h-6 min-w-6 items-center justify-center rounded-full text-sm font-extrabold tabular-nums ${
                  today && !active
                    ? "bg-zinc-300/70 text-zinc-900 dark:bg-zinc-300/30 dark:text-zinc-100"
                    : ""
                }`}
              >
                {day.getDate()}
              </span>
              <span className="mt-0.5 flex h-1.5 items-center justify-center gap-0.5" aria-hidden="true">
                {count > 0 &&
                  Array.from({ length: Math.min(count, 3) }).map((_, dot) => (
                    <span
                      key={dot}
                      className={`h-1 w-1 rounded-full ${active ? "bg-white/80 dark:bg-zinc-800/80" : "bg-zinc-400"}`}
                    />
                  ))}
              </span>
              {count > 0 && <span className="sr-only">{count}</span>}
            </button>
          );
        })}
      </div>

      <div
        data-swipe-ignore
        onTouchStart={(event) => {
          if (event.touches.length !== 1) return;
          touchStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
        }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (!start) return;
          const touch = event.changedTouches[0];
          const direction = swipeDirection(touch.clientX - start.x, touch.clientY - start.y);
          if (direction === 0) return;
          setSelectedIndex((previous) =>
            Math.min(weekDays.length - 1, Math.max(0, previous + direction))
          );
        }}
        className="overflow-hidden rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
      >
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 ${
            isTodayDate(selectedDay)
              ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
              : "bg-zinc-50 text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
          }`}
        >
          <div className="min-w-0">
            <p className="truncate text-xs font-extrabold uppercase tracking-wide">
              {selectedDay.toLocaleDateString(locale, { weekday: "long" })}
            </p>
            <p className="text-[11px] font-bold tabular-nums opacity-70">
              {selectedDay.toLocaleDateString(locale, { day: "numeric", month: "long" })}
              {selectedBirthdayCount > 0 ? ` · ${t.birthday_label}` : ""}
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={() => onCreateForDateHour(selectedDay, 10)}
              className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[11px] font-extrabold ${
                isTodayDate(selectedDay)
                  ? "border-white/25 text-white hover:bg-white/10 dark:border-zinc-900/20 dark:text-zinc-900"
                  : "border-zinc-300 text-zinc-700 hover:bg-white dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              {t.add_short}
            </button>
          )}
        </div>

        {dayBirthdays.map((birthday) => (
          <div
            key={`${birthday.user_id}-${birthday.date_at}`}
            className="flex items-center gap-2 border-b border-rose-200 bg-rose-100/80 px-4 py-2 text-[11px] font-bold text-rose-800 dark:border-rose-800/60 dark:bg-rose-900/30 dark:text-rose-200"
          >
            <Cake className="h-3.5 w-3.5 shrink-0" />
            <span dir="auto" className="min-w-0 flex-1 truncate">{birthday.display_name}</span>
            <span className="text-[9px] font-extrabold uppercase tracking-wide text-rose-500 dark:text-rose-300/80">
              {t.birthday_label}
            </span>
          </div>
        ))}

        {dayEvents.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs font-semibold text-zinc-400 dark:text-zinc-500">
            {t.agenda_day_empty}
          </p>
        ) : (
          <div className="space-y-2 p-3">
            {dayEvents.map((event) => {
              const color = eventColorOption(event.color);
              const start = new Date(event.starts_at);
              const end = new Date(event.ends_at);
              const duration = Math.max(1, Math.round((end.getTime() - start.getTime()) / 60_000));
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => onSelectEvent(event)}
                  className="flex w-full items-start gap-3 rounded-2xl border border-zinc-200/90 bg-white/80 p-3 text-left shadow-sm transition active:scale-[0.99] dark:border-zinc-700/80 dark:bg-zinc-800/70"
                  style={{ borderLeft: `4px solid ${color.hex}` }}
                >
                  <span className="w-[78px] shrink-0 font-mono text-[11px] font-bold leading-relaxed tabular-nums text-zinc-500 dark:text-zinc-400">
                    {event.all_day ? (
                      t.all_day
                    ) : (
                      <>
                        {start.toLocaleTimeString(locale, {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                        <br />
                        {end.toLocaleTimeString(locale, {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                      </>
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      dir="auto"
                      className="block truncate text-sm font-extrabold text-zinc-900 dark:text-zinc-50"
                    >
                      {event.title}
                    </span>
                    <span className="mt-1 block text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                      {formatDuration(duration, t)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
