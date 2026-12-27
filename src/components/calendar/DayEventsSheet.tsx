import React, { useEffect } from "react";
import { Cake, ChevronRight, Clock3, Plus, Sun, X } from "lucide-react";
import type { BirthdayOccurrence, CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";

interface DayEventsSheetProps {
  date: Date;
  events: CalendarEvent[];
  birthdays: BirthdayOccurrence[];
  canManage: boolean;
  lang: Language;
  t: Translations;
  onCreate: (date: Date) => void;
  onSelectEvent: (event: CalendarEvent) => void;
  onClose: () => void;
}

function timeParts(event: CalendarEvent, locale: string): { start: string; end: string } {
  const options: Intl.DateTimeFormatOptions = {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  return {
    start: new Date(event.starts_at).toLocaleTimeString(locale, options),
    end: new Date(event.ends_at).toLocaleTimeString(locale, options),
  };
}

/**
 * Phone-first day details. The month grid itself stays compact (dots instead of
 * clipped event chips), and this translucent bottom sheet opens the full day.
 */
export const DayEventsSheet: React.FC<DayEventsSheetProps> = ({
  date,
  events,
  birthdays,
  canManage,
  lang,
  t,
  onCreate,
  onSelectEvent,
  onClose,
}) => {
  const locale = localeFor(lang);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const sorted = [...events].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
  );
  // A celebration or a day off has no clock, so it lives in its own band above
  // the hour-by-hour list instead of posing as a 00:00–24:00 slot.
  const allDayEvents = sorted.filter((event) => event.all_day);
  const timedEvents = sorted.filter((event) => !event.all_day);
  const dateLabel = date.toLocaleDateString(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <div
      id="day-events-sheet"
      role="dialog"
      aria-modal="true"
      aria-label={dateLabel}
      data-swipe-ignore
      className="fixed inset-0 z-[88] flex items-end justify-center bg-zinc-950/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="day-sheet max-h-[86dvh] w-full max-w-xl overflow-y-auto rounded-t-[30px] border border-white/70 bg-white/95 px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-[0_-24px_80px_-30px_rgba(24,24,27,0.65)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/95 sm:px-6"
      >
        <div className="mx-auto mb-3 h-1.5 w-11 rounded-full bg-zinc-300 dark:bg-zinc-700" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-400 dark:text-zinc-500">
              {date.toLocaleDateString(locale, { weekday: "long" })}
            </p>
            <h2 className="mt-0.5 text-xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
              {date.toLocaleDateString(locale, { day: "numeric", month: "long" })}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white/80 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {allDayEvents.length > 0 && (
          <div className="mt-4 space-y-1.5" data-testid="day-sheet-all-day">
            <p className="px-1 text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-400 dark:text-zinc-500">
              {t.all_day}
            </p>
            {allDayEvents.map((event) => {
              const color = eventColorOption(event.color);
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectEvent(event);
                  }}
                  className="flex w-full items-center gap-2 rounded-2xl border border-zinc-200/80 px-3 py-2.5 text-left shadow-sm transition active:scale-[0.99] dark:border-zinc-700/70"
                  style={{
                    borderLeft: `4px solid ${color.hex}`,
                    background: `linear-gradient(90deg, ${color.hex}1f, transparent 70%)`,
                  }}
                >
                  <Sun className="h-4 w-4 shrink-0" style={{ color: color.hex }} />
                  <span
                    dir="auto"
                    className="min-w-0 flex-1 truncate text-sm font-extrabold text-zinc-900 dark:text-zinc-50"
                  >
                    {event.title}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                </button>
              );
            })}
          </div>
        )}

        {birthdays.length > 0 && (
          <div className="mt-4 space-y-2">
            {birthdays.map((birthday) => (
              <div
                key={`${birthday.user_id}-${birthday.date_at}`}
                className="flex items-center gap-2 rounded-2xl border border-rose-300/80 bg-gradient-to-r from-rose-100 to-rose-50 px-3 py-2.5 text-xs font-bold text-rose-800 dark:border-rose-800/60 dark:from-rose-900/35 dark:to-zinc-900/40 dark:text-rose-200"
              >
                <Cake className="h-4 w-4 shrink-0" />
                <span dir="auto" className="min-w-0 flex-1 truncate">{birthday.display_name}</span>
                <span className="text-[9px] font-extrabold uppercase tracking-wide text-rose-500 dark:text-rose-300/80">
                  {t.birthday_label}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-4 space-y-2">
          {timedEvents.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/70 px-4 py-7 text-center text-xs font-semibold text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800/40 dark:text-zinc-400">
              {t.agenda_day_empty}
            </p>
          ) : (
            timedEvents.map((event) => {
              const color = eventColorOption(event.color);
              const time = timeParts(event, locale);
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => {
                    onClose();
                    onSelectEvent(event);
                  }}
                  className="flex w-full items-center gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/90 p-3 text-left shadow-sm transition active:scale-[0.99] dark:border-zinc-700/80 dark:bg-zinc-800/70"
                  style={{ borderLeft: `4px solid ${color.hex}` }}
                >
                  <span className="flex w-[78px] shrink-0 items-center gap-1.5 font-mono text-[11px] font-bold tabular-nums text-zinc-500 dark:text-zinc-400">
                    <Clock3 className="h-3.5 w-3.5 shrink-0" />
                    <span className="flex min-w-0 flex-col leading-tight">
                      <span>{time.start}</span>
                      <span className="opacity-70">{time.end}</span>
                    </span>
                  </span>
                  <span
                    dir="auto"
                    className="min-w-0 flex-1 truncate text-sm font-extrabold text-zinc-900 dark:text-zinc-50"
                  >
                    {event.title}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />
                </button>
              );
            })
          )}
        </div>

        {canManage && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onCreate(date);
            }}
            className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-4 py-3 text-xs font-extrabold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            <Plus className="h-4 w-4" />
            {t.add_event}
          </button>
        )}
      </div>
    </div>
  );
};
