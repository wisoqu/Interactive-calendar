/**
 * Weekly recurrence for classroom schedules.
 *
 * Series are materialised into ordinary events at creation time: every lesson
 * is a normal row with its own id, reminders, RSVP and ICS UID. That keeps the
 * read path unchanged, lets a teacher cancel or move a single lesson, and makes
 * the feed understandable to Google/Apple. The trade-off is an explicit bound
 * on how far ahead a series is generated.
 */

export interface RecurrenceInput {
  /** Inclusive last calendar day, `YYYY-MM-DD`, in the creator's time zone. */
  until: string;
  /** ISO weekdays: 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  /** IANA zone of the author; keeps 09:00 at 09:00 across DST. */
  timezone: string;
}

export interface RecurrenceOccurrence {
  starts_at: string;
  ends_at: string;
}

export const MAX_SERIES_DAYS = 190;
export const MAX_SERIES_OCCURRENCES = 200;

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsInZone(date: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
    second: value("second"),
  };
}

function zoneOffsetMs(date: Date, timeZone: string): number {
  const wall = partsInZone(date, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - date.getTime();
}

/** Converts a wall-clock time in `timeZone` to the matching UTC instant. */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset = zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess - offset);
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function isoWeekday(year: number, month: number, day: number): number {
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = Sunday
  return weekday === 0 ? 7 : weekday;
}

export function parseRecurrence(
  raw: unknown
): { ok: true; recurrence: RecurrenceInput } | { ok: false; code: string; detail: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, code: "INVALID_RECURRENCE", detail: "Некорректное правило повторения." };
  }
  const value = raw as Record<string, unknown>;
  const allowed = new Set(["until", "weekdays", "timezone"]);
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    return { ok: false, code: "UNKNOWN_FIELD", detail: "Неизвестное поле в правиле повторения." };
  }
  if (typeof value.until !== "string" || !isValidDateKey(value.until)) {
    return {
      ok: false,
      code: "INVALID_RECURRENCE",
      detail: "Укажите дату окончания повторения в формате ГГГГ-ММ-ДД.",
    };
  }
  if (
    !Array.isArray(value.weekdays) ||
    value.weekdays.length === 0 ||
    value.weekdays.length > 7 ||
    value.weekdays.some(
      (day) => typeof day !== "number" || !Number.isInteger(day) || day < 1 || day > 7
    )
  ) {
    return {
      ok: false,
      code: "INVALID_RECURRENCE",
      detail: "Выберите хотя бы один день недели (1 — понедельник, 7 — воскресенье).",
    };
  }
  const timezone =
    typeof value.timezone === "string" && value.timezone.trim() ? value.timezone.trim() : "UTC";
  if (!isValidTimeZone(timezone)) {
    return { ok: false, code: "INVALID_RECURRENCE", detail: "Неизвестный часовой пояс." };
  }
  return {
    ok: true,
    recurrence: {
      until: value.until,
      weekdays: Array.from(new Set(value.weekdays as number[])).sort((a, b) => a - b),
      timezone,
    },
  };
}

/**
 * Expands a first occurrence into a weekly series. The first event remains the
 * anchor: its local weekday and wall-clock time are reused for every occurrence.
 */
export function expandRecurrence(
  startsAtIso: string,
  endsAtIso: string,
  recurrence: RecurrenceInput
): { ok: true; occurrences: RecurrenceOccurrence[] } | { ok: false; code: string; detail: string } {
  const start = new Date(startsAtIso);
  const end = new Date(endsAtIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return { ok: false, code: "INVALID_EVENT_RANGE", detail: "Некорректное время события." };
  }
  const durationMs = end.getTime() - start.getTime();
  const anchor = partsInZone(start, recurrence.timezone);
  const anchorKey = Date.UTC(anchor.year, anchor.month - 1, anchor.day);
  const untilParts = recurrence.until.split("-").map(Number);
  const untilKey = Date.UTC(untilParts[0], untilParts[1] - 1, untilParts[2]);
  if (untilKey < anchorKey) {
    return {
      ok: false,
      code: "INVALID_RECURRENCE",
      detail: "Дата окончания повторения должна быть не раньше первого события.",
    };
  }
  if (untilKey - anchorKey > MAX_SERIES_DAYS * 86_400_000) {
    return {
      ok: false,
      code: "RECURRENCE_TOO_LONG",
      detail: `Серия не может длиться дольше ${MAX_SERIES_DAYS} дней.`,
    };
  }

  const weekdays = new Set(recurrence.weekdays);
  const occurrences: RecurrenceOccurrence[] = [];
  for (let dayMs = anchorKey; dayMs <= untilKey; dayMs += 86_400_000) {
    const date = new Date(dayMs);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    if (!weekdays.has(isoWeekday(year, month, day))) continue;
    const occurrenceStart = zonedTimeToUtc(
      year,
      month,
      day,
      anchor.hour,
      anchor.minute,
      recurrence.timezone
    );
    // The first occurrence keeps its exact original instant (including seconds).
    const starts_at = dayMs === anchorKey ? start.toISOString() : occurrenceStart.toISOString();
    const occurrenceEnds = new Date(new Date(starts_at).getTime() + durationMs);
    occurrences.push({ starts_at, ends_at: occurrenceEnds.toISOString() });
    if (occurrences.length >= MAX_SERIES_OCCURRENCES) break;
  }

  if (occurrences.length === 0) {
    return {
      ok: false,
      code: "INVALID_RECURRENCE",
      detail: "В выбранном диапазоне нет ни одного дня недели для повторения.",
    };
  }
  return { ok: true, occurrences };
}
