import type Database from "better-sqlite3";
import type { EventRecord } from "./types.ts";
import {
  eventRecipientUserIds,
  parseReminderChannels,
  type ReminderChannel,
} from "./events.ts";
import { sendPushToUsers } from "./push.ts";
import { isSmtpConfigured, sendEventReminderEmail } from "./mailer.ts";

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
    const recipients = eventRecipientUserIds(db, event);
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
          url: `#/classroom/${encodeURIComponent(event.classroom_id)}/calendar`,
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
