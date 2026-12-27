import React, { useEffect, useState } from "react";
import { Bell, CalendarClock, Check, Clock, ExternalLink, Globe2, Layers, Trash2, Users, X } from "lucide-react";
import type { CalendarEvent, RsvpStatus } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { eventColorOption } from "../../utils/eventColors.ts";
import { EVENT_TYPE_OPTIONS, REMINDER_OPTIONS } from "../../utils/eventTypes.ts";
import { getLocalizedApiError } from "../../utils/errorMessages.ts";
import { googleCalendarEventUrl } from "../../utils/googleCalendar.ts";

interface EventViewModalProps {
  event: CalendarEvent | null;
  lang: Language;
  t: Translations;
  onClose: () => void;
  onRsvp: (status: RsvpStatus | null) => Promise<void>;
  onDeleteSeries?: (eventId: string) => void;
}

export const EventViewModal: React.FC<EventViewModalProps> = ({
  event,
  lang,
  t,
  onClose,
  onRsvp,
  onDeleteSeries,
}) => {
  const [saving, setSaving] = useState(false);
  const [rsvpError, setRsvpError] = useState<string | null>(null);

  useEffect(() => {
    if (!event) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [event, onClose]);

  useEffect(() => {
    setRsvpError(null);
  }, [event?.id]);

  if (!event) return null;

  const locale = localeFor(lang);
  const colorStyle = eventColorOption(event.color);
  const typeOption =
    EVENT_TYPE_OPTIONS.find((option) => option.value === (event.event_type || "general")) ||
    EVENT_TYPE_OPTIONS[0];
  const googleUrl = googleCalendarEventUrl(event);
  const reminderOption = REMINDER_OPTIONS.find(
    (option) => option.minutes === (event.reminder_minutes ?? null)
  );

  const submitRsvp = async (next: RsvpStatus | null) => {
    setSaving(true);
    setRsvpError(null);
    try {
      await onRsvp(next);
    } catch (err) {
      setRsvpError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setSaving(false);
    }
  };

  const toggleRsvp = (status: RsvpStatus) => {
    const next = event.my_rsvp === status ? null : status;
    void submitRsvp(next);
  };

  return (
    <div
      id="event-details-overlay"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-[28px] border border-white/70 bg-white/85 p-5 text-zinc-900 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85 dark:text-zinc-100 sm:p-6"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute end-4 top-4 inline-flex h-11 w-11 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 focus:outline-none dark:hover:bg-white/10 dark:hover:text-zinc-100"
          aria-label={t.close}
        >
          <X className="h-5 w-5" />
        </button>

        <div className="flex items-center gap-2 pe-6">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colorStyle.dot}`} />
          <h3 dir="auto" className="min-w-0 text-lg font-extrabold tracking-tight">{event.title}</h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[10px] font-bold text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
            {t[typeOption.labelKey]}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[10px] font-bold text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            <Users className="h-3 w-3" />
            {event.audience === "subgroup" ? t.audience_subgroup : t.audience_class}
          </span>
          {event.reminder_minutes !== null && event.reminder_minutes !== undefined && (
            <span className="inline-flex items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-[10px] font-bold text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
              <Bell className="h-3 w-3" />
              {reminderOption ? t[reminderOption.labelKey] : `${event.reminder_minutes} min`}
            </span>
          )}
        </div>

        <div className="space-y-1.5 rounded-2xl border border-zinc-200/80 bg-white/60 px-3 py-3 text-xs text-zinc-600 dark:border-zinc-700/70 dark:bg-zinc-800/40 dark:text-zinc-300">
          <div className="flex items-center gap-2 font-mono font-semibold tabular-nums">
            <Clock className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span>
              {event.all_day ? (
                <>
                  {new Date(event.starts_at).toLocaleDateString(locale, {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })}
                  {" — "}
                  {new Date(new Date(event.ends_at).getTime() - 1).toLocaleDateString(locale, {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })}
                  {` · ${t.all_day}`}
                </>
              ) : (
                <>
                  {new Date(event.starts_at).toLocaleString(locale, {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  {" — "}
                  {new Date(event.ends_at).toLocaleString(locale, {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </>
              )}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Globe2 className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span>
              {t.timezone_label}: {Intl.DateTimeFormat().resolvedOptions().timeZone}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <CalendarClock className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
            <span>
              {t.by}:{" "}
              <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                {event.creator_display_name || event.creator_username}
              </span>
            </span>
          </div>
        </div>

        <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          {event.description || t.no_description}
        </p>

        {googleUrl && (
          <a
            id="event-google-link"
            href={googleUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[#1a73e8] px-3 py-2.5 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-[#1765cc]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {t.calendar_google_add}
          </a>
        )}

        {rsvpError && (
          <p className="rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-[11px] font-semibold text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
            {rsvpError}
          </p>
        )}

        <div className="space-y-2 rounded-2xl border border-zinc-200/80 bg-white/60 p-3 dark:border-zinc-700/70 dark:bg-zinc-800/40">
          <p className="text-[10px] font-bold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
            {t.audience}: {t.rsvp_going} / {t.rsvp_not_going}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={saving}
              aria-pressed={event.my_rsvp === "going"}
              onClick={() => toggleRsvp("going")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11px] font-bold transition disabled:opacity-60 ${
                event.my_rsvp === "going"
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-emerald-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              }`}
            >
              <Check className="h-3.5 w-3.5" />
              {t.rsvp_going}
              <span className="tabular-nums opacity-80">({event.going_count ?? 0})</span>
            </button>
            <button
              type="button"
              disabled={saving}
              aria-pressed={event.my_rsvp === "not_going"}
              onClick={() => toggleRsvp("not_going")}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-[11px] font-bold transition disabled:opacity-60 ${
                event.my_rsvp === "not_going"
                  ? "border-rose-600 bg-rose-600 text-white"
                  : "border-zinc-200 bg-white text-zinc-700 hover:border-rose-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              }`}
            >
              <X className="h-3.5 w-3.5" />
              {t.rsvp_not_going}
              <span className="tabular-nums opacity-80">({event.not_going_count ?? 0})</span>
            </button>
          </div>
          <p className="text-center text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.rsvp_going_count.replace("{n}", String(event.going_count ?? 0))}
            {" · "}
            {t.rsvp_not_going_count.replace("{n}", String(event.not_going_count ?? 0))}
          </p>
        </div>

        {event.series_id && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/80 bg-white/60 p-3 dark:border-zinc-700/70 dark:bg-zinc-800/40">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              <Layers className="h-3.5 w-3.5" />
              {t.series_badge}
            </span>
            {onDeleteSeries && (
              <button
                type="button"
                onClick={() => onDeleteSeries(event.id)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-red-200 px-3 py-1.5 text-[10px] font-bold text-red-600 transition hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t.series_delete}
              </button>
            )}
          </div>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-2xl bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
