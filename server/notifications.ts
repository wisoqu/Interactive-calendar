import type Database from "better-sqlite3";
import { sendPushToUsers } from "./push.ts";

interface NotificationArgs {
  db: Database.Database;
  classroomId: string;
  classroomName: string;
  messageId: string;
  senderId: string;
  senderName: string;
  body: string;
}

/**
 * Fire-and-forget: message delivery must never wait for (or fail because of)
 * a push service. Errors are logged, not propagated to the API caller.
 */
export function notifyClassMessage(args: NotificationArgs): void {
  try {
    const { db, classroomId, classroomName, messageId, senderId, senderName, body } = args;
    const recipients = db
      .prepare(
        `SELECT m.user_id
         FROM members m
         WHERE m.classroom_id = ?
           AND m.user_id <> ?
           AND NOT EXISTS (
             SELECT 1 FROM class_chat_mutes mute
             WHERE mute.classroom_id = m.classroom_id
               AND mute.user_id = m.user_id
               AND mute.sender_id = ?
           )`
      )
      .all(classroomId, senderId, senderId) as Array<{ user_id: string }>;

    void sendPushToUsers(
      db,
      recipients.map((row) => row.user_id),
      {
        title: classroomName,
        body: `${senderName}: ${body}`,
        kind: "class",
        classroom_id: classroomId,
        message_id: messageId,
        sender_name: senderName,
        tag: `class-${classroomId}`,
        url: `#/classroom/${encodeURIComponent(classroomId)}/calendar`,
      }
    ).catch((error) => console.error("[push] class notification failed:", error));
  } catch (error) {
    console.error("[push] class notification setup failed:", error);
  }
}

interface DirectNotificationArgs {
  db: Database.Database;
  recipientId: string;
  senderId: string;
  senderName: string;
  body: string;
  messageId: string;
}

export function notifyDirectMessage(args: DirectNotificationArgs): void {
  try {
    const { db, recipientId, senderId, senderName, body, messageId } = args;
    const preference = db
      .prepare(
        "SELECT muted, blocked FROM direct_message_preferences WHERE user_id = ? AND peer_id = ?"
      )
      .get(recipientId, senderId) as { muted: number; blocked: number } | undefined;
    if (preference && (preference.muted === 1 || preference.blocked === 1)) return;

    void sendPushToUsers(db, [recipientId], {
      title: senderName,
      body,
      kind: "direct",
      peer_id: senderId,
      message_id: messageId,
      sender_name: senderName,
      tag: `dm-${senderId}`,
      // A cold start has no service-worker message to receive the peer id, so it
      // travels in the hash and the SPA opens the thread from there.
      url: `#/home?dm=${encodeURIComponent(senderId)}`,
    }).catch((error) => console.error("[push] direct notification failed:", error));
  } catch (error) {
    console.error("[push] direct notification setup failed:", error);
  }
}
