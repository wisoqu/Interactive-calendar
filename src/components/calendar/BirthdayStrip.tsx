import React from "react";
import { Cake } from "lucide-react";
import type { BirthdayOccurrence } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { formatLocalDatePart } from "../../utils/calendarDate.ts";

interface BirthdayStripProps {
  birthdays: BirthdayOccurrence[];
  lang: Language;
  t: Translations;
}

/**
 * Birthdays are annual occurrences computed from profiles, not stored events.
 * This strip makes them visible in every calendar mode, while the month grid
 * also places a compact cake chip directly in the date cell.
 */
export const BirthdayStrip: React.FC<BirthdayStripProps> = ({ birthdays, lang, t }) => {
  if (birthdays.length === 0) return null;
  const locale = localeFor(lang);
  const today = formatLocalDatePart(new Date());
  const sorted = birthdays
    .slice()
    .sort((a, b) => a.date_at.localeCompare(b.date_at) || a.display_name.localeCompare(b.display_name));

  return (
    <section
      id="birthday-strip"
      className="rounded-[24px] border border-rose-300/80 bg-gradient-to-r from-rose-100 via-rose-50 to-white p-3 shadow-sm dark:border-rose-800/60 dark:from-rose-900/35 dark:via-zinc-900 dark:to-zinc-900/40 print:hidden"
    >
      <div className="flex items-center gap-2 px-1 pb-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-rose-600 text-white shadow-sm">
          <Cake className="h-4 w-4" />
        </span>
        <h2 className="text-xs font-extrabold uppercase tracking-wide text-rose-800 dark:text-rose-200">
          {t.birthdays_title}
        </h2>
        <span className="text-[10px] font-bold tabular-nums text-rose-500/80 dark:text-rose-300/70">
          {sorted.length}
        </span>
      </div>
      <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto pb-1" data-swipe-ignore>
        {sorted.map((birthday) => {
          const isToday = birthday.date_at === today;
          const date = new Date(`${birthday.date_at}T00:00:00`);
          return (
            <div
              key={`${birthday.user_id}-${birthday.date_at}`}
              id={`birthday-chip-${birthday.user_id}-${birthday.date_at}`}
              className={`flex min-w-[165px] shrink-0 snap-start items-center gap-2 rounded-2xl border px-3 py-2 ${
                isToday
                  ? "border-rose-500 bg-rose-600 text-white shadow-md shadow-rose-600/20"
                  : "border-rose-200/80 bg-white/85 text-zinc-900 dark:border-rose-900/40 dark:bg-zinc-900/80 dark:text-zinc-100"
              }`}
            >
              <Cake className={`h-4 w-4 shrink-0 ${isToday ? "text-white" : "text-rose-500"}`} />
              <div className="min-w-0">
                <p dir="auto" className="truncate text-[11px] font-extrabold">{birthday.display_name}</p>
                <p
                  className={`text-[10px] font-semibold tabular-nums ${
                    isToday ? "text-rose-50" : "text-zinc-500 dark:text-zinc-400"
                  }`}
                >
                  {isToday
                    ? t.birthday_today
                    : date.toLocaleDateString(locale, { day: "numeric", month: "short" })}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
