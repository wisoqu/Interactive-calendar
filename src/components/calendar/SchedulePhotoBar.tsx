import React from "react";
import { ImagePlus, Trash2 } from "lucide-react";
import type { ClassScheduleImage } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { formatLocalDatePart } from "../../utils/calendarDate.ts";

interface SchedulePhotoBarProps {
  days: Date[];
  images: ClassScheduleImage[];
  canManage: boolean;
  lang: Language;
  t: Translations;
  onAdd: (date: Date) => void;
  onView: (image: ClassScheduleImage) => void;
  onDelete: (image: ClassScheduleImage) => void;
}

/**
 * One bubble per day of the visible week. It scrolls horizontally on phones
 * instead of squeezing seven photos into unreadable thumbnails.
 */
export const SchedulePhotoBar: React.FC<SchedulePhotoBarProps> = ({
  days,
  images,
  canManage,
  lang,
  t,
  onAdd,
  onView,
  onDelete,
}) => {
  const locale = localeFor(lang);
  const byDate = new Map(images.map((image) => [image.date_at, image]));
  const todayKey = formatLocalDatePart(new Date());
  // Past days are gone for good: a schedule photo cannot be attached to them
  // and their card only adds noise. People who cannot upload see only days
  // that already have a photo.
  const visibleDays = days.filter((day) => {
    const key = formatLocalDatePart(day);
    if (key < todayKey) return false;
    return canManage || byDate.has(key);
  });

  if (visibleDays.length === 0) return null;

  return (
    <section
      id="schedule-photo-bar"
      className="space-y-2.5 rounded-[24px] border border-zinc-200/80 bg-gradient-to-br from-white via-zinc-50/80 to-zinc-100/50 p-3 shadow-sm dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-800/40 print:hidden"
    >
      <div className="flex items-center justify-between gap-3 px-1">
        <h2 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-zinc-600 dark:text-zinc-300">
          <ImagePlus className="h-3.5 w-3.5" />
          {t.schedule_title}
        </h2>
        <span className="text-[10px] font-semibold text-zinc-400 dark:text-zinc-500">
          {t.schedule_expires}
        </span>
      </div>
      <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto pb-1" data-swipe-ignore>
        {visibleDays.map((day) => {
          const dateKey = formatLocalDatePart(day);
          const image = byDate.get(dateKey);
          const isPast = dateKey < todayKey;
          return (
            <div
              key={dateKey}
              id={`schedule-day-${dateKey}`}
              className={`relative w-[124px] shrink-0 snap-start overflow-hidden rounded-[20px] border bg-white shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md dark:bg-zinc-900 ${
                dateKey === todayKey
                  ? "border-zinc-900/20 ring-2 ring-zinc-900/10 dark:border-zinc-100/30 dark:ring-zinc-100/10"
                  : "border-zinc-200/90 dark:border-zinc-700"
              }`}
            >
              <div
                className={`flex items-center justify-between gap-1 px-2.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wide ${
                  dateKey === todayKey
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "bg-zinc-50 text-zinc-500 dark:bg-zinc-800/70 dark:text-zinc-400"
                }`}
              >
                <span>{day.toLocaleDateString(locale, { weekday: "short" })}</span>
                <span className="tabular-nums">
                  {day.toLocaleDateString(locale, { day: "numeric", month: "short" })}
                </span>
              </div>
              {image ? (
                <>
                  <button
                    type="button"
                    onClick={() => onView(image)}
                    className="group block h-[84px] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800"
                    title={t.schedule_label}
                    aria-label={t.schedule_label}
                  >
                    <img
                      src={image.image_url}
                      alt={t.schedule_label}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.04]"
                    />
                  </button>
                  <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                    <span className="text-[9px] font-bold text-zinc-600 dark:text-zinc-300">
                      {t.schedule_expires}
                    </span>
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => onDelete(image)}
                        className="rounded-full p-1 text-zinc-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                        title={t.schedule_delete}
                        aria-label={t.schedule_delete}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!canManage || isPast}
                  onClick={() => onAdd(day)}
                  className="flex h-[84px] w-full flex-col items-center justify-center gap-1.5 border-t border-dashed border-zinc-200 text-zinc-400 transition hover:bg-zinc-50 disabled:cursor-default disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800/60"
                  title={canManage ? t.schedule_add : t.schedule_only_admins}
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                    <ImagePlus className="h-3.5 w-3.5" />
                  </span>
                  <span className="px-1 text-center text-[9px] font-bold leading-tight">{t.schedule_empty}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
