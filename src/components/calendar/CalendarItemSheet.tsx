import React, { useEffect, useState } from "react";
import {
  CalendarClock,
  Check,
  EyeOff,
  MapPin,
  Pencil,
  Pin,
  Trash2,
  UserRound,
  Users,
  X,
} from "lucide-react";
import type { CalendarItem, EventColor, RsvpStatus } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import { formatDayTitle, formatTimeRange, kindLabelKey } from "../../utils/myCalendar.ts";

interface CalendarItemSheetProps {
  item: CalendarItem | null;
  lang: Language;
  t: Translations;
  busy?: boolean;
  onClose: () => void;
  onToggleState: (patch: { hidden?: boolean; pinned?: boolean; note?: string | null }) => void;
  onRsvp: (status: RsvpStatus | null) => void;
  onEdit?: (item: CalendarItem) => void;
  onDelete?: (item: CalendarItem) => void;
  /** Removes every year of a repeated personal celebration at once. */
  onDeleteSeries?: (item: CalendarItem) => void;
  onOpenGroup?: (item: CalendarItem) => void;
}

const chipClass =
  "inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[10px] font-bold text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200";

/**
 * Event card of the personal calendar. Works as a bottom sheet on a phone and
 * as a right-hand drawer on desktop: the same markup, one scroll container, big
 * touch targets. Personal actions (going, note, hide, important) live here so
 * the grid itself stays readable.
 */
export const CalendarItemSheet: React.FC<CalendarItemSheetProps> = ({
  item,
  lang,
  t,
  busy = false,
  onClose,
  onToggleState,
  onRsvp,
  onEdit,
  onDelete,
  onDeleteSeries,
  onOpenGroup,
}) => {
  const [note, setNote] = useState(item?.note ?? "");
  const [noteSaved, setNoteSaved] = useState(false);

  useEffect(() => {
    setNote(item?.note ?? "");
    setNoteSaved(false);
  }, [item?.kind, item?.id, item?.note]);

  useEffect(() => {
    if (!item) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [item]);

  useEffect(() => {
    if (!item) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [item, onClose]);

  if (!item) return null;

  const color = eventColorOption(item.color as EventColor);
  const locale = localeFor(lang);
  const start = new Date(item.starts_at);
  const timeRange = formatTimeRange(item, locale);
  // All-day items are stored at UTC midnight; show the calendar day they denote
  // in the viewer's zone instead of a shifted local instant.
  const dayLabelDate = item.all_day
    ? (() => {
        const [year, month, day] = item.starts_at.slice(0, 10).split("-").map(Number);
        return new Date(year, month - 1, day, 12);
      })()
    : start;
  const sourceLabel =
    item.kind === "personal"
      ? t.personal
      : item.kind === "external"
        ? item.source_name || t.imported
        : item.classroom_name || t.source_class;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/40 backdrop-blur-sm sm:items-stretch sm:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="flex max-h-[88vh] w-full flex-col overflow-hidden rounded-t-[28px] border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:max-h-none sm:w-[420px] sm:rounded-none sm:rounded-s-[28px]"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div
          className="h-1.5 w-full shrink-0"
          style={{ backgroundColor: color.hex }}
          aria-hidden="true"
        />
        <div className="flex items-start justify-between gap-3 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={chipClass}>{t[kindLabelKey(item)]}</span>
              {item.pinned && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                  <Pin className="h-3 w-3 fill-current" />
                  {t.important}
                </span>
              )}
              {item.hidden && (
                <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200 px-2 py-1 text-[10px] font-bold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                  <EyeOff className="h-3 w-3" />
                  {t.hidden_items}
                </span>
              )}
            </div>
            <h2 className="mt-1.5 text-base font-extrabold leading-tight tracking-tight text-zinc-900 dark:text-zinc-50">
              {item.title}
            </h2>
            <p className="mt-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              {formatDayTitle(dayLabelDate, lang)}
              {timeRange ? ` · ${timeRange}` : ` · ${t.all_day}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          <div className="flex flex-wrap gap-1.5">
            <span className={chipClass}>
              <CalendarClock className="h-3 w-3" />
              {timeRange || t.all_day}
            </span>
            {(item.location || item.classroom_name) && (
              <span className={chipClass}>
                <MapPin className="h-3 w-3" />
                {item.location || item.classroom_name}
              </span>
            )}
            <span className={chipClass}>
              {item.kind === "class" ? <Users className="h-3 w-3" /> : <UserRound className="h-3 w-3" />}
              {sourceLabel}
            </span>
            {item.creator_name && (
              <span className={chipClass}>
                {t.by}: {item.creator_name}
              </span>
            )}
          </div>

          {item.description && (
            <p className="whitespace-pre-line text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
              {item.description}
            </p>
          )}

          {item.kind === "external" && (
            <p className="rounded-xl bg-zinc-50 px-3 py-2 text-[11px] font-semibold text-zinc-500 dark:bg-zinc-800/60 dark:text-zinc-400">
              {t.imported_readonly}
            </p>
          )}

          {item.can_rsvp && (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRsvp(item.my_rsvp === "going" ? null : "going")}
                  className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition disabled:opacity-50 ${
                    item.my_rsvp === "going"
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  }`}
                  aria-pressed={item.my_rsvp === "going"}
                >
                  <Check className="h-3.5 w-3.5" />
                  {t.going}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRsvp(item.my_rsvp === "not_going" ? null : "not_going")}
                  className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition disabled:opacity-50 ${
                    item.my_rsvp === "not_going"
                      ? "border-rose-600 bg-rose-600 text-white"
                      : "border-zinc-200 bg-white text-zinc-800 hover:border-rose-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  }`}
                  aria-pressed={item.my_rsvp === "not_going"}
                >
                  <X className="h-3.5 w-3.5" />
                  {t.not_going}
                </button>
              </div>
              <p className="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                {t.rsvp_counts
                  .replace("{going}", String(item.going_count ?? 0))
                  .replace("{not_going}", String(item.not_going_count ?? 0))}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => onToggleState({ pinned: !item.pinned })}
              className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-2 text-[11px] font-bold transition disabled:opacity-50 ${
                item.pinned
                  ? "border-amber-500 bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
                  : "border-zinc-200 bg-white text-zinc-800 hover:border-amber-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              }`}
              aria-pressed={item.pinned}
            >
              <Pin className={`h-3.5 w-3.5 ${item.pinned ? "fill-current" : ""}`} />
              {item.pinned ? t.unmark_important : t.mark_important}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onToggleState({ hidden: !item.hidden })}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-2 text-[11px] font-bold text-zinc-800 transition hover:border-zinc-400 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {item.hidden ? <Check className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
              {item.hidden ? t.unhide_item : t.hide_item}
            </button>
          </div>

          <div>
            <label
              htmlFor={`note-${item.kind}-${item.id}`}
              className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
            >
              {t.note_label}
            </label>
            <textarea
              id={`note-${item.kind}-${item.id}`}
              value={note}
              maxLength={2000}
              onChange={(event) => {
                setNote(event.target.value);
                setNoteSaved(false);
              }}
              placeholder={t.note_placeholder}
              rows={3}
              className="w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
            />
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                {noteSaved ? t.note_saved : ""}
              </span>
              <button
                type="button"
                disabled={busy || note === (item.note ?? "")}
                onClick={() => {
                  onToggleState({ note: note.trim() || null });
                  setNoteSaved(true);
                }}
                className="inline-flex min-h-9 items-center rounded-full bg-zinc-900 px-3 text-[11px] font-bold text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {t.save}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
          {item.kind === "class" && item.classroom_id && onOpenGroup && (
            <button
              type="button"
              onClick={() => onOpenGroup(item)}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-bold text-zinc-900 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              <Users className="h-3.5 w-3.5" />
              {t.open_group}
            </button>
          )}
          {item.kind === "personal" && onEdit && (
            <button
              type="button"
              onClick={() => onEdit(item)}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 text-xs font-bold text-zinc-900 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
            >
              <Pencil className="h-3.5 w-3.5" />
              {t.edit_event_tooltip}
            </button>
          )}
          {item.kind === "personal" && onDelete && (
            <button
              type="button"
              onClick={() => onDelete(item)}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 text-xs font-bold text-rose-700 transition hover:bg-rose-50 dark:border-rose-900/60 dark:bg-zinc-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t.delete}
            </button>
          )}
          {item.kind === "personal" && item.series_id && onDeleteSeries && (
            <button
              type="button"
              onClick={() => onDeleteSeries(item)}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/60 px-3 text-xs font-bold text-rose-700 transition hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-950/50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t.series_delete}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
