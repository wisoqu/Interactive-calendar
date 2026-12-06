import type Database from "better-sqlite3";
import { isLeapYear } from "./birthdayDates.ts";
import { isSmtpConfigured, sendBirthdayEmail } from "./mailer.ts";
import { sendPushToUsers } from "./push.ts";

const DEFAULT_TIME_ZONE = "Europe/Tallinn";
const DEFAULT_NOTIFY_HOUR = 9;
const REMINDER_DAYS_BEFORE = 7;

export interface BirthdayNotificationOptions {
  timeZone?: string;
  notifyHour?: number;
}

interface LocalDayParts {
  year: number;
  month: string;
  day: string;
  hour: number;
}

function normalizeTimeZone(raw: string | undefined): string {
  const candidate = (raw || "").trim() || DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    console.error(`[birthdays] unknown BIRTHDAY_TIMEZONE "${candidate}", using ${DEFAULT_TIME_ZONE}`);
    return DEFAULT_TIME_ZONE;
  }
}

function normalizeNotifyHour(raw: number | string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23) return DEFAULT_NOTIFY_HOUR;
  return parsed;
}

function localDayParts(now: Date, timeZone: string): LocalDayParts {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return {
    year: Number(value("year")),
    month: value("month"),
    day: value("day"),
    hour: Number(value("hour")),
  };
}

function notificationTimeZone(options: BirthdayNotificationOptions): string {
  return normalizeTimeZone(options.timeZone ?? process.env.BIRTHDAY_TIMEZONE);
}

function notificationHour(options: BirthdayNotificationOptions): number {
  return normalizeNotifyHour(options.notifyHour ?? process.env.BIRTHDAY_NOTIFY_HOUR);
}

/**
 * Calendar-day arithmetic for the reminder, independent of the server's local
 * time zone. Using the local Y/M/D parts keeps a "week before" reminder on the
 * same calendar date the group sees, including a year boundary.
 */
function addLocalDays(local: LocalDayParts, days: number): LocalDayParts {
  const shifted = new Date(
    Date.UTC(local.year, Number(local.month) - 1, Number(local.day) + days)
  );
  return {
    year: shifted.getUTCFullYear(),
    month: String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    day: String(shifted.getUTCDate()).padStart(2, "0"),
    hour: local.hour,
  };
}

/**
 * One scheduler pass. It runs after the configured local morning hour and
 * notifies peers a week before the birthday, so there is time to prepare a
 * greeting. The delivery ledger is keyed by birthday person, recipient and
 * the birthday's year, which makes restarts and repeated ticks idempotent.
 */
export async function runBirthdayNotifications(
  db: Database.Database,
  now: number | Date = Date.now(),
  options: BirthdayNotificationOptions = {}
): Promise<{ birthdays: number; recipients: number; push: number; email: number }> {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return { birthdays: 0, recipients: 0, push: 0, email: 0 };

  const timeZone = notificationTimeZone(options);
  const notifyHour = notificationHour(options);
  const local = localDayParts(date, timeZone);
  if (local.hour < notifyHour) return { birthdays: 0, recipients: 0, push: 0, email: 0 };

  const target = addLocalDays(local, REMINDER_DAYS_BEFORE);
  const monthDay = `${target.month}-${target.day}`;
  // Feb 29 birthdays are observed on Feb 28 in non-leap years, matching the
  // calendar projection and the ICS feed.
  const monthDays = [monthDay];
  if (monthDay === "02-28" && !isLeapYear(target.year)) monthDays.push("02-29");
  const targetDate = new Date(
    Date.UTC(target.year, Number(target.month) - 1, Number(target.day))
  );
  const shortDate = new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
  }).format(targetDate);
  const monthDayPlaceholders = monthDays.map(() => "?").join(", ");
  const people = db
    .prepare(
      `SELECT id, username, COALESCE(NULLIF(display_name, ''), username) as display_name
       FROM users
       WHERE birth_date IS NOT NULL
         AND length(birth_date) = 10
         AND substr(birth_date, 6, 5) IN (${monthDayPlaceholders})
         AND COALESCE(birthday_visible, 1) = 1`
    )
    .all(...monthDays) as Array<{ id: string; username: string; display_name: string }>;

  let birthdays = 0;
  let recipientCount = 0;
  let pushSent = 0;
  let emailSent = 0;
  const deliveredAt = date.toISOString();
  const insertDelivery = db.prepare(
    `INSERT OR IGNORE INTO birthday_notifications
       (birthday_user_id, recipient_id, year, channel, delivered_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const alreadyDelivered = db.prepare(
    `SELECT 1 AS found FROM birthday_notifications
     WHERE birthday_user_id = ? AND recipient_id = ? AND year = ? AND channel = ?`
  );

  for (const person of people) {
    const recipients = db
      .prepare(
        `SELECT m2.user_id AS recipient_id, MIN(m2.classroom_id) AS classroom_id,
                MAX(u.email) AS email,
                COALESCE(NULLIF(MAX(u.display_name), ''), MAX(u.username)) AS recipient_name,
                MIN(c.name) AS classroom_name
         FROM members m2
         JOIN users u ON u.id = m2.user_id
         JOIN classrooms c ON c.id = m2.classroom_id
         JOIN members owner_membership ON owner_membership.classroom_id = m2.classroom_id
         WHERE owner_membership.user_id = ?
           AND m2.user_id <> ?
         GROUP BY m2.user_id`
      )
      .all(person.id, person.id) as Array<{
      recipient_id: string;
      classroom_id: string;
      email: string | null;
      recipient_name: string;
      classroom_name: string;
    }>;

    const pendingPush = recipients.filter(
      (recipient) =>
        !alreadyDelivered.get(person.id, recipient.recipient_id, target.year, "push")
    );
    const pendingEmail = isSmtpConfigured()
      ? recipients.filter(
          (recipient) =>
            recipient.email &&
            !alreadyDelivered.get(person.id, recipient.recipient_id, target.year, "email")
        )
      : [];
    const pendingIds = new Set([
      ...pendingPush.map((recipient) => recipient.recipient_id),
      ...pendingEmail.map((recipient) => recipient.recipient_id),
    ]);
    if (pendingIds.size === 0) continue;

    birthdays += 1;
    recipientCount += pendingIds.size;
    const classroomId = pendingPush[0]?.classroom_id || pendingEmail[0]?.classroom_id;
    if (pendingPush.length > 0) {
      const result = await sendPushToUsers(
        db,
        pendingPush.map((recipient) => recipient.recipient_id),
        {
          title: `🎂 ${person.display_name}`,
          body: `День рождения через неделю — ${shortDate}`,
          kind: "birthday",
          birthday_user_id: person.id,
          tag: `birthday-${person.id}-${target.year}`,
          url: classroomId
            ? `#/classroom/${encodeURIComponent(classroomId)}/calendar`
            : "#/home",
        }
      ).catch((error) => {
        console.error("[birthdays] push failed:", error);
        return { sent: 0, removed: 0 };
      });
      pushSent += result.sent;

      const ledger = db.transaction(() => {
        for (const recipient of pendingPush) {
          insertDelivery.run(
            person.id,
            recipient.recipient_id,
            target.year,
            "push",
            deliveredAt
          );
        }
      });
      ledger();
    }

    for (const recipient of pendingEmail) {
      if (!recipient.email) continue;
      const ok = await sendBirthdayEmail(
        recipient.email,
        recipient.recipient_name,
        person.display_name,
        recipient.classroom_name
      );
      if (!ok) continue;
      insertDelivery.run(person.id, recipient.recipient_id, target.year, "email", deliveredAt);
      emailSent += 1;
    }
  }

  return { birthdays, recipients: recipientCount, push: pushSent, email: emailSent };
}

export function startBirthdayScheduler(db: Database.Database): () => void {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    void runBirthdayNotifications(db)
      .catch((error) => console.error("[birthdays] scheduler pass failed:", error))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  const first = setTimeout(tick, 20_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
