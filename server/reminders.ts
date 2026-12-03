import type Database from "better-sqlite3";
import type { EventRecord } from "./types.ts";
import {
  eventRecipientUserIds,
  parseReminderChannels,
  type ReminderChannel,
} from "./events.ts";
import { sendPushToUsers } from "./push.ts";
import { isSmtpConfigured, sendEventReminderEmail } from "./mailer.ts";
import { loadSuppressedReminderUserIds } from "./personalCalendar.ts";

const REMINDER_LOOKBACK_MS = 10 * 60 * 1000;
const REMINDER_LOOKAHEAD_MS = 8 * 24 * 60 * 60 * 1000;

type ReminderEvent = EventRecord & { classroom_name: string };

function shortUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function alreadyDelivered(
  db: Database.Database,
  eventId: string,
  userId: string,
  offset: number,
  channel: ReminderChannel
): boolean {
  const row = db
    .prepare(
      `SELECT 1 AS found FROM event_reminder_deliveries
       WHERE event_id = ? AND user_id = ? AND offset_minutes = ? AND channel = ?`
    )
    .get(eventId, userId, offset, channel) as { found: number } | undefined;
  return Boolean(row);
}

function markDelivered(
  db: Database.Database,
  eventId: string,
  userId: string,
  offset: number,
  channel: ReminderChannel
): void {
  db.prepare(
    `INSERT OR IGNORE INTO event_reminder_deliveries
       (event_id, user_id, offset_minutes, channel, sent_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(eventId, userId, offset, channel, new Date().toISOString());
}


function personalReminderDelivered(
  db: Database.Database,
  eventId: string,
  userId: string,
  offset: number
): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 AS found FROM personal_reminder_deliveries
         WHERE event_id = ? AND user_id = ? AND offset_minutes = ? AND channel = 'push'`
      )
      .get(eventId, userId, offset)
  );
}

function markPersonalReminderDelivered(
  db: Database.Database,
  eventId: string,
  userId: string,
  offset: number
): void {
  db.prepare(
    `INSERT OR IGNORE INTO personal_reminder_deliveries
       (event_id, user_id, offset_minutes, channel, sent_at)
     VALUES (?, ?, ?, 'push', ?)`
  ).run(eventId, userId, offset, new Date().toISOString());
}

/**
 * One pass of the reminder engine. Deterministic `now` keeps it testable and
 * the delivery primary key makes restarts idempotent.
 */
export async function runDueReminders(
  db: Database.Database,
  now: number = Date.now()
): Promise<{ events: number; push: number; email: number }> {
  const events = db
    .prepare(
      `SELECT e.*, c.name AS classroom_name
       FROM events e
       JOIN classrooms c ON c.id = e.classroom_id
       WHERE e.reminder_minutes IS NOT NULL
         AND e.starts_at >= ?
         AND e.starts_at <= ?
       ORDER BY e.starts_at ASC`
    )
    .all(
      new Date(now - REMINDER_LOOKBACK_MS).toISOString(),
      new Date(now + REMINDER_LOOKAHEAD_MS).toISOString()
    ) as ReminderEvent[];

  let sentEvents = 0;
  let pushSent = 0;
  let emailSent = 0;

  for (const event of events) {
    const offset = Number(event.reminder_minutes);
    if (!Number.isFinite(offset) || offset < 1) continue;
    const startsAt = new Date(event.starts_at).getTime();
    if (!Number.isFinite(startsAt)) continue;
    const reminderAt = startsAt - offset * 60_000;
    if (reminderAt > now) continue;
    if (startsAt <= now - REMINDER_LOOKBACK_MS) continue;

    const channels = parseReminderChannels(event.reminder_channels);
    if (channels.length === 0) continue;
    // Hidden events and "не приду" silence reminders for that person only; the
    // event itself and its participant counts stay untouched.
    const audience = eventRecipientUserIds(db, event);
    const suppressed = loadSuppressedReminderUserIds(db, event.id, audience);
    const recipients = audience.filter((id) => !suppressed.has(id));
    if (recipients.length === 0) continue;

    let deliveredSomething = false;
    if (channels.includes("push")) {
      const pending = recipients.filter(
        (userId) => !alreadyDelivered(db, event.id, userId, offset, "push")
      );
      if (pending.length > 0) {
        await sendPushToUsers(db, pending, {
          title: `Напоминание: ${event.title}`,
          body: `${shortUtc(event.starts_at)} · ${event.classroom_name}`,
          kind: "event",
          event_id: event.id,
          classroom_id: event.classroom_id,
          tag: `event-reminder-${event.id}-${offset}`,
          url: `#/my?event=${encodeURIComponent(event.id)}`,
        }).catch((error) => console.error("[push] reminder failed:", error));
        for (const userId of pending) {
          markDelivered(db, event.id, userId, offset, "push");
          pushSent += 1;
        }
        deliveredSomething = true;
      }
    }

    if (channels.includes("email") && isSmtpConfigured()) {
      const pending = recipients.filter(
        (userId) => !alreadyDelivered(db, event.id, userId, offset, "email")
      );
      for (const userId of pending) {
        const user = db
          .prepare("SELECT username, display_name, email FROM users WHERE id = ?")
          .get(userId) as
          | { username: string; display_name: string | null; email: string | null }
          | undefined;
        if (!user?.email) continue;
        const ok = await sendEventReminderEmail(
          user.email,
          user.display_name || user.username,
          event.classroom_name,
          event.title,
          event.starts_at,
          offset
        );
        if (ok) {
          markDelivered(db, event.id, userId, offset, "email");
          emailSent += 1;
        }
      }
    }

    if (deliveredSomething) sentEvents += 1;
  }

  // Personal events have exactly one recipient: their owner. The overlay row is
  // the only thing that can silence them — there is no RSVP and no audience.
  const personal = db
    .prepare(
      `SELECT p.id, p.user_id, p.title, p.starts_at, p.reminder_minutes,
              COALESCE(s.hidden, 0) AS hidden
       FROM personal_events p
       LEFT JOIN calendar_item_state s
         ON s.user_id = p.user_id AND s.item_type = 'personal' AND s.item_id = p.id
       WHERE p.reminder_minutes IS NOT NULL
         AND p.starts_at >= ? AND p.starts_at <= ?
       ORDER BY p.starts_at ASC`
    )
    .all(
      new Date(now - REMINDER_LOOKBACK_MS).toISOString(),
      new Date(now + REMINDER_LOOKAHEAD_MS).toISOString()
    ) as Array<{
    id: string;
    user_id: string;
    title: string;
    starts_at: string;
    reminder_minutes: number;
    hidden: number;
  }>;

  for (const event of personal) {
    if (Number(event.hidden) === 1) continue;
    const offset = Number(event.reminder_minutes);
    if (!Number.isFinite(offset) || offset < 1) continue;
    const startsAt = new Date(event.starts_at).getTime();
    if (!Number.isFinite(startsAt)) continue;
    if (startsAt - offset * 60_000 > now) continue;
    if (startsAt <= now - REMINDER_LOOKBACK_MS) continue;
    if (personalReminderDelivered(db, event.id, event.user_id, offset)) continue;

    await sendPushToUsers(db, [event.user_id], {
      title: `Напоминание: ${event.title}`,
      body: shortUtc(event.starts_at),
      kind: "event",
      event_id: event.id,
      tag: `personal-reminder-${event.id}-${offset}`,
      url: `#/my?event=${encodeURIComponent(event.id)}`,
    }).catch((error) => console.error("[push] personal reminder failed:", error));

    markPersonalReminderDelivered(db, event.id, event.user_id, offset);
    pushSent += 1;
    sentEvents += 1;
  }

  return { events: sentEvents, push: pushSent, email: emailSent };
}

export function startReminderScheduler(db: Database.Database): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runDueReminders(db)
      .catch((error) => console.error("[reminders] scheduler pass failed:", error))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  const first = setTimeout(tick, 10_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
