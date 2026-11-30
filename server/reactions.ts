import type Database from "better-sqlite3";
import { avatarUrlFor } from "./db.ts";

export const REACTION_CODES = ["like", "heart", "laugh", "wow", "sad", "party"] as const;
export type ReactionCode = (typeof REACTION_CODES)[number];
const REACTION_SET = new Set<string>(REACTION_CODES);

export function isReactionCode(value: unknown): value is ReactionCode {
  return typeof value === "string" && REACTION_SET.has(value);
}

export interface ReactionUser {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
}

export interface ReactionSummary {
  reaction: ReactionCode;
  count: number;
  me: boolean;
  users: ReactionUser[];
}

export interface ReadReceipt {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  read_at: string;
}

export type ReactionScope = "class" | "direct";

const REACTION_TABLE: Record<ReactionScope, string> = {
  class: "class_message_reactions",
  direct: "direct_message_reactions",
};

interface ReactionRow {
  message_id: string;
  reaction: string;
  user_id: string;
  display_name: string;
  avatar_version: number | null;
}

/**
 * One aggregate query per message page. `users` is capped so a page of 100
 * messages cannot become an unbounded JSON payload; `count` remains exact.
 */
export function loadReactionSummaries(
  db: Database.Database,
  scope: ReactionScope,
  messageIds: string[],
  viewerId: string
): Map<string, ReactionSummary[]> {
  const result = new Map<string, ReactionSummary[]>();
  if (messageIds.length === 0) return result;
  const ids = Array.from(new Set(messageIds)).slice(0, 200);
  const placeholders = ids.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT r.message_id, r.reaction, r.user_id,
              COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') AS display_name,
              u.avatar_version
       FROM ${REACTION_TABLE[scope]} r
       JOIN users u ON u.id = r.user_id
       WHERE r.message_id IN (${placeholders})
       ORDER BY r.created_at ASC`
    )
    .all(...ids) as ReactionRow[];

  const byMessage = new Map<string, Map<ReactionCode, ReactionSummary>>();
  for (const row of rows) {
    const reaction = isReactionCode(row.reaction) ? row.reaction : null;
    if (!reaction) continue;
    let reactions = byMessage.get(row.message_id);
    if (!reactions) {
      reactions = new Map();
      byMessage.set(row.message_id, reactions);
    }
    let summary = reactions.get(reaction);
    if (!summary) {
      summary = { reaction, count: 0, me: false, users: [] };
      reactions.set(reaction, summary);
    }
    summary.count += 1;
    if (row.user_id === viewerId) summary.me = true;
    if (summary.users.length < 12) {
      summary.users.push({
        user_id: row.user_id,
        display_name: row.display_name,
        avatar_url: avatarUrlFor(row.user_id, row.avatar_version),
      });
    }
  }

  for (const [messageId, reactions] of byMessage.entries()) {
    result.set(
      messageId,
      REACTION_CODES.flatMap((code) => {
        const summary = reactions.get(code);
        return summary ? [summary] : [];
      })
    );
  }
  return result;
}

export interface ClassReadState {
  user_id: string;
  last_read_at: string;
  display_name: string;
  avatar_version: number | null;
}

export function loadClassReadStates(
  db: Database.Database,
  classroomId: string
): ClassReadState[] {
  return db
    .prepare(
      `SELECT rs.user_id, rs.last_read_at,
              COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') AS display_name,
              u.avatar_version
       FROM chat_read_state rs
       JOIN users u ON u.id = rs.user_id
       JOIN members m ON m.classroom_id = rs.classroom_id AND m.user_id = rs.user_id
       WHERE rs.classroom_id = ?`
    )
    .all(classroomId) as ClassReadState[];
}

/** Receipts are only exposed for the viewer's own messages. */
export function readReceiptsForOwnMessage(
  states: ClassReadState[],
  senderId: string,
  createdAt: string,
  viewerId: string
): ReadReceipt[] {
  if (senderId !== viewerId) return [];
  return states
    .filter((state) => state.user_id !== viewerId && state.last_read_at >= createdAt)
    .map((state) => ({
      user_id: state.user_id,
      display_name: state.display_name,
      avatar_url: avatarUrlFor(state.user_id, state.avatar_version),
      read_at: state.last_read_at,
    }));
}

