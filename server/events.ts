import type Database from "better-sqlite3";

import { isValidTimeZone, zonedTimeToUtc } from "./recurrence.ts";

export const EVENT_TYPES = ["general", "test", "deadline", "meeting"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
const EVENT_TYPE_SET = new Set<string>(EVENT_TYPES);

export const EVENT_TYPE_COLORS: Record<EventType, string> = {
  general: "zinc",
  test: "rose",
  deadline: "amber",
  meeting: "blue",
};

export type EventAudience = "class" | "subgroup";
export const REMINDER_CHANNELS = ["push", "email"] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];
const REMINDER_CHANNEL_SET = new Set<string>(REMINDER_CHANNELS);

export interface EventExtras {
  recipient_ids: string[];
  going_count: number;
  not_going_count: number;
  my_rsvp: "going" | "not_going" | null;
}

export function normalizeEventType(value: unknown, fallback: EventType = "general"): EventType | null {
  if (value === undefined || value === null || value === "") return fallback;
  return typeof value === "string" && EVENT_TYPE_SET.has(value) ? (value as EventType) : null;
}

/** All-day reminders are anchored to the morning, not to 00:00 UTC. */
export const ALL_DAY_REMINDER_HOUR = 9;

/**
 * Validates an optional event time zone. `undefined` means "nothing was sent",
 * `null` means "sent, but not a usable IANA zone".
 */
export function normalizeEventTimezone(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return isValidTimeZone(trimmed) ? trimmed : null;
}

/**
 * When a reminder for this event becomes due. A timed event is its own instant;
 * an all-day event is anchored to 09:00 in its own zone, because "14 March
 * 00:00 UTC" is 02:00 in Tallinn and 16:00 of the previous day in California.
 * An unknown or missing zone falls back to UTC.
 */
export function reminderAnchorMs(
  startsAtIso: string,
  allDay: unknown,
  timeZone?: string | null
): number {
  const instant = Date.parse(startsAtIso);
  const wholeDay = Number(allDay) === 1 || allDay === true;
  if (!wholeDay || Number.isNaN(instant)) return instant;
  const zone =
    typeof timeZone === "string" && timeZone.trim() && isValidTimeZone(timeZone.trim())
      ? timeZone.trim()
      : "UTC";
  const day = new Date(instant);
  return zonedTimeToUtc(
    day.getUTCFullYear(),
    day.getUTCMonth() + 1,
    day.getUTCDate(),
    ALL_DAY_REMINDER_HOUR,
    0,
    zone
  ).getTime();
}

/**
 * How a push describes when an event starts. An all-day item has no meaningful
 * clock — "14.03 00:00 UTC" reads like a midnight lesson — so it says
 * "14.03.2026 · весь день" instead.
 */
export function describeEventStart(iso: string, allDay: unknown): string {
  const date = new Date(iso);
  const wholeDay = Number(allDay) === 1 || allDay === true;
  if (Number.isNaN(date.getTime())) return wholeDay ? `${iso} · весь день` : iso;
  if (wholeDay) {
    return `${date.toISOString().slice(0, 10).split("-").reverse().join(".")} · весь день`;
  }
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Tri-state flag: `true`/`false` when the value means something, `null` when it
 * does not. Accepts the shapes a browser and a test may send, nothing else.
 */
export function normalizeAllDay(value: unknown, fallback = false): boolean | null {
  if (value === undefined) return fallback;
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false" || value === null) {
    return false;
  }
  return null;
}

/**
 * All-day items live on whole calendar days: UTC midnight plus an exclusive end,
 * the same convention as the ICS `VALUE=DATE` range and the personal calendar.
 * A single-day item therefore ends on the next midnight, and any time of day the
 * client sent is dropped instead of leaking into the day grid.
 */
export function allDayUtcRange(start: Date, end: Date): { starts_at: string; ends_at: string } {
  const startKey = start.toISOString().slice(0, 10);
  const starts_at = `${startKey}T00:00:00.000Z`;
  const endKey = end.toISOString().slice(0, 10);
  let ends_at = `${endKey}T00:00:00.000Z`;
  if (Date.parse(ends_at) <= Date.parse(starts_at)) {
    ends_at = new Date(Date.parse(starts_at) + 86_400_000).toISOString();
  }
  return { starts_at, ends_at };
}

export function normalizeAudience(value: unknown, fallback: EventAudience = "class"): EventAudience | null {
  if (value === undefined || value === null || value === "") return fallback;
  return value === "class" || value === "subgroup" ? value : null;
}

/** `null` means no reminder. Values above a week add no value for a school timetable. */
export function normalizeReminderMinutes(value: unknown, fallback: number | null = null): number | null | undefined {
  if (value === undefined) return fallback;
  if (value === null || value === "" || value === 0 || value === "0") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 10080) return undefined;
  return Math.floor(parsed);
}

export function normalizeReminderChannels(
  value: unknown,
  fallback: ReminderChannel[] = ["push"]
): ReminderChannel[] | null {
  if (value === undefined) return fallback;
  if (!Array.isArray(value)) return null;
  const unique = Array.from(new Set(value));
  if (unique.length === 0) return [];
  if (!unique.every((item) => typeof item === "string" && REMINDER_CHANNEL_SET.has(item))) {
    return null;
  }
  return unique as ReminderChannel[];
}

export function serializeReminderChannels(channels: ReminderChannel[]): string {
  return Array.from(new Set(channels)).join(",");
}

export function parseReminderChannels(raw: string | null | undefined): ReminderChannel[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is ReminderChannel => REMINDER_CHANNEL_SET.has(item));
}

export function parseRecipientIds(value: unknown, max = 500): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const ids = Array.from(new Set(value));
  if (!ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 80)) return null;
  return ids as string[];
}

export function missingRecipientIds(
  db: Database.Database,
  classroomId: string,
  userIds: string[]
): string[] {
  if (userIds.length === 0) return [];
  const placeholders = userIds.map(() => "?").join(", ");
  const found = new Set(
    (
      db
        .prepare(
          `SELECT user_id FROM members WHERE classroom_id = ? AND user_id IN (${placeholders})`
        )
        .all(classroomId, ...userIds) as Array<{ user_id: string }>
    ).map((row) => row.user_id)
  );
  return userIds.filter((id) => !found.has(id));
}

export function replaceEventRecipients(
  db: Database.Database,
  eventId: string,
  audience: EventAudience,
  recipientIds: string[]
): void {
  db.prepare("DELETE FROM event_recipients WHERE event_id = ?").run(eventId);
  if (audience !== "subgroup") return;
  const now = new Date().toISOString();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO event_recipients (event_id, user_id, created_at) VALUES (?, ?, ?)"
  );
  for (const userId of recipientIds) insert.run(eventId, userId, now);
}

/**
 * SQLite rejects statements with too many bound parameters (the limit used to
 * be 999), so a long event list is loaded in chunks instead of one `IN (...)`.
 */
const EXTRAS_CHUNK_SIZE = 400;

/**
 * Recipients and RSVP counters for a list of events.
 *
 * The list is processed in chunks: an earlier version silently truncated the
 * id list to the first 500 events, which meant that in a classroom with a
 * year of lessons the newest events lost their participant counts and, worse,
 * a subgroup event opened in the editor with no recipients and could not be
 * saved at all.
 */
export function loadEventExtras(
  db: Database.Database,
  eventIds: string[],
  viewerId: string
): Map<string, EventExtras> {
  const result = new Map<string, EventExtras>();
  const ids = Array.from(new Set(eventIds));
  if (ids.length === 0) return result;

  for (const id of ids) {
    result.set(id, { recipient_ids: [], going_count: 0, not_going_count: 0, my_rsvp: null });
  }

  for (let offset = 0; offset < ids.length; offset += EXTRAS_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + EXTRAS_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(", ");

    // Only current members are recipients. A stale row must not be returned
    // after someone leaves: the editor would otherwise prefill that removed user
    // and the next PATCH would fail validation.
    const recipients = db
      .prepare(
        `SELECT er.event_id, er.user_id
         FROM event_recipients er
         JOIN events e ON e.id = er.event_id
         JOIN members m ON m.classroom_id = e.classroom_id AND m.user_id = er.user_id
         WHERE er.event_id IN (${placeholders})`
      )
      .all(...chunk) as Array<{ event_id: string; user_id: string }>;
    for (const row of recipients) {
      result.get(row.event_id)?.recipient_ids.push(row.user_id);
    }

    // RSVP counters describe the current audience, not people who have left the
    // classroom. This also keeps the viewer's own RSVP absent after they leave.
    const rsvps = db
      .prepare(
        `SELECT r.event_id, r.status, COUNT(*) AS count,
                MAX(CASE WHEN r.user_id = ? THEN r.status END) AS my_status
         FROM event_rsvps r
         JOIN events e ON e.id = r.event_id
         JOIN members m ON m.classroom_id = e.classroom_id AND m.user_id = r.user_id
         WHERE r.event_id IN (${placeholders})
         GROUP BY r.event_id, r.status`
      )
      .all(viewerId, ...chunk) as Array<{
      event_id: string;
      status: "going" | "not_going";
      count: number;
      my_status: "going" | "not_going" | null;
    }>;
    for (const row of rsvps) {
      const extras = result.get(row.event_id);
      if (!extras) continue;
      if (row.status === "going") extras.going_count = Number(row.count);
      else extras.not_going_count = Number(row.count);
      if (row.my_status) extras.my_rsvp = row.my_status;
    }
  }

  return result;
}

/** Current members who should receive an event, honouring subgroup targeting. */
export function eventRecipientUserIds(
  db: Database.Database,
  event: { id: string; classroom_id: string; audience: string }
): string[] {
  if (event.audience === "subgroup") {
    return (
      db
        .prepare(
          `SELECT er.user_id
           FROM event_recipients er
           JOIN members m ON m.classroom_id = ? AND m.user_id = er.user_id
           WHERE er.event_id = ?`
        )
        .all(event.classroom_id, event.id) as Array<{ user_id: string }>
    ).map((row) => row.user_id);
  }
  return (
    db
      .prepare("SELECT user_id FROM members WHERE classroom_id = ?")
      .all(event.classroom_id) as Array<{ user_id: string }>
  ).map((row) => row.user_id);
}

export function canViewerSeeEvent(
  db: Database.Database,
  event: { id: string; audience: string },
  viewerId: string,
  role: string | undefined
): boolean {
  if (role === "owner" || role === "admin") return true;
  if (event.audience !== "subgroup") return true;
  const row = db
    .prepare("SELECT 1 AS found FROM event_recipients WHERE event_id = ? AND user_id = ?")
    .get(event.id, viewerId) as { found: number } | undefined;
  return Boolean(row);
}

export function eventUid(eventId: string): string {
  return `event-${eventId}@interactive-calendar`;
}
