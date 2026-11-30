import type Database from "better-sqlite3";
import { sendPushToUsers } from "./push.ts";

export interface EventNotificationRow {
  id: string;
  classroom_id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  audience: string;
  creator_id: string;
}

function shortUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function send(db: Database.Database, userIds: string[], event: EventNotificationRow, title: string, body: string): void {
  if (userIds.length === 0) return;
  void sendPushToUsers(db, userIds, {
    title,
    body,
    kind: "event",
    event_id: event.id,
    classroom_id: event.classroom_id,
    tag: `event-${event.id}`,
    url: `#/classroom/${encodeURIComponent(event.classroom_id)}/calendar`,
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
    changes.push(`${shortUtc(before.starts_at)} → ${shortUtc(event.starts_at)}`);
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
    `${shortUtc(event.starts_at)} · отменил(а) организатор`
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
    `${shortUtc(event.starts_at)}`
  );
}
