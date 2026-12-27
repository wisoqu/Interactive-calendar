import type Database from "better-sqlite3";
import { sendPushToUsers } from "./push.ts";
import { filterHiddenUsers } from "./personalCalendar.ts";

export interface EventNotificationRow {
  id: string;
  classroom_id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  audience: string;
  creator_id: string;
  all_day?: number;
}

function shortUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * An all-day item has no meaningful clock: "14.03 00:00 UTC" would read like a
 * midnight lesson, so the push says "весь день" and names the date instead.
 */
function describeStart(event: EventNotificationRow): string {
  if (Number(event.all_day) !== 1) return shortUtc(event.starts_at);
  const date = new Date(event.starts_at);
  if (Number.isNaN(date.getTime())) return `${event.starts_at} · весь день`;
  return `${date.toISOString().slice(0, 10).split("-").reverse().join(".")} · весь день`;
}

function send(db: Database.Database, userIds: string[], event: EventNotificationRow, title: string, body: string): void {
  // A person who hid the event in the personal calendar must not receive pushes
  // about it. Hiding is a personal preference and does not change the audience.
  const audience = filterHiddenUsers(db, event.id, userIds);
  if (audience.length === 0) return;
  void sendPushToUsers(db, audience, {
    title,
    body,
    kind: "event",
    event_id: event.id,
    classroom_id: event.classroom_id,
    tag: `event-${event.id}`,
    // The personal calendar is the landing screen: a push opens the same event
    // there instead of dropping the person into a group they may not need.
    url: `#/my?event=${encodeURIComponent(event.id)}`,
  }).catch((error) => console.error("[push] event notification failed:", error));
}

export function notifyEventChanged(
  db: Database.Database,
  event: EventNotificationRow,
  before: EventNotificationRow,
  recipientIds: string[],
  actorId: string,
  recipientsChanged = false
): void {
  const changes: string[] = [];
  if (before.title !== event.title) changes.push(`«${before.title}» → «${event.title}»`);
  if (before.starts_at !== event.starts_at || before.ends_at !== event.ends_at) {
    changes.push(`${describeStart(before)} → ${describeStart(event)}`);
  }
  if ((before.description || "") !== (event.description || "")) changes.push("описание");
  if (before.audience !== event.audience || recipientsChanged) changes.push("адресаты");
  if (changes.length === 0) return;
  send(
    db,
    recipientIds.filter((id) => id !== actorId),
    event,
    `Событие изменено: ${event.title}`,
    changes.join("; ")
  );
}

export function notifyEventCanceled(
  db: Database.Database,
  event: EventNotificationRow,
  recipientIds: string[],
  actorId: string
): void {
  send(
    db,
    recipientIds.filter((id) => id !== actorId),
    event,
    `Событие отменено: ${event.title}`,
    `${describeStart(event)} · отменил(а) организатор`
  );
}

export function notifyEventCreated(
  db: Database.Database,
  event: EventNotificationRow,
  recipientIds: string[],
  actorId: string
): void {
  send(
    db,
    recipientIds.filter((id) => id !== actorId),
    event,
    `Новое событие: ${event.title}`,
    `${describeStart(event)}`
  );
}
