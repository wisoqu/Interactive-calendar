import React, { useState } from "react";
import { Calendar as CalendarIcon, Clock, Edit3, Trash2 } from "lucide-react";
import type { CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { isMultiDayEvent } from "../../utils/calendarDate.ts";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";

export type EventListFilter = "upcoming" | "all" | "past";

type ListFilter = EventListFilter;

interface EventListViewProps {
  events: CalendarEvent[];
  loading: boolean;
  canManage: boolean;
  lang: Language;
  t: Translations;
  onEdit: (ev: CalendarEvent) => void;
  onDelete: (eventId: string) => void;
  /** Optional controlled filter so the page can label what will be printed. */
  filter?: ListFilter;
  onFilterChange?: (filter: ListFilter) => void;
}

export const EventListView: React.FC<EventListViewProps> = ({
  events,
  loading,
  canManage,
  lang,
  t,
  onEdit,
  onDelete,
  filter: controlledFilter,
  onFilterChange,
}) => {
  const [internalFilter, setInternalFilter] = useState<ListFilter>("upcoming");
  const filter = controlledFilter ?? internalFilter;
  const setFilter = (next: ListFilter) => {
    if (onFilterChange) onFilterChange(next);
    else setInternalFilter(next);
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-xs font-semibold text-zinc-500 dark:text-zinc-400">
        {t.querying}
      </div>
    );
  }

  const nowMs = Date.now();
  const sorted = events
    .slice()
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());

  const upcomingCount = sorted.filter((ev) => new Date(ev.ends_at).getTime() >= nowMs).length;
  const pastCount = sorted.length - upcomingCount;

  const filtered = sorted.filter((ev) => {
    const endMs = new Date(ev.ends_at).getTime();
    if (filter === "upcoming") return endMs >= nowMs;
    if (filter === "past") return endMs < nowMs;
    return true;
  });

  const locale = localeFor(lang);

  return (
    <div id="event-list" data-testid="event-list" className="space-y-4">
      {sorted.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {(
            [
              ["upcoming", `${t.upcoming} (${upcomingCount})`],
              ["all", `${t.all_events} (${sorted.length})`],
              ["past", `${t.past} (${pastCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                filter === key
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-500"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-[28px] border border-dashed border-zinc-300 bg-white/70 p-16 text-center backdrop-blur dark:border-zinc-700 dark:bg-zinc-900/70">
          <CalendarIcon className="mx-auto h-10 w-10 text-zinc-400 dark:text-zinc-500" />
          <h3 className="mt-4 text-sm font-bold text-zinc-900 dark:text-zinc-100">
            {sorted.length === 0
              ? t.event_logs_empty
              : filter === "upcoming"
              ? t.no_upcoming_events
              : t.no_past_events}
          </h3>
          <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
            {sorted.length === 0 ? t.no_events_desc : t.filter_switch_hint}
          </p>
        </div>
      ) : (
        <div className="space-y-3" id="events-timeline-list">
          {filtered.map((ev) => {
            const dateStarts = new Date(ev.starts_at);
            const dateEnds = new Date(ev.ends_at);
            const multiDay = isMultiDayEvent(ev);
            const isPast = dateEnds.getTime() < nowMs;
            const colorStyle = eventColorOption(ev.color);

            return (
              <div
                key={ev.id}
                id={`event-row-${ev.id}`}
                className={`group flex flex-col justify-between gap-4 rounded-[24px] border-y border-r border-l-4 border-zinc-200 bg-white p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md dark:border-zinc-700 dark:bg-zinc-800/80 dark:shadow-black/20 dark:hover:border-zinc-500 dark:hover:bg-zinc-800 sm:flex-row ${
                  isPast ? "opacity-75" : ""
                }`}
                style={{ borderLeftColor: colorStyle.hex }}
              >
                <div className="flex gap-4">
                  <div className="flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-2xl border border-zinc-200 bg-gradient-to-br from-zinc-50 to-zinc-100/70 p-2.5 text-center text-zinc-900 tabular-nums shadow-sm dark:border-zinc-700 dark:from-zinc-800 dark:to-zinc-900/20 dark:text-zinc-100">
                    <span className="text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                      {dateStarts.toLocaleDateString(locale, { month: "short" })}
                    </span>
                    <span className="text-xl font-extrabold leading-none mt-1">
                      {dateStarts.getDate()}
                    </span>
                  </div>

                  <div>
                    <h3 className="flex items-center gap-2 text-base font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colorStyle.dot}`} />
                      {ev.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="inline-flex items-center gap-1 font-mono tabular-nums font-semibold text-zinc-800 dark:text-zinc-200">
                        <Clock className="h-3.5 w-3.5 text-zinc-400" />
                        {multiDay ? (
                          <>
                            {dateStarts.toLocaleString(locale, {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                            {" — "}
                            {dateEnds.toLocaleString(locale, {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </>
                        ) : ev.all_day ? (
                          <>{t.all_day}</>
                        ) : (
                          <>
                            {dateStarts.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: false,
                            })}
                            {" – "}
                            {dateEnds.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: false,
                            })}
                          </>
                        )}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {t.by}: {ev.creator_display_name || ev.creator_username}
                      </span>
                    </div>
                    {ev.description && (
                      <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed max-w-2xl whitespace-pre-wrap">
                        {ev.description}
                      </p>
                    )}
                  </div>
                </div>

                {canManage && (
                  <div className="flex items-start gap-2 self-end sm:self-center shrink-0 print:hidden">
                    <button
                      type="button"
                      onClick={() => onEdit(ev)}
                      id={`edit-event-btn-${ev.id}`}
                      className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 transition hover:-translate-y-0.5 hover:bg-zinc-100 hover:shadow-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                      title={t.edit_event_tooltip}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(ev.id)}
                      id={`delete-event-btn-${ev.id}`}
                      className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-zinc-200 bg-white text-red-600 transition hover:-translate-y-0.5 hover:bg-red-50 hover:shadow-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-red-400 dark:hover:bg-red-950/40"
                      title={t.delete_event_tooltip}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
