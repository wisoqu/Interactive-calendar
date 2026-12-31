import crypto from "crypto";
import express from "express";
import { publicOrigin } from "../publicOrigin.ts";
import type Database from "better-sqlite3";
import { birthdayDateForYear, nextCalendarDate } from "../birthdayDates.ts";
import type { AppRequest, RateLimitConfig } from "../types.ts";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  createSlidingWindowLimiter,
  installRouteRateLimits,
} from "../middleware.ts";
import { eventUid } from "../events.ts";

interface CalendarRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
}

interface FeedTokenRow {
  token: string;
  user_id: string;
}

interface IcsEventRow {
  id: string;
  classroom_id: string;
  classroom_name: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  all_day: number;
  sequence: number;
  updated_at: string;
}

function tokenValue(): string {
  return crypto.randomBytes(24).toString("base64url");
}

function feedUrl(req: express.Request, token: string): string {
  return `${publicOrigin(req)}/ics/${token}.ics`;
}

function publicFeedPayload(req: express.Request, token: string) {
  return { token, path: `/ics/${token}.ics`, url: feedUrl(req, token) };
}

function issueToken(db: Database.Database, userId: string, rotate: boolean): FeedTokenRow {
  const existing = db
    .prepare("SELECT token, user_id FROM calendar_feed_tokens WHERE user_id = ?")
    .get(userId) as FeedTokenRow | undefined;
  if (existing && !rotate) return existing;
  if (existing && rotate) {
    db.prepare("DELETE FROM calendar_feed_tokens WHERE user_id = ?").run(userId);
  }
  const token = tokenValue();
  db.prepare(
    "INSERT INTO calendar_feed_tokens (token, user_id, created_at) VALUES (?, ?, ?)"
  ).run(token, userId, new Date().toISOString());
  return { token, user_id: userId };
}

export function createCalendarFeedRouter({ db, enableRateLimit, rateLimits }: CalendarRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  const mutateLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 10 },
    enableRateLimit
  );

  router.get("/feed", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const existing = db
      .prepare("SELECT token, user_id FROM calendar_feed_tokens WHERE user_id = ?")
      .get(req.user!.id) as FeedTokenRow | undefined;
    res.json(existing ? publicFeedPayload(req, existing.token) : { token: null, path: null, url: null });
  });

  router.post("/feed", authenticateUser, mutateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const token = issueToken(db, req.user!.id, false);
    res.status(201).json(publicFeedPayload(req, token.token));
  });

  router.post("/feed/rotate", authenticateUser, mutateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const token = issueToken(db, req.user!.id, true);
    res.json(publicFeedPayload(req, token.token));
  });

  router.delete("/feed", authenticateUser, mutateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    db.prepare("DELETE FROM calendar_feed_tokens WHERE user_id = ?").run(req.user!.id);
    res.status(204).end();
  });

  return router;
}

function escapeIcs(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function utcStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "19700101T000000Z";
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function foldLine(line: string): string {
  // RFC 5545 limits a content line to 75 *octets*, not characters. Counting
  // UTF-16 code units would let Cyrillic/Japanese summaries exceed the limit
  // and some calendar clients reject the whole feed.
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 73) return line;
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of line) {
    const charBytes = encoder.encode(char).length;
    if (bytes + charBytes > 73 && current.length > 0) {
      parts.push(current);
      current = " " + char;
      bytes = 1 + charBytes;
    } else {
      current += char;
      bytes += charBytes;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts.join("\r\n");
}

function buildIcs(db: Database.Database, userId: string): string | null {
  const classrooms = db
    .prepare(
      `SELECT c.id, c.name FROM members m JOIN classrooms c ON c.id = m.classroom_id
       WHERE m.user_id = ? ORDER BY c.name ASC`
    )
    .all(userId) as Array<{ id: string; name: string }>;

  // Personal events belong to the person, never to a classroom, but they are
  // part of the person's own calendar export. Without them the feed would be a
  // half-empty copy of the main screen.
  const personalEvents = db
    .prepare(
      `SELECT id, title, description, location, starts_at, ends_at, all_day, updated_at
       FROM personal_events WHERE user_id = ? ORDER BY starts_at ASC LIMIT 2000`
    )
    .all(userId) as Array<{
    id: string;
    title: string;
    description: string | null;
    location: string | null;
    starts_at: string;
    ends_at: string;
    all_day: number;
    updated_at: string;
  }>;

  if (classrooms.length === 0 && personalEvents.length === 0) return null;
  const ids = classrooms.map((classroom) => classroom.id);
  const placeholders = ids.length > 0 ? ids.map(() => "?").join(", ") : "NULL";

  const events = db
    .prepare(
      `SELECT e.id, e.classroom_id, c.name AS classroom_name, e.title, e.description,
              e.starts_at, e.ends_at, e.all_day, e.sequence, e.updated_at
       FROM events e
       JOIN classrooms c ON c.id = e.classroom_id
       WHERE e.classroom_id IN (${placeholders})
         AND (
           e.audience = 'class'
           OR EXISTS (
             SELECT 1 FROM event_recipients er WHERE er.event_id = e.id AND er.user_id = ?
           )
         )
       ORDER BY e.starts_at ASC
       LIMIT 5000`
    )
    .all(...ids, userId) as IcsEventRow[];

  const cancellations = (
    db
      .prepare(
        `SELECT uid, title, starts_at, ends_at, sequence, audience,
                recipient_ids, canceled_at
         FROM event_cancellations
         WHERE classroom_id IN (${placeholders})
           AND canceled_at >= ?
         ORDER BY canceled_at ASC
         LIMIT 2000`
      )
      .all(
        ...ids,
        new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString()
      ) as Array<{
      uid: string;
      title: string;
      starts_at: string;
      ends_at: string;
      sequence: number;
      audience: string;
      recipient_ids: string;
      canceled_at: string;
    }>
  ).filter(
    (event) =>
      event.audience !== "subgroup" || event.recipient_ids.includes(`,${userId},`)
  );

  const birthdays = db
    .prepare(
      `SELECT DISTINCT u.id, u.display_name, u.username, u.birth_date
       FROM users u
       JOIN members m ON m.user_id = u.id
       WHERE m.classroom_id IN (${placeholders})
         AND u.birth_date IS NOT NULL
         AND length(u.birth_date) = 10
         AND u.birthday_visible = 1
       ORDER BY u.display_name ASC`
    )
    .all(...ids) as Array<{
    id: string;
    display_name: string | null;
    username: string;
    birth_date: string;
  }>;

  const lines: Array<string | null> = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Interactive Calendar//RU",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Interactive Calendar",
    "X-WR-TIMEZONE:UTC",
  ];

  for (const event of events) {
    const allDay = Number(event.all_day) === 1;
    lines.push(
      "BEGIN:VEVENT",
      `UID:${eventUid(event.id)}`,
      `DTSTAMP:${utcStamp(event.updated_at)}`,
      allDay
        ? `DTSTART;VALUE=DATE:${event.starts_at.slice(0, 10).replace(/-/g, "")}`
        : `DTSTART:${utcStamp(event.starts_at)}`,
      allDay
        ? `DTEND;VALUE=DATE:${event.ends_at.slice(0, 10).replace(/-/g, "")}`
        : `DTEND:${utcStamp(event.ends_at)}`,
      `SUMMARY:${escapeIcs(event.title)}`,
      event.description ? `DESCRIPTION:${escapeIcs(event.description)}` : null,
      `LOCATION:${escapeIcs(event.classroom_name)}`,
      `SEQUENCE:${Number(event.sequence) || 0}`,
      `LAST-MODIFIED:${utcStamp(event.updated_at)}`,
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  }

  // Birthdays are virtual annual occurrences: one RRULE event per co-member
  // instead of a stored row for every year. Only day and month are exposed.
  const now = new Date();
  const currentYear = now.getUTCFullYear();
  const today = now.toISOString().slice(0, 10);
  for (const person of birthdays) {
    const monthDay = person.birth_date.slice(5);
    let date = birthdayDateForYear(monthDay, currentYear);
    if (date < today) date = birthdayDateForYear(monthDay, currentYear + 1);
    const name = person.display_name || person.username;
    lines.push(
      "BEGIN:VEVENT",
      `UID:birthday-${person.id}@interactive-calendar`,
      `DTSTAMP:${utcStamp(now.toISOString())}`,
      `DTSTART;VALUE=DATE:${date.replace(/-/g, "")}`,
      `DTEND;VALUE=DATE:${nextCalendarDate(date).replace(/-/g, "")}`,
      `SUMMARY:${escapeIcs(`🎂 ${name}`)}`,
      `DESCRIPTION:${escapeIcs(`Birthday: ${name}`)}`,
      "RRULE:FREQ=YEARLY",
      "TRANSP:TRANSPARENT",
      "CATEGORIES:Birthday",
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  }

  for (const event of personalEvents) {
    const allDay = Number(event.all_day) === 1;
    lines.push(
      "BEGIN:VEVENT",
      `UID:personal-${event.id}@interactive-calendar`,
      `DTSTAMP:${utcStamp(event.updated_at)}`,
      allDay
        ? `DTSTART;VALUE=DATE:${event.starts_at.slice(0, 10).replace(/-/g, "")}`
        : `DTSTART:${utcStamp(event.starts_at)}`,
      allDay
        ? `DTEND;VALUE=DATE:${event.ends_at.slice(0, 10).replace(/-/g, "")}`
        : `DTEND:${utcStamp(event.ends_at)}`,
      `SUMMARY:${escapeIcs(event.title)}`,
      event.description ? `DESCRIPTION:${escapeIcs(event.description)}` : null,
      event.location ? `LOCATION:${escapeIcs(event.location)}` : null,
      `LAST-MODIFIED:${utcStamp(event.updated_at)}`,
      "CATEGORIES:Personal",
      "STATUS:CONFIRMED",
      "END:VEVENT"
    );
  }

  for (const event of cancellations) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      `DTSTAMP:${utcStamp(event.canceled_at)}`,
      `DTSTART:${utcStamp(event.starts_at)}`,
      `DTEND:${utcStamp(event.ends_at)}`,
      `SUMMARY:${escapeIcs(event.title)}`,
      `SEQUENCE:${Number(event.sequence) || 1}`,
      "STATUS:CANCELLED",
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return lines.filter((line): line is string => line !== null).map(foldLine).join("\r\n") + "\r\n";
}

/**
 * Wrong feed tokens are logged, but at most once per minute per address: a
 * stale subscription must be findable in the journal, while a scanner must not
 * be able to turn every guess into a log line. The token itself is never
 * printed — it is the secret.
 */
export const FEED_MISS_LOG_WINDOW_MS = 60_000;
const FEED_MISS_LOG_MAX_KEYS = 1_000;

/**
 * Builds the throttle used for the public feed route. It is a factory so the
 * behaviour (one line per address per window, bounded map) can be tested
 * without depending on module state left by earlier requests.
 */
export function createFeedMissLogger(
  windowMs = FEED_MISS_LOG_WINDOW_MS,
  maxKeys = FEED_MISS_LOG_MAX_KEYS
) {
  const seen = new Map<string, number>();
  return {
    note(ip: string, reason: string, now = Date.now()): void {
      const last = seen.get(ip);
      if (last !== undefined && now - last < windowMs) return;
      if (seen.size >= maxKeys) {
        for (const [key, timestamp] of seen) {
          if (now - timestamp >= windowMs) seen.delete(key);
        }
      }
      seen.set(ip, now);
      console.warn(`[ICS] Отклонён запрос ленты с ${ip}: ${reason}`);
    },
    size(): number {
      return seen.size;
    },
  };
}

const feedMissLogger = createFeedMissLogger();

export function createIcsRouter({ db, enableRateLimit, rateLimits }: CalendarRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const feedLimiter = createSlidingWindowLimiter(
    { windowMs: 60_000, max: 120 },
    enableRateLimit,
    (req) => req.ip || "unknown"
  );

  router.get("/:token", feedLimiter, (req, res) => {
    const raw = String(req.params.token).replace(/\.ics$/i, "");
    const clientIp = req.ip || "unknown";
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(raw)) {
      feedMissLogger.note(clientIp, "некорректный формат токена");
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    const token = db
      .prepare("SELECT token, user_id FROM calendar_feed_tokens WHERE token = ?")
      .get(raw) as FeedTokenRow | undefined;
    if (!token) {
      feedMissLogger.note(clientIp, "токен не найден");
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    const ics = buildIcs(db, token.user_id);
    if (ics === null) {
      feedMissLogger.note(clientIp, "пользователь недоступен");
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    db.prepare("UPDATE calendar_feed_tokens SET last_used_at = ? WHERE token = ?").run(
      new Date().toISOString(),
      raw
    );
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    // `?download=1` turns the same secret feed into a one-tap file download for
    // Android/desktop. Subscribed clients keep the inline response.
    const asAttachment = req.query.download === "1" || req.query.download === "true";
    res.setHeader(
      "Content-Disposition",
      `${asAttachment ? "attachment" : "inline"}; filename="interactive-calendar.ics"`
    );
    res.setHeader("Cache-Control", "no-store");
    res.send(ics);
  });

  return router;
}
