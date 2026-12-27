import React from "react";
import { Cake, CalendarDays, Users } from "lucide-react";
import type { BirthdayOccurrence, CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import {
  formatLocalDatePart,
  getEventsForDate,
  isSameLocalDay,
  isTodayDate,
} from "../../utils/calendarDate.ts";

interface WeekAgendaViewProps {
  weekDays: Date[];
  events: CalendarEvent[];
  birthdays?: BirthdayOccurrence[];
  canManage: boolean;
  lang: Language;
  t: Translations;
  onSelectEvent: (event: CalendarEvent) => void;
  onCreateForDate: (date: Date) => void;
}

export const WeekAgendaView: React.FC<WeekAgendaViewProps> = ({
  weekDays,
  events,
  birthdays = [],
  canManage,
  lang,
  t,
  onSelectEvent,
  onCreateForDate,
}) => {
  const locale = localeFor(lang);
  const days = weekDays.map((day) => ({
    day,
    events: getEventsForDate(events, day).sort(
      (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
    ),
  }));
  const birthdayByDate = new Map<string, BirthdayOccurrence[]>();
  for (const birthday of birthdays) {
    const key = birthday.date_at;
    birthdayByDate.set(key, [...(birthdayByDate.get(key) || []), birthday]);
  }
  const birthdayTotal = birthdays.length;
  const total = days.reduce((sum, item) => sum + item.events.length, 0);

  return (
    <div id="week-agenda" data-testid="week-agenda" className="space-y-3">
      {total === 0 && birthdayTotal === 0 && (
        <div className="rounded-[26px] border border-dashed border-zinc-300 bg-white/80 p-10 text-center dark:border-zinc-700 dark:bg-zinc-900/80">
          <CalendarDays className="mx-auto h-8 w-8 text-zinc-400" />
          <p className="mt-3 text-xs font-semibold text-zinc-500 dark:text-zinc-400">
            {t.agenda_empty}
          </p>
        </div>
      )}

      {days.map(({ day, events: dayEvents }) => {
        const today = isTodayDate(day);
        const dayBirthdays = birthdayByDate.get(formatLocalDatePart(day)) || [];
        return (
          <section
            key={day.toISOString()}
            className={`overflow-hidden rounded-[24px] border bg-white shadow-sm dark:bg-zinc-900 ${
              today
                ? "border-zinc-900/25 dark:border-zinc-100/20"
                : "border-zinc-200 dark:border-zinc-800"
            }`}
          >
            <div
              className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
                today
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-50 text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-200"
              }`}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="text-xs font-extrabold uppercase tracking-wide">
                  {day.toLocaleDateString(locale, { weekday: "long" })}
                </span>
                <span className="text-[11px] font-bold tabular-nums opacity-70">
                  {day.toLocaleDateString(locale, { day: "numeric", month: "short" })}
                </span>
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => onCreateForDate(day)}
                  className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-extrabold transition print:hidden ${
                    today
                      ? "border-white/25 text-white hover:bg-white/10 dark:border-zinc-900/20 dark:text-zinc-900"
                      : "border-zinc-300 text-zinc-700 hover:bg-white dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-900"
                  }`}
                >
                  + {t.add_short}
                </button>
              )}
            </div>

            {dayBirthdays.map((birthday) => (
              <div
                key={`birthday-${birthday.user_id}-${birthday.date_at}`}
                className="flex items-center gap-2 border-b border-rose-200 bg-rose-100/80 px-4 py-2 text-[11px] font-bold text-rose-800 dark:border-rose-800/60 dark:bg-rose-900/30 dark:text-rose-200"
              >
                <Cake className="h-3.5 w-3.5 shrink-0" />
                <span dir="auto" className="truncate">{birthday.display_name}</span>
                <span className="text-[9px] font-extrabold uppercase tracking-wide text-rose-500 dark:text-rose-300/80">
                  {t.birthday_label}
                </span>
              </div>
            ))}

            {dayEvents.length === 0 ? (
              <p className="px-4 py-5 text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
                {t.agenda_day_empty}
              </p>
            ) : (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {dayEvents.map((event) => {
                  const color = eventColorOption(event.color);
                  const start = new Date(event.starts_at);
                  const end = new Date(event.ends_at);
                  const startsHere = isSameLocalDay(start, day);
                  return (
                    <li
                      key={event.id}
                      className="border-l-[3px]"
                      style={{ borderLeftColor: color.hex }}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectEvent(event)}
                        className="flex w-full items-start gap-3 bg-zinc-50/60 px-4 py-3 text-left transition hover:bg-zinc-100 dark:bg-zinc-800/30 dark:hover:bg-zinc-800/70"
                      >
                        <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${color.dot}`} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                              {event.title}
                            </span>
                            {event.event_type && event.event_type !== "general" && (
                              <span className="rounded-full bg-zinc-100 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                                {t[`type_${event.event_type}` as keyof Translations]}
                              </span>
                            )}
                            {event.audience === "subgroup" && (
                              <span className="inline-flex items-center gap-0.5 rounded-full bg-zinc-100 px-1.5 py-0.5 text-[9px] font-bold text-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-300">
                                <Users className="h-2.5 w-2.5" />
                                {t.audience_subgroup}
                              </span>
                            )}
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">
                            <span>
                              {event.all_day ? (
                                t.all_day
                              ) : (
                                <>
                                  {startsHere
                                    ? start.toLocaleTimeString(locale, {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })
                                    : "→"}{" "}
                                  —{" "}
                                  {end.toLocaleTimeString(locale, {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </>
                              )}
                            </span>
                            {typeof event.going_count === "number" && event.going_count > 0 && (
                              <span className="text-emerald-600 dark:text-emerald-400">
                                {t.rsvp_going_count.replace("{n}", String(event.going_count))}
                              </span>
                            )}
                          </span>
                          {event.description && (
                            <span className="mt-1 line-clamp-2 block text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                              {event.description}
                            </span>
                          )}
                        </span>
                        {event.recipient_ids && event.recipient_ids.length > 0 && (
                          <Users className="mt-0.5 h-3 w-3 shrink-0 text-zinc-300" aria-hidden="true" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
};
