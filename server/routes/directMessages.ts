import crypto from "crypto";
import express from "express";
import type Database from "better-sqlite3";
import { avatarUrlFor } from "../db.ts";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  installRouteRateLimits,
} from "../middleware.ts";
import { rejectUnknownFields } from "../validation.ts";
import { notifyDirectMessage } from "../notifications.ts";
import {
  isReactionCode,
  loadReactionSummaries,
  type ReactionSummary,
  type ReadReceipt,
} from "../reactions.ts";
import type { AppRequest, RateLimitConfig } from "../types.ts";

export const MAX_DIRECT_MESSAGE_LENGTH = 2000;

interface PeerRow {
  id: string;
  username: string;
  display_name: string;
  avatar_version: number | null;
  last_seen_at: string | null;
}

interface DirectMessageRow {
  id: string;
  sender_id: string;
  recipient_id: string;
  body: string;
  created_at: string;
  sender_username: string;
  sender_display_name: string;
  avatar_version: number | null;
}

interface ConversationRow {
  user_id: string;
  username: string;
  display_name: string;
  avatar_version: number | null;
  last_seen_at: string | null;
  last_message_at: string | null;
  last_message_body: string | null;
  last_message_sender: string | null;
  unread_count: number;
  muted: number;
  blocked: number;
  blocked_by_peer: number;
}

interface PreferenceRow {
  muted: number;
  blocked: number;
}

interface DirectMessageRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
}

function formatMessage(
  row: DirectMessageRow,
  extras: { reactions?: ReactionSummary[]; read_by?: ReadReceipt[] } = {}
) {
  return {
    id: row.id,
    sender_id: row.sender_id,
    recipient_id: row.recipient_id,
    sender_username: row.sender_username,
    sender_display_name: row.sender_display_name || row.sender_username,
    sender_avatar_url: avatarUrlFor(row.sender_id, row.avatar_version),
    body: row.body,
    created_at: row.created_at,
    reactions: extras.reactions || [],
    read_by: extras.read_by || [],
  };
}

function formatConversation(row: ConversationRow, viewerId: string) {
  return {
    user_id: row.user_id,
    username: row.username,
    display_name: row.display_name || row.username,
    avatar_url: avatarUrlFor(row.user_id, row.avatar_version),
    last_seen_at: row.last_seen_at,
    last_message: row.last_message_at
      ? {
          body: row.last_message_body || "",
          created_at: row.last_message_at,
          mine: row.last_message_sender === viewerId,
        }
      : null,
    unread_count: Number(row.unread_count || 0),
    muted: Number(row.muted) === 1,
    blocked: Number(row.blocked) === 1,
    blocked_by_peer: Number(row.blocked_by_peer) === 1,
  };
}

export function createDirectMessageRouter({
  db,
  enableRateLimit,
  rateLimits,
}: DirectMessageRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  const messageLimiter = createAccountRateLimiter(rateLimits.chatMessage, enableRateLimit);
  const reactionLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 120 },
    enableRateLimit
  );

  const getPeer = db.prepare(
    "SELECT id, username, COALESCE(NULLIF(display_name, ''), username) AS display_name, avatar_version, last_seen_at FROM users WHERE id = ?"
  );
  const shareClassroomStmt = db.prepare(`
    SELECT 1 AS shared
    FROM members mine
    JOIN members theirs ON theirs.classroom_id = mine.classroom_id
    WHERE mine.user_id = ? AND theirs.user_id = ?
    LIMIT 1
  `);
  const hasConversationStmt = db.prepare(`
    SELECT 1 AS found
    FROM direct_messages
    WHERE deleted_at IS NULL
      AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
    LIMIT 1
  `);
  const getPreferenceStmt = db.prepare(
    "SELECT muted, blocked FROM direct_message_preferences WHERE user_id = ? AND peer_id = ?"
  );
  const upsertPreferenceStmt = db.prepare(`
    INSERT INTO direct_message_preferences (user_id, peer_id, muted, blocked, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, peer_id) DO UPDATE SET
      muted = excluded.muted,
      blocked = excluded.blocked,
      updated_at = excluded.updated_at
  `);
  const deletePreferenceStmt = db.prepare(
    "DELETE FROM direct_message_preferences WHERE user_id = ? AND peer_id = ?"
  );

  function loadPeer(peerId: string): PeerRow | undefined {
    return getPeer.get(peerId) as PeerRow | undefined;
  }

  function sharesClassroom(meId: string, peerId: string): boolean {
    return Boolean(shareClassroomStmt.get(meId, peerId));
  }

  function hasConversation(meId: string, peerId: string): boolean {
    return Boolean(hasConversationStmt.get(meId, peerId, peerId, meId));
  }

  /**
   * Reading is allowed while a shared classroom exists OR while history exists
   * (a person who left the group can still read what was already sent).
   * Sending new messages always requires a shared classroom, which prevents
   * using guessed user ids to spam strangers.
   */
  function canReadConversation(meId: string, peerId: string): boolean {
    return sharesClassroom(meId, peerId) || hasConversation(meId, peerId);
  }

  function loadPreference(meId: string, peerId: string): PreferenceRow {
    const row = getPreferenceStmt.get(meId, peerId) as PreferenceRow | undefined;
    return { muted: Number(row?.muted || 0), blocked: Number(row?.blocked || 0) };
  }

  function isBlockedEitherWay(meId: string, peerId: string): boolean {
    return loadPreference(meId, peerId).blocked === 1 || loadPreference(peerId, meId).blocked === 1;
  }

  function sendPeerError(
    res: express.Response,
    code: "PEER_NOT_FOUND" | "DM_FORBIDDEN" | "SELF_MESSAGE" | "DM_BLOCKED",
    detail: string,
    status = 403
  ) {
    res.status(status).json({ code, detail });
  }

  // People from every classroom the caller belongs to, plus existing
  // conversations. Includes contacts who have never exchanged a message yet,
  // so the "new message" list is immediately useful.
  router.get("/conversations", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const me = req.user!.id;

    const rows = db
      .prepare(
        `
        WITH peers AS (
          SELECT theirs.user_id AS peer_id
          FROM members mine
          JOIN members theirs ON theirs.classroom_id = mine.classroom_id
          WHERE mine.user_id = @me AND theirs.user_id <> @me
          UNION
          SELECT CASE WHEN sender_id = @me THEN recipient_id ELSE sender_id END
          FROM direct_messages
          WHERE (sender_id = @me OR recipient_id = @me) AND deleted_at IS NULL
        ),
        recent AS (
          SELECT CASE WHEN sender_id = @me THEN recipient_id ELSE sender_id END AS peer_id,
                 created_at, body, sender_id, rowid
          FROM direct_messages
          WHERE (sender_id = @me OR recipient_id = @me) AND deleted_at IS NULL
        ),
        last AS (
          SELECT peer_id, created_at, body, sender_id,
                 ROW_NUMBER() OVER (PARTITION BY peer_id ORDER BY created_at DESC, rowid DESC) AS rn
          FROM recent
        ),
        unread AS (
          SELECT sender_id AS peer_id, COUNT(*) AS count
          FROM direct_messages dm
          WHERE recipient_id = @me AND deleted_at IS NULL
            AND COALESCE((
              SELECT p.muted FROM direct_message_preferences p
              WHERE p.user_id = @me AND p.peer_id = dm.sender_id
            ), 0) = 0
            AND COALESCE((
              SELECT p.blocked FROM direct_message_preferences p
              WHERE p.user_id = @me AND p.peer_id = dm.sender_id
            ), 0) = 0
            AND COALESCE((
              SELECT p.blocked FROM direct_message_preferences p
              WHERE p.user_id = dm.sender_id AND p.peer_id = @me
            ), 0) = 0
            AND dm.created_at > COALESCE((
              SELECT rs.last_read_at FROM direct_message_read_state rs
              WHERE rs.user_id = @me AND rs.peer_id = dm.sender_id
            ), '')
          GROUP BY sender_id
        )
        SELECT u.id AS user_id, u.username,
               COALESCE(NULLIF(u.display_name, ''), u.username) AS display_name,
               u.avatar_version, u.last_seen_at,
               l.created_at AS last_message_at,
               l.body AS last_message_body,
               l.sender_id AS last_message_sender,
               COALESCE(un.count, 0) AS unread_count,
               COALESCE(mine.muted, 0) AS muted,
               COALESCE(mine.blocked, 0) AS blocked,
               COALESCE(theirs.blocked, 0) AS blocked_by_peer
        FROM peers p
        JOIN users u ON u.id = p.peer_id
        LEFT JOIN last l ON l.peer_id = u.id AND l.rn = 1
        LEFT JOIN unread un ON un.peer_id = u.id
        LEFT JOIN direct_message_preferences mine
          ON mine.user_id = @me AND mine.peer_id = u.id
        LEFT JOIN direct_message_preferences theirs
          ON theirs.user_id = u.id AND theirs.peer_id = @me
        ORDER BY (l.created_at IS NULL) ASC, l.created_at DESC, u.username COLLATE NOCASE ASC
        `
      )
      .all({ me }) as ConversationRow[];

    res.json({
      conversations: rows.map((row) => formatConversation(row, me)),
      unread_count: rows.reduce((sum, row) => sum + Number(row.unread_count || 0), 0),
    });
  });

  // Total unread badge for the header. One small aggregate query.
  router.get("/summary", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const me = req.user!.id;
    const row = db
      .prepare(
        `
        SELECT COUNT(*) AS count
        FROM direct_messages dm
        WHERE dm.recipient_id = @me AND dm.deleted_at IS NULL
          AND COALESCE((
            SELECT p.muted FROM direct_message_preferences p
            WHERE p.user_id = @me AND p.peer_id = dm.sender_id
          ), 0) = 0
          AND COALESCE((
            SELECT p.blocked FROM direct_message_preferences p
            WHERE p.user_id = @me AND p.peer_id = dm.sender_id
          ), 0) = 0
          AND COALESCE((
            SELECT p.blocked FROM direct_message_preferences p
            WHERE p.user_id = dm.sender_id AND p.peer_id = @me
          ), 0) = 0
          AND dm.created_at > COALESCE((
            SELECT rs.last_read_at FROM direct_message_read_state rs
            WHERE rs.user_id = @me AND rs.peer_id = dm.sender_id
          ), '')
        `
      )
      .get({ me }) as { count: number } | undefined;

    res.json({ unread_count: Number(row?.count || 0) });
  });

  router.get("/:peer_id/messages", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const me = req.user!.id;
    const peerId = req.params.peer_id;

    if (peerId === me) {
      sendPeerError(res, "SELF_MESSAGE", "Нельзя открыть личный чат с самим собой.", 400);
      return;
    }

    const peer = loadPeer(peerId);
    if (!peer) {
      sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
      return;
    }
    if (!canReadConversation(me, peerId)) {
      sendPeerError(
        res,
        "DM_FORBIDDEN",
        "Личные сообщения доступны только участникам одной группы.",
        403
      );
      return;
    }

    const rawLimit = typeof req.query.limit === "string" ? Number(req.query.limit) : 50;
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(100, Math.floor(rawLimit)))
      : 50;
    const afterId = typeof req.query.after === "string" ? req.query.after.trim() : "";
    const beforeId = typeof req.query.before === "string" ? req.query.before.trim() : "";

    if (afterId && beforeId) {
      res.status(400).json({
        code: "INVALID_CURSOR",
        detail: "Нельзя одновременно указывать after и before.",
      });
      return;
    }

    const select = `
      SELECT dm.id, dm.sender_id, dm.recipient_id, dm.body, dm.created_at,
             COALESCE(u.username, 'unknown') AS sender_username,
             COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') AS sender_display_name,
             u.avatar_version
      FROM direct_messages dm
      LEFT JOIN users u ON u.id = dm.sender_id
      WHERE dm.deleted_at IS NULL
        AND ((dm.sender_id = ? AND dm.recipient_id = ?)
          OR (dm.sender_id = ? AND dm.recipient_id = ?))
    `;
    const pairParams = [me, peerId, peerId, me];

    const anchor = (messageId: string) =>
      db
        .prepare(
          `SELECT rowid, created_at FROM direct_messages
           WHERE id = ?
             AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))`
        )
        .get(messageId, ...pairParams) as { rowid: number; created_at: string } | undefined;

    let rows: DirectMessageRow[] = [];
    let hasMore = false;

    if (afterId) {
      const point = anchor(afterId);
      if (!point) {
        res.status(400).json({ code: "INVALID_CURSOR", detail: "Сообщение-курсор не найдено." });
        return;
      }
      rows = db
        .prepare(
          `${select}
           AND (dm.created_at > ? OR (dm.created_at = ? AND dm.rowid > ?))
           ORDER BY dm.created_at ASC, dm.rowid ASC LIMIT ?`
        )
        .all(...pairParams, point.created_at, point.created_at, point.rowid, limit) as DirectMessageRow[];
      hasMore = rows.length === limit;
    } else if (beforeId) {
      const point = anchor(beforeId);
      if (!point) {
        res.status(400).json({ code: "INVALID_CURSOR", detail: "Сообщение-курсор не найдено." });
        return;
      }
      const desc = db
        .prepare(
          `${select}
           AND (dm.created_at < ? OR (dm.created_at = ? AND dm.rowid < ?))
           ORDER BY dm.created_at DESC, dm.rowid DESC LIMIT ?`
        )
        .all(...pairParams, point.created_at, point.created_at, point.rowid, limit) as DirectMessageRow[];
      rows = desc.reverse();
      hasMore = desc.length === limit;
    } else {
      const desc = db
        .prepare(`${select} ORDER BY dm.created_at DESC, dm.rowid DESC LIMIT ?`)
        .all(...pairParams, limit) as DirectMessageRow[];
      rows = desc.reverse();
      hasMore = desc.length === limit;
    }

    const mine = loadPreference(me, peerId);
    const theirs = loadPreference(peerId, me);

    res.json({
      peer: {
        user_id: peer.id,
        username: peer.username,
        display_name: peer.display_name || peer.username,
        avatar_url: avatarUrlFor(peer.id, peer.avatar_version),
        last_seen_at: peer.last_seen_at,
        muted: mine.muted === 1,
        blocked: mine.blocked === 1,
        blocked_by_peer: theirs.blocked === 1,
      },
      messages: (() => {
        const reactions = loadReactionSummaries(db, "direct", rows.map((row) => row.id), me);
        const peerRead = db
          .prepare(
            "SELECT last_read_at FROM direct_message_read_state WHERE user_id = ? AND peer_id = ?"
          )
          .get(peerId, me) as { last_read_at: string } | undefined;
        return rows.map((row) =>
          formatMessage(row, {
            reactions: reactions.get(row.id) || [],
            read_by:
              row.sender_id === me &&
              peerRead &&
              peerRead.last_read_at >= row.created_at
                ? [
                    {
                      user_id: peer.id,
                      display_name: peer.display_name || peer.username,
                      avatar_url: avatarUrlFor(peer.id, peer.avatar_version),
                      read_at: peerRead.last_read_at,
                    },
                  ]
                : [],
          })
        );
      })(),
      has_more: hasMore,
      next_after: rows.length > 0 ? rows[rows.length - 1].id : null,
      next_before: rows.length > 0 ? rows[0].id : null,
    });
  });

  router.post("/:peer_id/messages", authenticateUser, messageLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["body"])) return;

    const me = req.user!.id;
    const peerId = req.params.peer_id;

    if (peerId === me) {
      sendPeerError(res, "SELF_MESSAGE", "Нельзя отправить сообщение самому себе.", 400);
      return;
    }

    const peer = loadPeer(peerId);
    if (!peer) {
      sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
      return;
    }
    if (!sharesClassroom(me, peerId)) {
      sendPeerError(
        res,
        "DM_FORBIDDEN",
        "Личные сообщения доступны только участникам одной группы.",
        403
      );
      return;
    }
    if (isBlockedEitherWay(me, peerId)) {
      sendPeerError(
        res,
        "DM_BLOCKED",
        "Переписка недоступна: один из участников заблокировал диалог.",
        403
      );
      return;
    }

    const rawBody = req.body?.body;
    const body = typeof rawBody === "string" ? rawBody.replace(/\r\n/g, "\n").trim() : "";
    if (
      body.length === 0 ||
      body.length > MAX_DIRECT_MESSAGE_LENGTH ||
      /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(body)
    ) {
      res.status(400).json({
        code: "INVALID_MESSAGE",
        detail: `Сообщение должно содержать от 1 до ${MAX_DIRECT_MESSAGE_LENGTH} символов.`,
      });
      return;
    }

    const id = "dm_" + crypto.randomBytes(10).toString("hex");
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO direct_messages
         (id, sender_id, recipient_id, body, created_at, deleted_at, deleted_by)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`
    ).run(id, me, peerId, body, createdAt);

    const row = db
      .prepare(
        `SELECT dm.id, dm.sender_id, dm.recipient_id, dm.body, dm.created_at,
                COALESCE(u.username, 'unknown') AS sender_username,
                COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') AS sender_display_name,
                u.avatar_version
         FROM direct_messages dm LEFT JOIN users u ON u.id = dm.sender_id
         WHERE dm.id = ?`
      )
      .get(id) as DirectMessageRow;

    notifyDirectMessage({
      db,
      recipientId: peerId,
      senderId: me,
      senderName: req.user!.display_name || req.user!.username,
      body,
      messageId: id,
    });
    res.status(201).json(formatMessage(row));
  });

  router.put(
    "/:peer_id/messages/:message_id/reaction",
    authenticateUser,
    reactionLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["reaction"])) return;
      const me = req.user!.id;
      const peerId = req.params.peer_id;
      if (!loadPeer(peerId)) {
        sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
        return;
      }
      if (!canReadConversation(me, peerId)) {
        sendPeerError(res, "DM_FORBIDDEN", "Личные сообщения доступны только участникам одной группы.", 403);
        return;
      }
      const reaction = req.body?.reaction;
      if (!isReactionCode(reaction)) {
        res.status(400).json({ code: "INVALID_REACTION", detail: "Недопустимая реакция." });
        return;
      }
      const message = db
        .prepare(
          `SELECT id FROM direct_messages
           WHERE id = ? AND deleted_at IS NULL
             AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))`
        )
        .get(req.params.message_id, me, peerId, peerId, me) as { id: string } | undefined;
      if (!message) {
        res.status(404).json({ code: "MESSAGE_NOT_FOUND", detail: "Сообщение не найдено." });
        return;
      }
      db.prepare(
        `INSERT INTO direct_message_reactions (message_id, user_id, reaction, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           reaction = excluded.reaction, created_at = excluded.created_at`
      ).run(message.id, me, reaction, new Date().toISOString());
      const summaries = loadReactionSummaries(db, "direct", [message.id], me);
      res.json({ message_id: message.id, reactions: summaries.get(message.id) || [] });
    }
  );

  router.delete(
    "/:peer_id/messages/:message_id/reaction",
    authenticateUser,
    reactionLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const me = req.user!.id;
      const peerId = req.params.peer_id;
      if (!loadPeer(peerId)) {
        sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
        return;
      }
      if (!canReadConversation(me, peerId)) {
        sendPeerError(res, "DM_FORBIDDEN", "Личные сообщения доступны только участникам одной группы.", 403);
        return;
      }
      const message = db
        .prepare(
          `SELECT id FROM direct_messages
           WHERE id = ? AND deleted_at IS NULL
             AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))`
        )
        .get(req.params.message_id, me, peerId, peerId, me) as { id: string } | undefined;
      if (!message) {
        res.status(404).json({ code: "MESSAGE_NOT_FOUND", detail: "Сообщение не найдено." });
        return;
      }
      db.prepare(
        "DELETE FROM direct_message_reactions WHERE message_id = ? AND user_id = ?"
      ).run(message.id, me);
      const summaries = loadReactionSummaries(db, "direct", [message.id], me);
      res.json({ message_id: message.id, reactions: summaries.get(message.id) || [] });
    }
  );

  router.patch("/:peer_id/preferences", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["muted", "blocked"])) return;

    const me = req.user!.id;
    const peerId = req.params.peer_id;

    if (peerId === me) {
      sendPeerError(res, "SELF_MESSAGE", "Нельзя настроить диалог с самим собой.", 400);
      return;
    }
    if (!loadPeer(peerId)) {
      sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
      return;
    }
    if (!canReadConversation(me, peerId)) {
      sendPeerError(res, "DM_FORBIDDEN", "Личные сообщения доступны только участникам одной группы.", 403);
      return;
    }

    const rawMuted = req.body?.muted;
    const rawBlocked = req.body?.blocked;
    if (rawMuted === undefined && rawBlocked === undefined) {
      res.status(400).json({
        code: "INVALID_INPUT",
        detail: "Укажите хотя бы один параметр: muted или blocked.",
      });
      return;
    }
    if (
      (rawMuted !== undefined && typeof rawMuted !== "boolean") ||
      (rawBlocked !== undefined && typeof rawBlocked !== "boolean")
    ) {
      res.status(400).json({
        code: "INVALID_INPUT",
        detail: "Параметры muted и blocked должны быть логическими.",
      });
      return;
    }

    const current = loadPreference(me, peerId);
    const nextMuted = rawMuted === undefined ? current.muted === 1 : rawMuted;
    const nextBlocked = rawBlocked === undefined ? current.blocked === 1 : rawBlocked;

    if (!nextMuted && !nextBlocked) {
      deletePreferenceStmt.run(me, peerId);
    } else {
      upsertPreferenceStmt.run(me, peerId, nextMuted ? 1 : 0, nextBlocked ? 1 : 0, new Date().toISOString());
    }

    const theirs = loadPreference(peerId, me);
    res.json({
      muted: nextMuted,
      blocked: nextBlocked,
      blocked_by_peer: theirs.blocked === 1,
    });
  });

  router.post("/:peer_id/read", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["last_read_at"])) return;

    const me = req.user!.id;
    const peerId = req.params.peer_id;

    if (peerId === me) {
      sendPeerError(res, "SELF_MESSAGE", "Нельзя отметить чат с самим собой.", 400);
      return;
    }
    if (!loadPeer(peerId)) {
      sendPeerError(res, "PEER_NOT_FOUND", "Пользователь не найден.", 404);
      return;
    }
    if (!canReadConversation(me, peerId)) {
      sendPeerError(
        res,
        "DM_FORBIDDEN",
        "Личные сообщения доступны только участникам одной группы.",
        403
      );
      return;
    }

    const raw = req.body?.last_read_at;
    let lastReadAt = new Date().toISOString();
    if (raw !== undefined) {
      const parsed = typeof raw === "string" ? new Date(raw) : null;
      if (!parsed || Number.isNaN(parsed.getTime())) {
        res.status(400).json({ code: "INVALID_INPUT", detail: "Некорректная дата прочтения." });
        return;
      }
      lastReadAt = parsed.toISOString();
    }

    db.prepare(
      `INSERT INTO direct_message_read_state (user_id, peer_id, last_read_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, peer_id) DO UPDATE SET last_read_at = excluded.last_read_at`
    ).run(me, peerId, lastReadAt);

    res.json({ last_read_at: lastReadAt });
  });

  return router;
}
