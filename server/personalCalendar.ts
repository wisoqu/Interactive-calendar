import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { EventExtras } from "./events.ts";
import { loadEventExtras, parseReminderChannels } from "./events.ts";
import { expandIcsEvent, fetchIcsDocument, parseIcsCalendar, type ParsedIcsEvent } from "./ics.ts";

/**
 * The personal calendar is a projection, not a copy.
 *
 * Class events keep their single owner (the classroom) and their audience
 * rules; a person's calendar is built by querying every membership plus the
 * events addressed to that person, adding the person's own `personal_events`
 * and the read-only ICS subscriptions. Only the per-user overlay is stored per
 * person: hidden / pinned / private note. That keeps rights intact (a pupil can
 * never edit or hide an event for somebody else) and avoids duplicating rows.
 */

export const CALENDAR_ITEM_TYPES = ["class", "personal", "external"] as const;
export type CalendarItemType = (typeof CALENDAR_ITEM_TYPES)[number];
const ITEM_TYPE_SET = new Set<string>(CALENDAR_ITEM_TYPES);

export interface CalendarItem {
  kind: CalendarItemType;
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  color: string;
  /** IANA zone of the event's own day; `null` means UTC. */
  timezone: string | null;
  /** Shared id of a yearly personal series, `null` for a one-off item. */
  series_id: string | null;
  source_name: string;
  classroom_id: string | null;
  classroom_name: string | null;
  creator_name: string | null;
  my_rsvp: "going" | "not_going" | null;
  going_count: number;
  not_going_count: number;
  hidden: boolean;
  pinned: boolean;
  note: string | null;
  editable: boolean;
  can_rsvp: boolean;
  source_id: string | null;
  reminder_minutes: number | null;
}

export interface CalendarSourceSummary {
  id: string;
  name: string;
  color: string;
  enabled: boolean;
  last_synced_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  event_count: number;
  created_at: string;
}

interface StateRow {
  item_id: string;
  item_type: CalendarItemType;
  hidden: number;
  pinned: number;
  note: string | null;
}

interface ClassEventRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  creator_id: string;
  creator_name: string | null;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  color: string;
  event_type: string;
  audience: string;
  all_day: number;
  timezone: string | null;
  role: string;
  reminder_minutes: number | null;
}

interface PersonalEventRow {
  id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: number;
  color: string;
  timezone: string | null;
  series_id: string | null;
  reminder_minutes: number | null;
}

interface ExternalEventRow {
  id: string;
  source_id: string;
  source_name: string;
  source_color: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: string;
  ends_at: string;
  all_day: number;
}

function isoOrNow(value: unknown): string {
  const iso = String(value || "");
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function loadStateMap(db: Database.Database, userId: string): Map<string, StateRow> {
  const rows = db
    .prepare(
      `SELECT item_id, item_type, hidden, pinned, note
       FROM calendar_item_state WHERE user_id = ?`
    )
    .all(userId) as StateRow[];
  const map = new Map<string, StateRow>();
  for (const row of rows) map.set(`${row.item_type}:${row.item_id}`, row);
  return map;
}

export interface ListCalendarOptions {
  from: string;
  to: string;
}

/** All items of the person's calendar inside `[from, to]`, hidden ones included. */
export function listCalendarItems(
  db: Database.Database,
  userId: string,
  { from, to }: ListCalendarOptions
): CalendarItem[] {
  const fromIso = isoOrNow(from);
  const toIso = isoOrNow(to);
  const state = loadStateMap(db, userId);

  const classRows = db
    .prepare(
      `SELECT e.id, e.classroom_id, c.name AS classroom_name, e.creator_id,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS creator_name,
              e.title, e.description, e.starts_at, e.ends_at, e.color,
              e.event_type, e.audience, e.all_day, e.timezone, m.role, e.reminder_minutes
       FROM events e
       JOIN classrooms c ON c.id = e.classroom_id
       JOIN members m ON m.classroom_id = e.classroom_id AND m.user_id = ?
       LEFT JOIN users u ON u.id = e.creator_id
       WHERE e.ends_at >= ? AND e.starts_at <= ?
         AND (
           e.audience = 'class'
           OR e.creator_id = ?
           OR EXISTS (
             SELECT 1 FROM event_recipients er
             WHERE er.event_id = e.id AND er.user_id = ?
           )
         )
       ORDER BY e.starts_at ASC
       LIMIT 4000`
    )
    .all(userId, fromIso, toIso, userId, userId) as ClassEventRow[];

  const extras: Map<string, EventExtras> = loadEventExtras(
    db,
    classRows.map((row) => row.id),
    userId
  );

  const personalRows = db
    .prepare(
      `SELECT id, title, description, location, starts_at, ends_at, all_day, color,
              timezone, series_id, reminder_minutes
       FROM personal_events
       WHERE user_id = ? AND ends_at >= ? AND starts_at <= ?
       ORDER BY starts_at ASC
       LIMIT 2000`
    )
    .all(userId, fromIso, toIso) as PersonalEventRow[];

  const externalRows = db
    .prepare(
      `SELECT x.id, x.source_id, s.name AS source_name, s.color AS source_color,
              x.title, x.description, x.location, x.starts_at, x.ends_at, x.all_day
       FROM external_events x
       JOIN calendar_sources s ON s.id = x.source_id
       WHERE x.user_id = ? AND s.enabled = 1
         AND x.ends_at >= ? AND x.starts_at <= ?
       ORDER BY x.starts_at ASC
       LIMIT 4000`
    )
    .all(userId, fromIso, toIso) as ExternalEventRow[];

  const items: CalendarItem[] = [];

  for (const row of classRows) {
    const extra = extras.get(row.id);
    const overlay = state.get(`class:${row.id}`);
    items.push({
      kind: "class",
      id: row.id,
      title: row.title,
      description: row.description || null,
      location: row.classroom_name,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      all_day: Number(row.all_day) === 1,
      color: row.color || "zinc",
      timezone: row.timezone || null,
      series_id: null,
      source_name: row.classroom_name,
      classroom_id: row.classroom_id,
      classroom_name: row.classroom_name,
      creator_name: row.creator_name,
      my_rsvp: extra?.my_rsvp ?? null,
      going_count: extra?.going_count ?? 0,
      not_going_count: extra?.not_going_count ?? 0,
      hidden: Boolean(overlay?.hidden),
      pinned: Boolean(overlay?.pinned),
      note: overlay?.note ?? null,
      editable: row.role === "owner" || row.role === "admin",
      can_rsvp: true,
      source_id: null,
      reminder_minutes: row.reminder_minutes === null ? null : Number(row.reminder_minutes),
    });
  }

  for (const row of personalRows) {
    const overlay = state.get(`personal:${row.id}`);
    items.push({
      kind: "personal",
      id: row.id,
      title: row.title,
      description: row.description || null,
      location: row.location || null,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      all_day: Number(row.all_day) === 1,
      color: row.color || "zinc",
      timezone: row.timezone || null,
      series_id: row.series_id || null,
      source_name: "",
      classroom_id: null,
      classroom_name: null,
      creator_name: null,
      my_rsvp: null,
      going_count: 0,
      not_going_count: 0,
      hidden: Boolean(overlay?.hidden),
      pinned: Boolean(overlay?.pinned),
      note: overlay?.note ?? null,
      editable: true,
      can_rsvp: false,
      source_id: null,
      reminder_minutes: row.reminder_minutes === null ? null : Number(row.reminder_minutes),
    });
  }

  for (const row of externalRows) {
    const overlay = state.get(`external:${row.id}`);
    items.push({
      kind: "external",
      id: row.id,
      title: row.title,
      description: row.description || null,
      location: row.location || null,
      starts_at: row.starts_at,
      ends_at: row.ends_at,
      all_day: Number(row.all_day) === 1,
      color: row.source_color || "violet",
      timezone: null,
      series_id: null,
      source_name: row.source_name,
      classroom_id: null,
      classroom_name: null,
      creator_name: null,
      my_rsvp: null,
      going_count: 0,
      not_going_count: 0,
      hidden: Boolean(overlay?.hidden),
      pinned: Boolean(overlay?.pinned),
      note: overlay?.note ?? null,
      editable: false,
      can_rsvp: false,
      source_id: row.source_id,
      reminder_minutes: null,
    });
  }

  return items.sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
  );
}

/** True when the person may attach hidden/pinned/note state to this item. */
export function canUserTouchItem(
  db: Database.Database,
  userId: string,
  itemType: string,
  itemId: string
): boolean {
  if (!ITEM_TYPE_SET.has(itemType)) return false;
  if (itemType === "personal") {
    return Boolean(
      db
        .prepare("SELECT 1 AS ok FROM personal_events WHERE id = ? AND user_id = ?")
        .get(itemId, userId)
    );
  }
  if (itemType === "external") {
    return Boolean(
      db
        .prepare("SELECT 1 AS ok FROM external_events WHERE id = ? AND user_id = ?")
        .get(itemId, userId)
    );
  }
  const event = db
    .prepare(
      `SELECT e.id, e.audience, e.creator_id, m.role
       FROM events e
       JOIN members m ON m.classroom_id = e.classroom_id AND m.user_id = ?
       WHERE e.id = ?`
    )
    .get(userId, itemId) as
    | { id: string; audience: string; creator_id: string; role: string }
    | undefined;
  if (!event) return false;
  if (event.role === "owner" || event.role === "admin" || event.creator_id === userId) return true;
  if (event.audience !== "subgroup") return true;
  return Boolean(
    db
      .prepare("SELECT 1 AS ok FROM event_recipients WHERE event_id = ? AND user_id = ?")
      .get(itemId, userId)
  );
}

export function setItemState(
  db: Database.Database,
  userId: string,
  itemType: CalendarItemType,
  itemId: string,
  patch: { hidden?: boolean; pinned?: boolean; note?: string | null }
): { hidden: boolean; pinned: boolean; note: string | null } {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO calendar_item_state
       (user_id, item_type, item_id, hidden, pinned, note, updated_at)
     VALUES (?, ?, ?, 0, 0, NULL, ?)
     ON CONFLICT(user_id, item_type, item_id) DO NOTHING`
  ).run(userId, itemType, itemId, now);

  if (patch.hidden !== undefined) {
    db.prepare(
      `UPDATE calendar_item_state SET hidden = ?, updated_at = ?
       WHERE user_id = ? AND item_type = ? AND item_id = ?`
    ).run(patch.hidden ? 1 : 0, now, userId, itemType, itemId);
  }
  if (patch.pinned !== undefined) {
    db.prepare(
      `UPDATE calendar_item_state SET pinned = ?, updated_at = ?
       WHERE user_id = ? AND item_type = ? AND item_id = ?`
    ).run(patch.pinned ? 1 : 0, now, userId, itemType, itemId);
  }
  if (patch.note !== undefined) {
    db.prepare(
      `UPDATE calendar_item_state SET note = ?, updated_at = ?
       WHERE user_id = ? AND item_type = ? AND item_id = ?`
    ).run(patch.note ?? null, now, userId, itemType, itemId);
  }

  const row = db
    .prepare(
      `SELECT hidden, pinned, note FROM calendar_item_state
       WHERE user_id = ? AND item_type = ? AND item_id = ?`
    )
    .get(userId, itemType, itemId) as { hidden: number; pinned: number; note: string | null };
  return { hidden: Boolean(row.hidden), pinned: Boolean(row.pinned), note: row.note ?? null };
}

/** Removes every overlay row that points at a deleted item. */
export function forgetItemState(
  db: Database.Database,
  itemType: CalendarItemType,
  itemIds: string[]
): void {
  if (itemIds.length === 0) return;
  const statement = db.prepare(
    "DELETE FROM calendar_item_state WHERE item_type = ? AND item_id = ?"
  );
  for (const id of itemIds) statement.run(itemType, id);
}

/* -------------------------------------------------------------------------- */
/* Subscriptions (read-only ICS import)                                       */
/* -------------------------------------------------------------------------- */

export interface CalendarSourceRecord {
  id: string;
  user_id: string;
  name: string;
  url: string;
  color: string;
  enabled: number;
  last_synced_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export function listCalendarSources(
  db: Database.Database,
  userId: string
): CalendarSourceSummary[] {
  return (
    db
      .prepare(
        `SELECT s.*, (SELECT COUNT(*) FROM external_events x WHERE x.source_id = s.id) AS event_count
         FROM calendar_sources s
         WHERE s.user_id = ?
         ORDER BY s.created_at ASC`
      )
      .all(userId) as Array<CalendarSourceRecord & { event_count: number }>
  ).map((row) => ({
    id: row.id,
    name: row.name,
    color: row.color,
    enabled: Number(row.enabled) === 1,
    last_synced_at: row.last_synced_at,
    last_sync_status: row.last_sync_status,
    last_error: row.last_error,
    event_count: Number(row.event_count) || 0,
    created_at: row.created_at,
  }));
}

const SYNC_PAST_DAYS = 30;
const SYNC_FUTURE_DAYS = 400;
const MAX_EVENTS_PER_SOURCE = 6000;

function syncWindow(): { from: number; to: number } {
  const now = Date.now();
  return {
    from: now - SYNC_PAST_DAYS * 86_400_000,
    to: now + SYNC_FUTURE_DAYS * 86_400_000,
  };
}

function cleanTitle(value: string): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return (trimmed || "Событие").slice(0, 200);
}

function cleanText(value: string | null, limit: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
}

function occurrencesForEvent(event: ParsedIcsEvent, from: number, to: number) {
  return expandIcsEvent(event, from, to, 400);
}

/**
 * Downloads and replaces the occurrences of one subscription. The URL is a
 * secret and is never logged; errors are stored as a bounded code so a broken
 * feed does not leak its address into the UI or logs.
 */
export type IcsFetcher = (url: string) => Promise<{ body: string; finalUrl: string }>;

export async function syncCalendarSource(
  db: Database.Database,
  userId: string,
  sourceId: string,
  // Injectable for tests: protects the suite from the network while keeping
  // the production path pinned to the SSRF-guarded fetcher.
  fetcher: IcsFetcher = fetchIcsDocument
): Promise<{ ok: boolean; events: number; error: string | null; calendarName: string | null }> {
  const source = db
    .prepare("SELECT * FROM calendar_sources WHERE id = ? AND user_id = ?")
    .get(sourceId, userId) as CalendarSourceRecord | undefined;
  if (!source) return { ok: false, events: 0, error: "NOT_FOUND", calendarName: null };
  const nowIso = new Date().toISOString();

  try {
    const { body } = await fetcher(source.url);
    const parsed = parseIcsCalendar(body);
    const { from, to } = syncWindow();
    const rows: Array<{
      id: string;
      uid: string;
      recurrenceId: string;
      title: string;
      description: string | null;
      location: string | null;
      startsAt: string;
      endsAt: string;
      allDay: number;
    }> = [];

    for (const event of parsed.events) {
      for (const occurrence of occurrencesForEvent(event, from, to)) {
        if (rows.length >= MAX_EVENTS_PER_SOURCE) break;
        const startsAt = occurrence.start.toISOString();
        rows.push({
          id: `ext_${crypto
            .createHash("sha1")
            .update(`${sourceId}|${event.uid}|${occurrence.recurrenceId}|${startsAt}`)
            .digest("hex")
            .slice(0, 32)}`,
          uid: event.uid,
          recurrenceId: occurrence.recurrenceId,
          title: cleanTitle(event.summary),
          description: cleanText(event.description, 4000),
          location: cleanText(event.location, 300),
          startsAt,
          endsAt: occurrence.end.toISOString(),
          allDay: event.allDay ? 1 : 0,
        });
      }
      if (rows.length >= MAX_EVENTS_PER_SOURCE) break;
    }

    db.transaction(() => {
      // A changed recurrence shape (for example a series becoming a single
      // event) produces new deterministic ids. Drop overlay rows of ids that
      // will not exist after this sync, otherwise a pinned/hidden mark would
      // silently point at a deleted row.
      const previousIds = new Set(
        (
          db
            .prepare("SELECT id FROM external_events WHERE source_id = ?")
            .all(sourceId) as Array<{ id: string }>
        ).map((row) => row.id)
      );
      const nextIds = new Set(rows.map((row) => row.id));
      const removedIds = [...previousIds].filter((id) => !nextIds.has(id));
      if (removedIds.length > 0) forgetItemState(db, "external", removedIds);

      db.prepare("DELETE FROM external_events WHERE source_id = ?").run(sourceId);
      const insert = db.prepare(
        `INSERT OR IGNORE INTO external_events
           (id, source_id, user_id, uid, recurrence_id, title, description, location,
            starts_at, ends_at, all_day, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const row of rows) {
        insert.run(
          row.id,
          sourceId,
          userId,
          row.uid,
          row.recurrenceId,
          row.title,
          row.description,
          row.location,
          row.startsAt,
          row.endsAt,
          row.allDay,
          nowIso
        );
      }
      db.prepare(
        `UPDATE calendar_sources
         SET last_synced_at = ?, last_sync_status = 'ok', last_error = NULL, updated_at = ?
         WHERE id = ?`
      ).run(nowIso, nowIso, sourceId);
    })();

    return { ok: true, events: rows.length, error: null, calendarName: parsed.calendarName };
  } catch (error) {
    const code = error instanceof Error ? error.message : "SYNC_FAILED";
    const safeCode = /^[A-Z0-9_]{1,64}$/.test(code) ? code : "SYNC_FAILED";
    db.prepare(
      `UPDATE calendar_sources
       SET last_sync_status = 'error', last_error = ?, last_synced_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(safeCode, nowIso, nowIso, sourceId);
    return { ok: false, events: 0, error: safeCode, calendarName: null };
  }
}

const SOURCE_REFRESH_INTERVAL_MS = 30 * 60 * 1000;

/** Refreshes subscriptions older than the interval. Runs sequentially to keep memory flat. */
export async function refreshStaleCalendarSources(
  db: Database.Database,
  now: number = Date.now()
): Promise<number> {
  const cutoff = new Date(now - SOURCE_REFRESH_INTERVAL_MS).toISOString();
  const stale = db
    .prepare(
      `SELECT id, user_id FROM calendar_sources
       WHERE enabled = 1 AND (last_synced_at IS NULL OR last_synced_at <= ?)
       ORDER BY COALESCE(last_synced_at, '') ASC
       LIMIT 40`
    )
    .all(cutoff) as Array<{ id: string; user_id: string }>;
  let synced = 0;
  for (const source of stale) {
    const result = await syncCalendarSource(db, source.user_id, source.id);
    if (result.ok) synced += 1;
  }
  return synced;
}

export function startCalendarSyncScheduler(db: Database.Database): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void refreshStaleCalendarSources(db)
      .catch((error) => console.error("[calendar] subscription refresh failed:", error))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 5 * 60 * 1000);
  timer.unref();
  const first = setTimeout(tick, 20_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}

/** Hidden items stay silent: a person who hid an event does not want a push. */
export function filterHiddenUsers(
  db: Database.Database,
  eventId: string,
  userIds: string[]
): string[] {
  if (userIds.length === 0) return userIds;
  const placeholders = userIds.map(() => "?").join(", ");
  const hidden = new Set(
    (
      db
        .prepare(
          `SELECT user_id FROM calendar_item_state
           WHERE item_type = 'class' AND item_id = ? AND hidden = 1
             AND user_id IN (${placeholders})`
        )
        .all(eventId, ...userIds) as Array<{ user_id: string }>
    ).map((row) => row.user_id)
  );
  return userIds.filter((id) => !hidden.has(id));
}

/** Reminder/push fan-out must not ping someone who hid the event or said "no". */
export function loadSuppressedReminderUserIds(
  db: Database.Database,
  eventId: string,
  userIds: string[]
): Set<string> {
  const suppressed = new Set<string>();
  if (userIds.length === 0) return suppressed;
  const placeholders = userIds.map(() => "?").join(", ");
  const hiddenRows = db
    .prepare(
      `SELECT user_id FROM calendar_item_state
       WHERE item_type = 'class' AND item_id = ? AND hidden = 1
         AND user_id IN (${placeholders})`
    )
    .all(eventId, ...userIds) as Array<{ user_id: string }>;
  for (const row of hiddenRows) suppressed.add(row.user_id);

  const notGoing = db
    .prepare(
      `SELECT user_id FROM event_rsvps
       WHERE event_id = ? AND status = 'not_going'
         AND user_id IN (${placeholders})`
    )
    .all(eventId, ...userIds) as Array<{ user_id: string }>;
  for (const row of notGoing) suppressed.add(row.user_id);
  return suppressed;
}

/** Reminder channels are event-level today; keep the helper close to the data. */
export function reminderChannelsOf(raw: string | null): string[] {
  return parseReminderChannels(raw);
}
