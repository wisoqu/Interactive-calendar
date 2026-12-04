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

  return (
    <section id="schedule-photo-bar" className="space-y-2 print:hidden">
      <div className="flex items-center justify-between gap-3 px-0.5">
        <h2 className="text-xs font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          {t.schedule_title}
        </h2>
        <span className="text-[10px] font-semibold text-zinc-400 dark:text-zinc-500">
          {t.schedule_expires}
        </span>
      </div>
      <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto pb-1" data-swipe-ignore>
        {days.map((day) => {
          const dateKey = formatLocalDatePart(day);
          const image = byDate.get(dateKey);
          const isPast = dateKey < todayKey;
          return (
            <div
              key={dateKey}
              id={`schedule-day-${dateKey}`}
              className={`relative w-[118px] shrink-0 snap-start overflow-hidden rounded-2xl border shadow-sm transition hover:-translate-y-0.5 hover:shadow-md ${
                dateKey === todayKey
                  ? "border-zinc-300/80 bg-gradient-to-b from-zinc-100/80 to-white ring-2 ring-zinc-300/30 dark:border-zinc-300/30 dark:from-zinc-900/25 dark:to-zinc-900 dark:ring-zinc-300/15"
                  : "border-zinc-200 bg-white dark:border-zinc-700 dark:bg-zinc-900"
              }`}
            >
              <div className="flex items-center justify-between gap-1 px-2 py-1.5 text-[10px] font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                <span>{day.toLocaleDateString(locale, { weekday: "short" })}</span>
                <span className="tabular-nums text-zinc-900 dark:text-zinc-100">
                  {day.toLocaleDateString(locale, { day: "numeric", month: "short" })}
                </span>
              </div>
              {image ? (
                <>
                  <button
                    type="button"
                    onClick={() => onView(image)}
                    className="block h-[78px] w-full overflow-hidden bg-zinc-100 dark:bg-zinc-800"
                    title={t.schedule_label}
                    aria-label={t.schedule_label}
                  >
                    <img
                      src={image.image_url}
                      alt={t.schedule_label}
                      loading="lazy"
                      className="h-full w-full object-cover transition hover:scale-[1.02]"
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
                  className="flex h-[78px] w-full flex-col items-center justify-center gap-1 border-t border-dashed border-zinc-200 text-zinc-400 transition hover:bg-zinc-50 disabled:cursor-default disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800/60"
                  title={canManage ? t.schedule_add : t.schedule_only_admins}
                >
                  <ImagePlus className="h-4 w-4" />
                  <span className="text-[9px] font-bold">{t.schedule_empty}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
