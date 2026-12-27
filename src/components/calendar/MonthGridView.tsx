import React, { useEffect, useState } from "react";
import { Cake, X } from "lucide-react";
import type { BirthdayOccurrence, CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import {
  getEventsForDate,
  getMonthGridCells,
  getWeekdayShortLabels,
  formatLocalDatePart,
  isSameLocalDay,
  isTodayDate,
} from "../../utils/calendarDate.ts";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import { useIsMobile } from "../../hooks/useIsMobile.ts";
import { DayEventsSheet } from "./DayEventsSheet.tsx";

interface MonthGridViewProps {
  currentDate: Date;
  events: CalendarEvent[];
  birthdays?: BirthdayOccurrence[];
  canManage: boolean;
  lang: Language;
  t: Translations;
  onCreateForDate: (date: Date) => void;
  onSelectEvent: (ev: CalendarEvent) => void;
}

interface BirthdayDialogState {
  date: Date;
  birthdays: BirthdayOccurrence[];
}

/** Compact birthday list shown when a month-cell badge is tapped. */
const BirthdayDialog: React.FC<{
  state: BirthdayDialogState;
  lang: Language;
  t: Translations;
  onClose: () => void;
}> = ({ state, lang, t, onClose }) => {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const dateLabel = state.date.toLocaleDateString(localeFor(lang), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div
      id="birthday-popover"
      role="dialog"
      aria-modal="true"
      aria-labelledby="birthday-popover-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-sm rounded-[24px] border border-zinc-200 bg-white p-5 text-zinc-900 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id="birthday-popover-title" className="text-sm font-extrabold">
              {t.birthdays_title}
            </h3>
            <p className="mt-0.5 text-[11px] font-semibold capitalize text-zinc-500 dark:text-zinc-400">
              {dateLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <ul className="mt-3 space-y-1.5">
          {state.birthdays.map((birthday) => (
            <li
              key={`${birthday.user_id}-${birthday.date_at}`}
              className="flex items-center gap-2 rounded-xl border border-rose-200/80 bg-rose-50/70 px-3 py-2 dark:border-rose-900/60 dark:bg-rose-950/25"
            >
              <Cake className="h-4 w-4 shrink-0 text-rose-500 dark:text-rose-300" />
              <span dir="auto" className="min-w-0 flex-1 truncate text-xs font-bold">
                {birthday.display_name}
              </span>
              <span className="shrink-0 text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                {t.birthday_label}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export const MonthGridView: React.FC<MonthGridViewProps> = ({
  currentDate,
  events,
  birthdays = [],
  canManage,
  lang,
  t,
  onCreateForDate,
  onSelectEvent,
}) => {
  const cells = getMonthGridCells(currentDate);
  const weekdays = getWeekdayShortLabels(lang);
  const locale = localeFor(lang);
  const birthdaysByDate = new Map<string, BirthdayOccurrence[]>();
  for (const birthday of birthdays) {
    const key = birthday.date_at;
    birthdaysByDate.set(key, [...(birthdaysByDate.get(key) || []), birthday]);
  }
  const isMobile = useIsMobile();
  const [birthdayDialog, setBirthdayDialog] = useState<BirthdayDialogState | null>(null);

  return (
    <>
      {isMobile && (
        <div className="print:hidden">
          <MobileMonthGrid
            currentDate={currentDate}
            events={events}
            birthdays={birthdays}
            canManage={canManage}
            lang={lang}
            t={t}
            onCreateForDate={onCreateForDate}
            onSelectEvent={onSelectEvent}
          />
        </div>
      )}
      <div className={isMobile ? "hidden print:block" : undefined}>
        <div
          id="month-grid"
          data-testid="month-grid"
          className="overflow-hidden rounded-[28px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
        >
      <div className="min-w-[680px]">
        <div className="grid grid-cols-7 border-b border-zinc-200 bg-gradient-to-b from-zinc-50 to-zinc-100/70 dark:border-zinc-700 dark:from-zinc-800 dark:to-zinc-800/60">
          {weekdays.map((d) => (
            <div
              key={d}
              className="border-r border-zinc-200 py-2.5 text-center text-[11px] font-extrabold uppercase tracking-wide text-zinc-500 last:border-r-0 dark:border-zinc-700 dark:text-zinc-400"
            >
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 grid-rows-6">
          {cells.map((cell, idx) => {
            const dayEvents = getEventsForDate(events, cell.date);
            const dayBirthdays = birthdaysByDate.get(formatLocalDatePart(cell.date)) || [];
            const cellIsToday = isTodayDate(cell.date);
            const isCurrentMonth = cell.currentMonth;

            return (
              <div
                key={idx}
                onClick={() => {
                  if (canManage) {
                    onCreateForDate(cell.date);
                  }
                }}
                className={`min-h-[112px] p-2 border-r border-b border-zinc-200 dark:border-zinc-800 last:border-r-0 flex flex-col justify-between transition-colors group/cell relative select-none ${
                  isCurrentMonth
                    ? "bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100"
                    : "bg-zinc-50/70 dark:bg-zinc-950/60 text-zinc-400 dark:text-zinc-600"
                } ${
                  cellIsToday
                    ? "bg-zinc-100/60 ring-1 ring-inset ring-zinc-300/60 dark:bg-zinc-900/20 dark:ring-zinc-300/25"
                    : ""
                } ${
                  canManage ? "hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1 pb-1">
                  <div className="flex min-w-0 items-center gap-1">
                    {cellIsToday ? (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-extrabold text-white tabular-nums dark:bg-zinc-100 dark:text-zinc-900">
                        {cell.dayNum}
                      </span>
                    ) : (
                      <span
                        className={`text-xs font-bold tabular-nums ${
                          isCurrentMonth
                            ? "text-zinc-700 dark:text-zinc-300"
                            : "text-zinc-400 dark:text-zinc-600"
                        }`}
                      >
                        {cell.dayNum}
                      </span>
                    )}
                    {dayBirthdays.length > 0 && (
                      <button
                        type="button"
                        data-birthday-badge={formatLocalDatePart(cell.date)}
                        onClick={(event) => {
                          event.stopPropagation();
                          setBirthdayDialog({ date: cell.date, birthdays: dayBirthdays });
                        }}
                        className="inline-flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-full border border-rose-300/80 bg-rose-50 px-1 text-[9px] font-extrabold tabular-nums text-rose-700 transition hover:bg-rose-100 dark:border-rose-800/70 dark:bg-rose-950/40 dark:text-rose-200 dark:hover:bg-rose-900/50"
                        title={dayBirthdays.map((birthday) => birthday.display_name).join(", ")}
                        aria-label={`${t.birthdays_title}: ${dayBirthdays
                          .map((birthday) => birthday.display_name)
                          .join(", ")}`}
                      >
                        <Cake className="h-2.5 w-2.5 shrink-0" />
                        {dayBirthdays.length}
                      </button>
                    )}
                  </div>

                  {canManage && isCurrentMonth && (
                    <span className="shrink-0 opacity-0 group-hover/cell:opacity-100 text-[10px] font-bold text-zinc-400 hover:text-zinc-900 dark:hover:text-white transition-opacity">
                      + {t.add_short}
                    </span>
                  )}
                </div>

                <div className="flex-1 pt-1 space-y-1">
                  {dayEvents.map((ev) => {
                    const colorStyle = eventColorOption(ev.color);
                    const startsOnThisDay = isSameLocalDay(new Date(ev.starts_at), cell.date);
                    // A whole-day item is a chip, not a column of the hour grid.
                    const durationMinutes = ev.all_day
                      ? 30
                      : Math.max(
                          1,
                          Math.round(
                            (new Date(ev.ends_at).getTime() - new Date(ev.starts_at).getTime()) /
                              60_000
                          )
                        );
                    // Visual weight follows duration: a 30-minute slot is a thin
                    // chip, a 2-hour lesson is noticeably taller. The scale is
                    // compressed for a month cell but stays legible at 14 px.
                    const blockHeight = Math.max(14, Math.min(72, Math.round(durationMinutes * 0.5)));
                    const timeLabel = ev.all_day
                      ? t.all_day
                      : startsOnThisDay
                        ? new Date(ev.starts_at).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })
                        : "→";
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectEvent(ev);
                        }}
                        className={`flex w-full flex-col justify-center overflow-hidden rounded-lg border-y border-r border-l-[3px] border-zinc-300 px-1.5 py-1 text-left text-[11px] font-semibold leading-tight text-zinc-900 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md hover:brightness-95 dark:border-zinc-600 dark:text-white ${colorStyle.block}`}
                        style={{ borderLeftColor: colorStyle.hex, minHeight: blockHeight }}
                        title={`${ev.title} (${new Date(ev.starts_at).toLocaleString(
                          locale
                        )} — ${new Date(ev.ends_at).toLocaleString(locale)})`}
                      >
                        <div className="flex w-full items-center justify-between gap-1">
                          <span className="truncate">{ev.title}</span>
                          <span className="text-[10px] font-mono tabular-nums text-zinc-700 dark:text-white/80 shrink-0">
                            {timeLabel}
                          </span>
                        </div>
                        {blockHeight >= 30 && (
                          <span className="mt-0.5 truncate text-[9px] font-medium text-zinc-700 dark:text-white/80">
                            {durationMinutes >= 60
                              ? durationMinutes % 60
                                ? t.duration_hm
                                    .replace("{h}", String(Math.floor(durationMinutes / 60)))
                                    .replace("{m}", String(durationMinutes % 60))
                                : t.duration_h.replace("{h}", String(durationMinutes / 60))
                              : t.duration_m.replace("{m}", String(durationMinutes))}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
        </div>
      </div>
      {birthdayDialog && (
        <BirthdayDialog
          state={birthdayDialog}
          lang={lang}
          t={t}
          onClose={() => setBirthdayDialog(null)}
        />
      )}
    </>
  );
};


interface MobileMonthGridProps extends MonthGridViewProps {
  birthdays: BirthdayOccurrence[];
}

/**
 * Phone month view: seven columns always fit, days carry dots instead of
 * clipped chips, and tapping a day opens the full agenda in a bottom sheet.
 */
const MobileMonthGrid: React.FC<MobileMonthGridProps> = ({
  currentDate,
  events,
  birthdays,
  canManage,
  lang,
  t,
  onCreateForDate,
  onSelectEvent,
}) => {
  const cells = getMonthGridCells(currentDate);
  const weekdays = getWeekdayShortLabels(lang);
  const locale = localeFor(lang);
  const [selectedDate, setSelectedDate] = useState<Date | null>(null);

  useEffect(() => {
    setSelectedDate(null);
  }, [currentDate.getFullYear(), currentDate.getMonth()]);

  const birthdaysByDate = new Map<string, BirthdayOccurrence[]>();
  for (const birthday of birthdays) {
    const key = birthday.date_at;
    birthdaysByDate.set(key, [...(birthdaysByDate.get(key) || []), birthday]);
  }

  const selectedBirthdays = selectedDate
    ? birthdaysByDate.get(formatLocalDatePart(selectedDate)) || []
    : [];
  const selectedEvents = selectedDate ? getEventsForDate(events, selectedDate) : [];

  return (
    <>
      <div
        id="month-grid-mobile"
        className="overflow-hidden rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-700 dark:bg-zinc-900"
      >
        <div className="grid grid-cols-7 border-b border-zinc-200 bg-gradient-to-b from-zinc-50 to-zinc-100/70 dark:border-zinc-700 dark:from-zinc-800 dark:to-zinc-800/60">
          {weekdays.map((day) => (
            <div
              key={day}
              className="border-r border-zinc-200 py-2 text-center text-[10px] font-extrabold uppercase tracking-wide text-zinc-500 last:border-r-0 dark:border-zinc-700 dark:text-zinc-400"
            >
              {day}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((cell, index) => {
            const dayEvents = getEventsForDate(events, cell.date);
            const dayBirthdays = birthdaysByDate.get(formatLocalDatePart(cell.date)) || [];
            const today = isTodayDate(cell.date);
            const dateLabel = cell.date.toLocaleDateString(locale, {
              weekday: "long",
              day: "numeric",
              month: "long",
            });
            const extra = Math.max(0, dayEvents.length - 4);
            return (
              <button
                key={index}
                type="button"
                onClick={() => setSelectedDate(cell.date)}
                aria-label={`${dateLabel}, ${dayEvents.length}${
                  dayBirthdays.length > 0
                    ? `, ${t.birthdays_title}: ${dayBirthdays.length}`
                    : ""
                }`}
                className={`relative flex min-h-[58px] touch-manipulation flex-col items-center border-r border-b border-zinc-200 px-0.5 pb-1 pt-1.5 transition-colors last:border-r-0 active:bg-zinc-100 dark:border-zinc-800 dark:active:bg-zinc-800 ${
                  cell.currentMonth
                    ? "bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
                    : "bg-zinc-50/70 text-zinc-400 dark:bg-zinc-950/60 dark:text-zinc-600"
                } ${
                  today
                    ? "bg-zinc-100/70 ring-1 ring-inset ring-zinc-300/60 dark:bg-zinc-900/20 dark:ring-zinc-300/25"
                    : ""
                }`}
              >
                <span
                  className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-extrabold tabular-nums ${
                    today
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : ""
                  }`}
                >
                  {cell.dayNum}
                </span>
                <span className="mt-1 flex min-h-2.5 max-w-full flex-wrap items-center justify-center gap-[3px]" aria-hidden="true">
                  {dayBirthdays.length > 0 && (
                    <span className="inline-flex items-center gap-0.5 text-[8px] font-extrabold tabular-nums text-rose-500 dark:text-rose-300">
                      <Cake className="h-2.5 w-2.5 shrink-0" />
                      {dayBirthdays.length}
                    </span>
                  )}
                  {dayEvents.slice(0, 4).map((event) => (
                    <span
                      key={event.id}
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: eventColorOption(event.color).hex }}
                    />
                  ))}
                  {extra > 0 && (
                    <span className="text-[8px] font-extrabold tabular-nums text-zinc-400">
                      +{extra}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {selectedDate && (
        <DayEventsSheet
          date={selectedDate}
          events={selectedEvents}
          birthdays={selectedBirthdays}
          canManage={canManage}
          lang={lang}
          t={t}
          onCreate={onCreateForDate}
          onSelectEvent={onSelectEvent}
          onClose={() => setSelectedDate(null)}
        />
      )}
    </>
  );
};
