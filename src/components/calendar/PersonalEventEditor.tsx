import React, { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { CalendarItem, EventColor } from "../../types.ts";
import type { Translations } from "../../store/ThemeLanguageContext.tsx";
import { EVENT_COLOR_OPTIONS } from "../../utils/eventColors.ts";
import { formatLocalDatePart, formatLocalInput } from "../../utils/calendarDate.ts";
import type { PersonalEventPayload } from "../../api/client.ts";

interface PersonalEventEditorProps {
  open: boolean;
  initial?: CalendarItem | null;
  defaultDate?: Date;
  defaultHour?: number;
  t: Translations;
  onClose: () => void;
  onSave: (payload: PersonalEventPayload) => Promise<void>;
}

interface FormState {
  title: string;
  location: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  color: EventColor;
  reminder: number | null;
}

function timePart(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function buildForm(initial: CalendarItem | null | undefined, defaultDate: Date, defaultHour: number): FormState {
  if (initial) {
    const start = new Date(initial.starts_at);
    const end = new Date(initial.ends_at);
    return {
      title: initial.title,
      location: initial.location || "",
      description: initial.description || "",
      date: initial.all_day ? initial.starts_at.slice(0, 10) : formatLocalDatePart(start),
      startTime: initial.all_day ? "09:00" : timePart(start),
      endTime: initial.all_day ? "10:00" : timePart(end),
      allDay: initial.all_day,
      color: initial.color,
      reminder: initial.reminder_minutes ?? null,
    };
  }
  const start = new Date(
    defaultDate.getFullYear(),
    defaultDate.getMonth(),
    defaultDate.getDate(),
    defaultHour,
    0,
    0,
    0
  );
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    title: "",
    location: "",
    description: "",
    date: formatLocalDatePart(start),
    startTime: timePart(start),
    endTime: timePart(end),
    allDay: false,
    color: "blue",
    reminder: null,
  };
}

/**
 * Creates or edits a private event. Kept deliberately small: title, date, two
 * time fields, place, an optional note, a colour and an optional push reminder.
 * Audience and RSVP belong to class events, not to a personal plan.
 */
export const PersonalEventEditor: React.FC<PersonalEventEditorProps> = ({
  open,
  initial,
  defaultDate,
  defaultHour = 10,
  t,
  onClose,
  onSave,
}) => {
  const formKey = `${initial?.id ?? "new"}-${open ? "1" : "0"}`;
  const [form, setForm] = useState<FormState>(() =>
    buildForm(initial, defaultDate ?? new Date(), defaultHour)
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [repeatYearly, setRepeatYearly] = useState(false);
  const [repeatUntil, setRepeatUntil] = useState("");

  useEffect(() => {
    if (!open) return;
    setForm(buildForm(initial, defaultDate ?? new Date(), defaultHour));
    setError(null);
    setBusy(false);
    setRepeatYearly(false);
    const baseDate = initial ? null : defaultDate ?? new Date();
    if (baseDate) {
      const fallback = new Date(baseDate);
      fallback.setFullYear(fallback.getFullYear() + 5);
      setRepeatUntil(`${fallback.getFullYear()}-${String(fallback.getMonth() + 1).padStart(2, "0")}-${String(fallback.getDate()).padStart(2, "0")}`);
    } else {
      setRepeatUntil("");
    }
  }, [formKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const preview = useMemo(() => {
    if (!form.date) return null;
    const start = new Date(`${form.date}T${form.allDay ? "00:00" : form.startTime || "00:00"}:00`);
    const end = form.allDay
      ? new Date(`${form.date}T00:00:00`)
      : new Date(`${form.date}T${form.endTime || "00:00"}:00`);
    return { start, end };
  }, [form.date, form.startTime, form.endTime, form.allDay]);

  if (!open) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!preview) return;
    const title = form.title.trim();
    if (title.length < 2) {
      setError(t.event_title_error);
      return;
    }
    let startsAt = preview.start;
    let endsAt = preview.end;
    if (form.allDay) {
      // All-day items use UTC midnight of the chosen calendar day and an
      // exclusive end, matching the ICS convention and the day/day comparison
      // in `itemOverlapsDay`. A local-midnight instant would shift the item to
      // the previous day east of UTC.
      startsAt = new Date(`${form.date}T00:00:00.000Z`);
      endsAt = new Date(startsAt.getTime() + 86_400_000);
    }
    if (endsAt.getTime() <= startsAt.getTime()) {
      setError(t.error_generic);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Only a fresh personal event asks for a repeat: the already materialised
      // occurrences are edited as ordinary days.
      let recurrence: { frequency: "yearly"; until: string; timezone: string } | undefined;
      if (!initial && repeatYearly) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(repeatUntil) || repeatUntil < form.date) {
          setError(t.repeat_until_error);
          setBusy(false);
          return;
        }
        recurrence = {
          frequency: "yearly",
          until: repeatUntil,
          timezone: form.allDay
            ? "UTC"
            : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        };
      }

      await onSave({
        title,
        description: form.description.trim(),
        location: form.location.trim(),
        starts_at: startsAt.toISOString(),
        ends_at: endsAt.toISOString(),
        all_day: form.allDay,
        color: form.color,
        // The browser knows where the person lives; storing it lets a whole-day
        // reminder arrive at 09:00 their time instead of midnight UTC.
        timezone: form.allDay
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
          : undefined,
        reminder_minutes: form.reminder,
        recurrence,
      });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t.error_generic);
      setBusy(false);
    }
  };

  const inputClass =
    "block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/40 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={initial ? t.edit_event_title : t.create_event_title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={submit}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-[28px] border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:max-w-lg sm:rounded-[28px]"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <div>
            <h2 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
              {initial ? t.edit_event_title : t.add_personal_event}
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              {t.personal_event_hint}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
          <div>
            <label htmlFor="pe-title" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
              {t.event_title_label}
            </label>
            <input
              id="pe-title"
              value={form.title}
              maxLength={150}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              placeholder={t.event_title_placeholder}
              className={inputClass}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="pe-date" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                {t.starts_at.replace(" *", "")}
              </label>
              <input
                id="pe-date"
                type="date"
                value={form.date}
                onChange={(event) => setForm({ ...form, date: event.target.value })}
                className={inputClass}
                required
              />
            </div>
            <div className="flex items-end pb-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={form.allDay}
                  onChange={(event) => setForm({ ...form, allDay: event.target.checked })}
                  className="h-4 w-4 rounded border-zinc-300"
                />
                {t.all_day}
              </label>
            </div>
          </div>

          {!form.allDay && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="pe-start" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                  {t.starts_at.replace(" *", "")}
                </label>
                <input
                  id="pe-start"
                  type="time"
                  value={form.startTime}
                  onChange={(event) => setForm({ ...form, startTime: event.target.value })}
                  className={inputClass}
                  required
                />
              </div>
              <div>
                <label htmlFor="pe-end" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                  {t.ends_at.replace(" *", "")}
                </label>
                <input
                  id="pe-end"
                  type="time"
                  value={form.endTime}
                  onChange={(event) => setForm({ ...form, endTime: event.target.value })}
                  className={inputClass}
                  required
                />
              </div>
            </div>
          )}

          {!initial && (
            <div
              id="personal-repeat-card"
              className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-700 dark:bg-zinc-800/40"
            >
              <label className="flex cursor-pointer items-center gap-2 text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
                <input
                  id="personal-repeat-yearly"
                  type="checkbox"
                  checked={repeatYearly}
                  onChange={(event) => setRepeatYearly(event.target.checked)}
                  className="h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
                />
                {t.repeat_yearly}
              </label>
              {repeatYearly && (
                <div className="mt-2.5 space-y-2">
                  <label
                    htmlFor="personal-repeat-until"
                    className="block text-[11px] font-bold text-zinc-600 dark:text-zinc-300"
                  >
                    {t.repeat_until}
                  </label>
                  <input
                    id="personal-repeat-until"
                    type="date"
                    value={repeatUntil}
                    min={form.date}
                    onChange={(event) => setRepeatUntil(event.target.value)}
                    className={inputClass}
                  />
                  <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.repeat_yearly_hint}
                  </p>
                </div>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor="pe-reminder"
              className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
            >
              {t.reminder}
            </label>
            <select
              id="pe-reminder"
              value={form.reminder ?? ""}
              onChange={(event) =>
                setForm({
                  ...form,
                  reminder: event.target.value === "" ? null : Number(event.target.value),
                })
              }
              className={inputClass}
            >
              <option value="">{t.reminder_none}</option>
              <option value="10">{t.reminder_10m}</option>
              <option value="30">{t.reminder_30m}</option>
              <option value="60">{t.reminder_1h}</option>
              <option value="1440">{t.reminder_1d}</option>
            </select>
          </div>

          <div>
            <label htmlFor="pe-location" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
              {t.location_label}
            </label>
            <input
              id="pe-location"
              value={form.location}
              maxLength={300}
              onChange={(event) => setForm({ ...form, location: event.target.value })}
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="pe-desc" className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
              {t.event_desc_label}
            </label>
            <textarea
              id="pe-desc"
              value={form.description}
              maxLength={4000}
              rows={3}
              onChange={(event) => setForm({ ...form, description: event.target.value })}
              placeholder={t.event_desc_placeholder}
              className={inputClass}
            />
          </div>

          <div>
            <span className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
              {t.event_color_label}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {EVENT_COLOR_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setForm({ ...form, color: option.value })}
                  aria-pressed={form.color === option.value}
                  aria-label={t[option.labelKey]}
                  className={`h-10 min-w-10 rounded-full ${option.swatch} ${
                    form.color === option.value
                      ? "ring-2 ring-zinc-900 ring-offset-2 dark:ring-zinc-100 dark:ring-offset-zinc-900"
                      : "opacity-70 hover:opacity-100"
                  }`}
                />
              ))}
            </div>
          </div>

          {error && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-200">
              {error}
            </p>
          )}
        </div>

        <div className="flex gap-2 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-zinc-200 bg-white px-3 text-xs font-bold text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl bg-zinc-900 px-3 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {busy ? t.saving : initial ? t.save_changes : t.publish_event}
          </button>
        </div>
      </form>
    </div>
  );
};
