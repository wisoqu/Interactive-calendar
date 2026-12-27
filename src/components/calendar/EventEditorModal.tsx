import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  Trash2,
  X,
} from "lucide-react";
import type {
  CalendarEvent,
  ClassMember,
  EventAudience,
  EventColor,
  EventType,
} from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import {
  findEventConflict,
  formatLocalDatePart,
  formatLocalInput,
  getMonthName,
} from "../../utils/calendarDate.ts";
import { AnalogClockPicker } from "./AnalogClockPicker.tsx";
import { EVENT_COLOR_OPTIONS } from "../../utils/eventColors.ts";
import { EVENT_TYPE_OPTIONS, REMINDER_OPTIONS, colorForEventType } from "../../utils/eventTypes.ts";
import { googleCalendarEventUrl } from "../../utils/googleCalendar.ts";

interface EventEditorModalProps {
  open: boolean;
  editingEventId: string | null;
  initialTitle: string;
  initialDesc: string;
  initialStartsAt: string;
  initialEndsAt: string;
  initialColor: EventColor;
  initialEventType: EventType;
  initialAudience: EventAudience;
  initialRecipientIds: string[];
  initialReminderMinutes: number | null;
  initialReminderChannels: Array<"push" | "email">;
  initialAllDay?: boolean;
  members: ClassMember[];
  existingEvents: CalendarEvent[];
  lang: Language;
  t: Translations;
  onClose: () => void;
  onSave: (payload: {
    title: string;
    description: string;
    startsAtIso: string;
    endsAtIso: string;
    color: EventColor;
    eventType: EventType;
    audience: EventAudience;
    recipientIds: string[];
    reminderMinutes: number | null;
    reminderChannels: Array<"push" | "email">;
    allDay: boolean;
    /** IANA zone of the day; a whole-day reminder is anchored at 09:00 there. */
    timezone?: string;
    recurrence?: {
      frequency: "weekly" | "yearly";
      until: string;
      weekdays: number[];
      timezone: string;
    };
  }) => Promise<void>;
  onDelete?: (eventId: string) => void;
}

type ScheduleTarget = "start" | "end";

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function splitLocalValue(value: string, fallbackTime = "10:00"): { date: string; time: string } {
  const fallbackDate = formatLocalDatePart(new Date());
  if (!value || !value.includes("T")) {
    return { date: fallbackDate, time: fallbackTime };
  }
  const [rawDate, rawTime] = value.split("T");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : fallbackDate;
  const time = /^\d{2}:\d{2}/.test(rawTime) ? rawTime.slice(0, 5) : fallbackTime;
  return { date, time };
}

function timeToParts(time: string): { hour: number; minute: number } {
  const [rawHour, rawMinute] = time.split(":");
  const hour = Number(rawHour);
  const minute = Number(rawMinute);
  return {
    hour: Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 10,
    minute: Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0,
  };
}

function shiftLocal(value: string, minutes: number): string {
  const [date, time] = value.split("T");
  const { hour, minute } = timeToParts(time || "10:00");
  const base = new Date(`${date}T${pad(hour)}:${pad(minute)}`);
  if (Number.isNaN(base.getTime())) {
    const now = new Date();
    now.setMinutes(now.getMinutes() + minutes);
    return formatLocalInput(now.toISOString());
  }
  return formatLocalInput(new Date(base.getTime() + minutes * 60000).toISOString());
}

export const EventEditorModal: React.FC<EventEditorModalProps> = ({
  open,
  editingEventId,
  initialTitle,
  initialDesc,
  initialStartsAt,
  initialEndsAt,
  initialColor,
  initialEventType,
  initialAudience,
  initialRecipientIds,
  initialReminderMinutes,
  initialReminderChannels,
  initialAllDay = false,
  members,
  existingEvents,
  lang,
  t,
  onClose,
  onSave,
  onDelete,
}) => {
  const [title, setTitle] = useState(initialTitle);
  const [desc, setDesc] = useState(initialDesc);
  const [startsAt, setStartsAt] = useState(initialStartsAt);
  const [endsAt, setEndsAt] = useState(initialEndsAt);
  const [color, setColor] = useState<EventColor>(initialColor);
  const [eventType, setEventType] = useState<EventType>(initialEventType);
  const [audience, setAudience] = useState<EventAudience>(initialAudience);
  const [recipientIds, setRecipientIds] = useState<string[]>(initialRecipientIds);
  const [reminderMinutes, setReminderMinutes] = useState<number | null>(initialReminderMinutes);
  const [reminderChannels, setReminderChannels] = useState<Array<"push" | "email">>(
    initialReminderChannels
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [allDay, setAllDay] = useState(initialAllDay);
  const [repeatWeekly, setRepeatWeekly] = useState(false);
  const [repeatYearly, setRepeatYearly] = useState(false);
  const [repeatWeekdays, setRepeatWeekdays] = useState<number[]>([]);
  const [repeatUntil, setRepeatUntil] = useState("");

  const [dateTarget, setDateTarget] = useState<ScheduleTarget | null>(null);
  const [clockTarget, setClockTarget] = useState<ScheduleTarget | null>(null);
  const [pickerMonth, setPickerMonth] = useState(new Date());
  const [clockDraft, setClockDraft] = useState({ hour: 10, minute: 0 });

  // Reset form state cleanly every time the modal opens
  useEffect(() => {
    if (!open) return;
    setTitle(initialTitle);
    setDesc(initialDesc);
    setStartsAt(initialStartsAt);
    setEndsAt(initialEndsAt);
    setColor(initialColor);
    setEventType(initialEventType);
    setAudience(initialAudience);
    setRecipientIds(initialRecipientIds);
    setReminderMinutes(initialReminderMinutes);
    setReminderChannels(initialReminderChannels);
    setFormError(null);
    setSubmitting(false);
    setDateTarget(null);
    setClockTarget(null);
    const base = initialStartsAt ? new Date(initialStartsAt) : new Date();
    const safeBase = Number.isNaN(base.getTime()) ? new Date() : base;
    setPickerMonth(safeBase);
    setAllDay(initialAllDay);
    setRepeatWeekly(false);
    setRepeatYearly(false);
    const isoWeekday = safeBase.getDay() === 0 ? 7 : safeBase.getDay();
    setRepeatWeekdays([isoWeekday]);
    const defaultUntil = new Date(safeBase);
    defaultUntil.setDate(defaultUntil.getDate() + 56);
    setRepeatUntil(formatLocalDatePart(defaultUntil));
  }, [
    open,
    editingEventId,
    initialTitle,
    initialDesc,
    initialStartsAt,
    initialEndsAt,
    initialColor,
    initialEventType,
    initialAudience,
    initialRecipientIds,
    initialReminderMinutes,
    initialReminderChannels,
    initialAllDay,
  ]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (clockTarget) {
        setClockTarget(null);
        return;
      }
      if (dateTarget) {
        setDateTarget(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, clockTarget, dateTarget, onClose]);

  const googleUrl = useMemo(
    () =>
      editingEventId
        ? googleCalendarEventUrl({
            title: title.trim(),
            description: desc.trim(),
            starts_at: startsAt,
            ends_at: endsAt,
          })
        : "",
    [editingEventId, title, desc, startsAt, endsAt]
  );
  const startParts = useMemo(() => splitLocalValue(startsAt, "10:00"), [startsAt]);
  const endParts = useMemo(() => splitLocalValue(endsAt, "11:00"), [endsAt]);

  const weekdayLabels = useMemo(() => {
    const formatter = new Intl.DateTimeFormat(localeFor(lang), { weekday: "short" });
    // 1 January 2024 was a Monday.
    return Array.from({ length: 7 }, (_, index) =>
      formatter.format(new Date(2024, 0, 1 + index))
    );
  }, [lang]);

  const formatScheduleDate = (datePart: string): string => {
    const date = new Date(`${datePart}T12:00`);
    if (Number.isNaN(date.getTime())) return datePart;
    return new Intl.DateTimeFormat(localeFor(lang), {
      weekday: "short",
      day: "numeric",
      month: "long",
      year: "numeric",
    }).format(date);
  };

  if (!open) return null;

  const warning =
    startsAt && endsAt
      ? findEventConflict(existingEvents, new Date(startsAt), new Date(endsAt), editingEventId, lang)
      : null;

  const ensureEndAfterStart = (nextStart: string) => {
    const startObj = new Date(nextStart);
    if (Number.isNaN(startObj.getTime())) return;
    const currentEnd = endsAt ? new Date(endsAt) : null;
    if (!currentEnd || Number.isNaN(currentEnd.getTime()) || currentEnd <= startObj) {
      setEndsAt(formatLocalInput(new Date(startObj.getTime() + 60 * 60 * 1000).toISOString()));
    }
  };

  const updateStartTime = (time: string) => {
    const next = `${startParts.date}T${time}`;
    setStartsAt(next);
    ensureEndAfterStart(next);
  };

  const updateStartDate = (date: string) => {
    const next = `${date}T${startParts.time}`;
    setStartsAt(next);
    ensureEndAfterStart(next);
    setDateTarget(null);
  };

  const updateEndTime = (time: string) => {
    setEndsAt(`${endParts.date}T${time}`);
  };

  const updateEndDate = (date: string) => {
    if (date < startParts.date) {
      setFormError(t.event_order_error);
      return;
    }
    setFormError(null);
    setEndsAt(`${date}T${endParts.time}`);
    setDateTarget(null);
  };

  const openClock = (target: ScheduleTarget) => {
    const parts = target === "start" ? startParts : endParts;
    setClockDraft(timeToParts(parts.time));
    setClockTarget(target);
    setDateTarget(null);
  };

  const applyClock = () => {
    const time = `${pad(clockDraft.hour)}:${pad(clockDraft.minute)}`;
    if (clockTarget === "start") updateStartTime(time);
    else if (clockTarget === "end") updateEndTime(time);
    setClockTarget(null);
  };

  const openDatePicker = (target: ScheduleTarget) => {
    const parts = target === "start" ? startParts : endParts;
    const base = new Date(`${parts.date}T12:00`);
    setPickerMonth(Number.isNaN(base.getTime()) ? new Date() : base);
    setDateTarget(target);
    setClockTarget(null);
  };

  const getPickerGridCells = () => {
    const year = pickerMonth.getFullYear();
    const month = pickerMonth.getMonth();
    const startOfMonth = new Date(year, month, 1);
    const endOfMonth = new Date(year, month + 1, 0);
    const totalDays = endOfMonth.getDate();

    let startDay = startOfMonth.getDay();
    startDay = startDay === 0 ? 6 : startDay - 1;

    const cells: Array<{ date: Date; currentMonth: boolean }> = [];
    const prevMonthEnd = new Date(year, month, 0).getDate();
    for (let i = startDay - 1; i >= 0; i--) {
      cells.push({ date: new Date(year, month - 1, prevMonthEnd - i), currentMonth: false });
    }
    for (let i = 1; i <= totalDays; i++) {
      cells.push({ date: new Date(year, month, i), currentMonth: true });
    }
    const rem = 35 - cells.length;
    for (let i = 1; i <= (rem < 0 ? 42 - cells.length : rem); i++) {
      cells.push({ date: new Date(year, month + 1, i), currentMonth: false });
    }
    return cells;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanTitle = title.trim();
    if (cleanTitle.length < 2 || cleanTitle.length > 150) {
      setFormError(t.event_title_error);
      return;
    }

    const s = new Date(startsAt);
    const ex = new Date(endsAt);

    if (Number.isNaN(s.getTime()) || Number.isNaN(ex.getTime())) {
      setFormError(t.event_datetime_error);
      return;
    }

    if (!allDay && ex <= s) {
      setFormError(t.event_order_error);
      return;
    }

    // All-day items live on whole calendar days: UTC midnight plus an exclusive
    // end, exactly what the server and the ICS export expect.
    let startsAtIso = s.toISOString();
    let endsAtIso = ex.toISOString();
    if (allDay) {
      const startMidnight = new Date(`${startParts.date}T00:00:00.000Z`);
      let endMidnight = new Date(`${endParts.date}T00:00:00.000Z`);
      if (Number.isNaN(startMidnight.getTime()) || Number.isNaN(endMidnight.getTime())) {
        setFormError(t.event_datetime_error);
        return;
      }
      if (endMidnight.getTime() <= startMidnight.getTime()) {
        endMidnight = new Date(startMidnight.getTime() + 86_400_000);
      }
      startsAtIso = startMidnight.toISOString();
      endsAtIso = endMidnight.toISOString();
    }

    let recurrence:
      | { frequency: "weekly" | "yearly"; until: string; weekdays: number[]; timezone: string }
      | undefined;
    if (!editingEventId && (repeatWeekly || repeatYearly)) {
      if (repeatWeekly && repeatWeekdays.length === 0) {
        setFormError(t.repeat_need_days);
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(repeatUntil)) {
        setFormError(t.repeat_until_error);
        return;
      }
      const until = new Date(`${repeatUntil}T00:00:00`);
      const first = new Date(`${startParts.date}T00:00:00`);
      if (Number.isNaN(until.getTime()) || Number.isNaN(first.getTime()) || until < first) {
        setFormError(t.repeat_until_error);
        return;
      }
      recurrence = {
        frequency: repeatYearly ? "yearly" : "weekly",
        until: repeatUntil,
        // A yearly celebration has no weekdays; an all-day series is a
        // calendar-date series, so its repetition does not depend on a zone.
        weekdays: repeatYearly ? [] : repeatWeekdays,
        timezone: allDay
          ? "UTC"
          : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      };
    }

    setSubmitting(true);
    try {
      await onSave({
        title: cleanTitle,
        description: desc.trim(),
        startsAtIso,
        endsAtIso,
        color,
        eventType,
        audience,
        recipientIds,
        reminderMinutes,
        reminderChannels,
        allDay,
        timezone: allDay
          ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
          : undefined,
        recurrence,
      });
    } catch (err: any) {
      setFormError(err?.message || t.error_generic);
    } finally {
      setSubmitting(false);
    }
  };

  const renderScheduleCard = (target: ScheduleTarget) => {
    const parts = target === "start" ? startParts : endParts;
    const isStart = target === "start";
    const label = isStart ? t.clock_start : t.clock_end;
    return (
      <div
        id={`event-${target}-card`}
        className={`rounded-2xl border p-3.5 transition ${
          isStart
            ? "border-emerald-600/20 bg-emerald-50/40 dark:border-emerald-500/20 dark:bg-emerald-950/20"
            : "border-rose-600/20 bg-rose-50/40 dark:border-rose-500/20 dark:bg-rose-950/20"
        }`}
      >
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-zinc-600 dark:text-zinc-300">
            <span
              className={`h-2 w-2 rounded-full ${
                isStart ? "bg-emerald-500" : "bg-rose-500"
              }`}
            />
            {label}
          </p>
          {!allDay && (
            <span className="rounded-full bg-white/70 px-2 py-0.5 font-mono text-[10px] font-bold tabular-nums text-zinc-500 shadow-sm dark:bg-zinc-800/70 dark:text-zinc-400">
              {parts.time}
            </span>
          )}
        </div>

        <button
          id={`event-${target}-input`}
          type="button"
          onClick={() => openDatePicker(target)}
          aria-expanded={dateTarget === target}
          aria-controls="event-date-panel"
          className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-zinc-200/90 bg-white/85 px-2.5 py-2 text-start text-[11px] font-bold text-zinc-800 shadow-sm outline-none transition hover:border-zinc-400 focus-visible:ring-2 focus-visible:ring-zinc-900/20 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100"
        >
          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span className="min-w-0 flex-1 truncate">{formatScheduleDate(parts.date)}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        </button>

        {!allDay && (
        <button
          id={`event-${target}-time-btn`}
          type="button"
          onClick={() => openClock(target)}
          aria-expanded={clockTarget === target}
          aria-controls="clock-panel"
          className="group mt-2 flex w-full items-center justify-between gap-2 rounded-xl bg-zinc-900 px-3 py-2.5 text-white shadow-md shadow-zinc-900/15 outline-none transition hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-zinc-900/30 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          <span className="font-mono text-2xl font-extrabold tracking-tight tabular-nums">
            {parts.time}
          </span>
          <span className="flex items-center gap-1.5 text-[10px] font-bold opacity-80">
            <Clock3 className="h-3.5 w-3.5" />
            {t.clock_title}
          </span>
        </button>
        )}
      </div>
    );
  };

  return (
    <div
      id="event-form-overlay"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative max-h-[92dvh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-[24px] border border-white/70 bg-white/90 p-4 py-5 text-zinc-900 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/90 dark:text-zinc-100 sm:max-h-[90vh] sm:rounded-[30px] sm:p-6"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute end-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 focus:outline-none dark:hover:bg-white/10 dark:hover:text-white"
          aria-label={t.close}
        >
          <X className="h-5 w-5" />
        </button>

        <div className="pe-10">
          <h3
            className="text-xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
            id="event-editor-title"
          >
            {editingEventId ? t.edit_event_title : t.create_event_title}
          </h3>
          <p className="mt-0.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t.event_schedule}
          </p>
        </div>

        {formError && (
          <div
            id="event-modal-error-panel"
            className="rounded-2xl border border-red-600/30 bg-red-50/80 p-3 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300"
          >
            {formError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 pt-1">
          <div>
            <label
              htmlFor="event-title-input"
              className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300"
            >
              {t.event_title_label}
            </label>
            <input
              id="event-title-input"
              type="text"
              required
              minLength={2}
              maxLength={150}
              placeholder={t.event_title_placeholder}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="block w-full rounded-xl border border-zinc-200/90 bg-white/80 px-3 py-2 text-sm font-medium text-zinc-900 shadow-sm outline-none transition placeholder-zinc-400 focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
            />
          </div>

          <div>
            <label
              htmlFor="event-desc-input"
              className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300"
            >
              {t.event_desc_label}
            </label>
            <textarea
              id="event-desc-input"
              rows={2}
              maxLength={4000}
              placeholder={t.event_desc_placeholder}
              value={desc}
              onChange={(e) => setDesc(e.target.value)}
              className="block w-full rounded-xl border border-zinc-200/90 bg-white/80 px-3 py-2 text-sm font-medium text-zinc-900 shadow-sm outline-none transition placeholder-zinc-400 focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
            />
          </div>

          {googleUrl && (
            <a
              id="editor-google-link"
              href={googleUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-[#1a73e8] px-3 py-3 text-xs font-extrabold text-white shadow-sm transition hover:bg-[#1765cc]"
            >
              <ExternalLink className="h-4 w-4" />
              {t.calendar_google_add}
            </a>
          )}


          <div>
            <span className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300">
              {t.event_color_label}
            </span>
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label={t.event_color_label}
            >
              {EVENT_COLOR_OPTIONS.map((option) => {
                const selected = option.value === color;
                return (
                  <button
                    key={option.value}
                    type="button"
                    id={`event-color-${option.value}`}
                    aria-pressed={selected}
                    aria-label={t[option.labelKey]}
                    title={t[option.labelKey]}
                    onClick={() => setColor(option.value)}
                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border py-1 ps-1 pe-2.5 text-[10px] font-bold transition ${
                      selected
                        ? "border-zinc-900 bg-zinc-900 text-white shadow-sm dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                        : "border-zinc-200 bg-white/80 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-300 dark:hover:border-zinc-500 dark:hover:text-zinc-100"
                    }`}
                  >
                    <span className={`h-4 w-4 rounded-full ${option.swatch}`} />
                    {t[option.labelKey]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300">
              {t.event_type}
            </span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {EVENT_TYPE_OPTIONS.map((option) => {
                const selected = option.value === eventType;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setEventType(option.value);
                      setColor(colorForEventType(option.value));
                    }}
                    className={`min-h-11 rounded-xl border px-2 py-2 text-[11px] font-bold transition ${
                      selected
                        ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                        : "border-zinc-200 bg-white/80 text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-300"
                    }`}
                  >
                    {t[option.labelKey]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-2xl border border-zinc-200/90 bg-white/70 p-3 dark:border-zinc-700 dark:bg-zinc-800/40">
            <span className="mb-2 block text-xs font-bold text-zinc-700 dark:text-zinc-300">
              {t.audience}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={audience === "class"}
                onClick={() => setAudience("class")}
                className={`min-h-10 rounded-full border px-3 py-1.5 text-[11px] font-bold ${
                  audience === "class"
                    ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                    : "border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300"
                }`}
              >
                {t.audience_class}
              </button>
              <button
                type="button"
                aria-pressed={audience === "subgroup"}
                onClick={() => setAudience("subgroup")}
                className={`min-h-10 rounded-full border px-3 py-1.5 text-[11px] font-bold ${
                  audience === "subgroup"
                    ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                    : "border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300"
                }`}
              >
                {t.audience_subgroup}
              </button>
            </div>

            {audience === "subgroup" && (
              <div className="mt-2.5">
                <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.recipients_hint}
                </p>
                <div className="mt-2 max-h-36 space-y-1 overflow-y-auto rounded-xl border border-zinc-200 bg-white/80 p-1.5 dark:border-zinc-700 dark:bg-zinc-900/60">
                  {members
                    .filter((member) => member.user_id !== undefined)
                    .map((member) => {
                      const checked = recipientIds.includes(member.user_id);
                      return (
                        <label
                          key={member.user_id}
                          className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setRecipientIds((previous) =>
                                checked
                                  ? previous.filter((id) => id !== member.user_id)
                                  : [...previous, member.user_id]
                              )
                            }
                            className="h-3.5 w-3.5 accent-zinc-900 dark:accent-zinc-100"
                          />
                          <span className="truncate">
                            {member.display_name || member.username}
                          </span>
                        </label>
                      );
                    })}
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="event-reminder-select"
                className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300"
              >
                {t.reminder}
              </label>
              <select
                id="event-reminder-select"
                value={reminderMinutes === null ? "none" : String(reminderMinutes)}
                onChange={(event) =>
                  setReminderMinutes(
                    event.target.value === "none" ? null : Number(event.target.value)
                  )
                }
                className="block w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              >
                {REMINDER_OPTIONS.map((option) => (
                  <option
                    key={option.minutes === null ? "none" : option.minutes}
                    value={option.minutes === null ? "none" : String(option.minutes)}
                  >
                    {t[option.labelKey]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300">
                {t.reminder_channels}
              </span>
              <div className="flex flex-wrap gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-800">
                {(["push", "email"] as const).map((channel) => {
                  const checked = reminderChannels.includes(channel);
                  return (
                    <label
                      key={channel}
                      className={`flex items-center gap-1.5 text-[11px] font-bold ${
                        reminderMinutes === null ? "opacity-50" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={reminderMinutes === null}
                        onChange={() =>
                          setReminderChannels((previous) =>
                            checked
                              ? previous.filter((item) => item !== channel)
                              : [...previous, channel]
                          )
                        }
                        className="h-3.5 w-3.5 accent-zinc-900 dark:accent-zinc-100"
                      />
                      {channel === "push" ? t.channel_push : t.channel_email}
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <p className="text-[10px] font-medium text-zinc-400 dark:text-zinc-500">
            {t.timezone_label}: {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </p>


          <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-zinc-200 bg-white/80 px-3 py-2.5 dark:border-zinc-700 dark:bg-zinc-800/70">
            <input
              id="event-all-day"
              type="checkbox"
              checked={allDay}
              onChange={(event) => setAllDay(event.target.checked)}
              className="h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
            />
            <span className="text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
              {t.all_day}
            </span>
            <span className="text-[10px] font-medium text-zinc-400 dark:text-zinc-500">
              {t.all_day_hint}
            </span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {renderScheduleCard("start")}
            {renderScheduleCard("end")}
          </div>

          {!allDay && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
              {t.quick_picker}
            </span>
            {[30, 60, 90].map((minutes) => (
              <button
                key={minutes}
                type="button"
                id={`event-duration-${minutes}`}
                onClick={() => setEndsAt(shiftLocal(startsAt, minutes))}
                className="min-h-10 rounded-full border border-zinc-200 bg-white/80 px-2.5 py-1 text-[10px] font-bold text-zinc-600 transition hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-300"
              >
                +{minutes} {t.clock_minutes}
              </button>
            ))}
          </div>
          )}

          {!editingEventId && (
            <div
              id="event-recurrence-card"
              className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-700 dark:bg-zinc-900/40"
            >
              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    id="event-repeat-weekly"
                    type="checkbox"
                    checked={repeatWeekly}
                    onChange={(event) => {
                      setRepeatWeekly(event.target.checked);
                      if (event.target.checked) setRepeatYearly(false);
                    }}
                    className="h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
                  />
                  <span className="text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
                    {t.repeat_weekly}
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-2.5">
                  <input
                    id="event-repeat-yearly"
                    type="checkbox"
                    checked={repeatYearly}
                    onChange={(event) => {
                      setRepeatYearly(event.target.checked);
                      if (event.target.checked) {
                        setRepeatWeekly(false);
                        // A celebration lives for years, so the default end date
                        // must be far enough out to be useful.
                        const start = new Date(`${startParts.date}T00:00:00`);
                        const fallback = new Date(start);
                        fallback.setFullYear(fallback.getFullYear() + 5);
                        const current = new Date(`${repeatUntil}T00:00:00`);
                        if (
                          Number.isNaN(fallback.getTime()) ||
                          Number.isNaN(current.getTime()) ||
                          current < fallback
                        ) {
                          setRepeatUntil(formatLocalDatePart(fallback));
                        }
                      }
                    }}
                    className="h-4 w-4 accent-zinc-900 dark:accent-zinc-100"
                  />
                  <span className="text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
                    {t.repeat_yearly}
                  </span>
                </label>
              </div>

              {(repeatWeekly || repeatYearly) && (
                <div className="mt-3 space-y-3">
                  {repeatWeekly && (
                  <div>
                    <span className="mb-1.5 block text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
                      {t.repeat_weekdays}
                    </span>
                    <div className="grid grid-cols-7 gap-1">
                      {weekdayLabels.map((label, index) => {
                        const day = index + 1;
                        const active = repeatWeekdays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setRepeatWeekdays((previous) =>
                                active
                                  ? previous.filter((value) => value !== day)
                                  : [...previous, day].sort((a, b) => a - b)
                              )
                            }
                            className={`min-h-10 rounded-lg border text-[10px] font-bold transition ${
                              active
                                ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                            }`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  )}
                  <div>
                    <label
                      htmlFor="event-repeat-until"
                      className="mb-1.5 block text-[11px] font-bold text-zinc-600 dark:text-zinc-300"
                    >
                      {t.repeat_until}
                    </label>
                    <input
                      id="event-repeat-until"
                      type="date"
                      value={repeatUntil}
                      min={startParts.date}
                      onChange={(event) => setRepeatUntil(event.target.value)}
                      className="block w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                    />
                  </div>
                  <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {repeatYearly ? t.repeat_yearly_hint : t.repeat_hint}
                  </p>
                </div>
              )}
            </div>
          )}


          {clockTarget && (
            <div
              id="clock-panel"
              className="rounded-2xl border border-zinc-200/90 bg-white/85 p-4 shadow-sm dark:border-zinc-700/70 dark:bg-zinc-800/50"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
                  <Clock3 className="h-4 w-4" />
                  {clockTarget === "start" ? t.clock_start : t.clock_end}
                </p>
                <span className="font-mono text-[11px] font-bold tabular-nums text-zinc-500 dark:text-zinc-400">
                  {formatScheduleDate(clockTarget === "start" ? startParts.date : endParts.date)}
                </span>
              </div>

              <AnalogClockPicker
                hour={clockDraft.hour}
                minute={clockDraft.minute}
                onChange={(hour, minute) => setClockDraft({ hour, minute })}
                idPrefix="event-clock"
              />

              <div className="mt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setClockTarget(null)}
                  className="rounded-xl border border-zinc-200 bg-white/80 px-3 py-1.5 text-[11px] font-bold text-zinc-600 transition hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  id="clock-done-btn"
                  onClick={applyClock}
                  className="rounded-xl bg-zinc-900 px-4 py-1.5 text-[11px] font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                >
                  {t.clock_done}
                </button>
              </div>
            </div>
          )}

          {dateTarget && (
            <div
              id="event-date-panel"
              className="rounded-2xl border border-zinc-200/90 bg-white/90 p-3.5 shadow-sm dark:border-zinc-700/70 dark:bg-zinc-900/80"
            >
              <div className="mb-3 flex items-center justify-between border-b border-zinc-200 pb-2 dark:border-zinc-800">
                <button
                  type="button"
                  onClick={() =>
                    setPickerMonth(new Date(pickerMonth.getFullYear(), pickerMonth.getMonth() - 1, 1))
                  }
                  className="rounded-lg border border-zinc-200 bg-white/70 p-1 transition hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/70 dark:hover:bg-zinc-800"
                  aria-label={t.previous}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="text-xs font-bold">{getMonthName(pickerMonth, lang)}</span>
                <button
                  type="button"
                  onClick={() =>
                    setPickerMonth(new Date(pickerMonth.getFullYear(), pickerMonth.getMonth() + 1, 1))
                  }
                  className="rounded-lg border border-zinc-200 bg-white/70 p-1 transition hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/70 dark:hover:bg-zinc-800"
                  aria-label={t.next}
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-bold text-zinc-400">
                {weekdayLabels.map((day, index) => (
                  <div key={index}>{day}</div>
                ))}
              </div>

              <div className="grid grid-cols-7 gap-1">
                {getPickerGridCells().map((cell, idx) => {
                  const cellDateStr = formatLocalDatePart(cell.date);
                  const selectedDate = dateTarget === "start" ? startParts.date : endParts.date;
                  const isSelected = cellDateStr === selectedDate;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        if (dateTarget === "start") updateStartDate(cellDateStr);
                        else updateEndDate(cellDateStr);
                      }}
                      className={`min-h-10 rounded-lg border py-1.5 text-center text-xs font-bold tabular-nums transition-colors ${
                        isSelected
                          ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                          : cell.currentMonth
                          ? "border-transparent text-zinc-900 hover:bg-zinc-100 dark:text-zinc-100 dark:hover:bg-zinc-800"
                          : "border-transparent text-zinc-400 dark:text-zinc-600"
                      }`}
                    >
                      {cell.date.getDate()}
                    </button>
                  );
                })}
              </div>

              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const today = formatLocalDatePart(new Date());
                    if (dateTarget === "start") updateStartDate(today);
                    else updateEndDate(today);
                  }}
                  className="rounded-full border border-zinc-200 px-2.5 py-1 text-[10px] font-bold text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  {t.today}
                </button>
              </div>
            </div>
          )}

          {warning && (
            <div
              id="conflict-warning-alert"
              className="flex items-start gap-2 rounded-2xl border border-red-300/70 bg-red-50/80 p-3 text-xs font-semibold text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
              <span>{warning}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-zinc-200/70 pt-4 dark:border-zinc-800/80">
            <div>
              {editingEventId && onDelete && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => onDelete(editingEventId)}
                  className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-xl border border-red-600/30 bg-white/80 px-3 py-2 text-xs font-bold text-red-600 transition hover:bg-red-50 disabled:opacity-40 dark:bg-zinc-900/80 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t.delete}</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-11 cursor-pointer rounded-xl border border-zinc-200 bg-white/80 px-4 py-2 text-xs font-bold text-zinc-700 transition hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {t.cancel}
              </button>
              <button
                id="save-event-btn"
                type="submit"
                disabled={submitting || !title.trim() || !startsAt || !endsAt}
                className="min-h-11 cursor-pointer rounded-xl bg-zinc-900 px-5 py-2 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 focus:outline-none disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {editingEventId ? t.save_changes : t.publish_event}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
