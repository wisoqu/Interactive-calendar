import crypto from "crypto";
import fs from "fs";
import express from "express";
import type Database from "better-sqlite3";
import { birthdayDateForYear } from "../birthdayDates.ts";
import {
  avatarUrlFor,
  ensureOwnerMembership,
  formatClassroomResponse,
  generateUniqueInviteCode,
  getClassroomWithMeta,
} from "../db.ts";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  createLoadClassroomMember,
  installRouteRateLimits,
  requireClassroomRole,
} from "../middleware.ts";
import { rejectUnknownFields } from "../validation.ts";
import { forgetItemState } from "../personalCalendar.ts";
import { expandRecurrence, parseRecurrence } from "../recurrence.ts";
import {
  CHAT_IMAGE_RETENTION_MS,
  MAX_CHAT_IMAGE_BYTES,
  MAX_SCHEDULE_IMAGE_BYTES,
  isDateAt,
  removeStoredImage,
  resolveStoredImage,
  scheduleExpiryFor,
  storeImageDataUrl,
} from "../images.ts";
import { notifyClassMessage } from "../notifications.ts";
import { filterProfanity } from "../profanity.ts";
import {
  EVENT_TYPE_COLORS,
  EVENT_TYPES,
  canViewerSeeEvent,
  eventRecipientUserIds,
  eventUid,
  loadEventExtras,
  missingRecipientIds,
  allDayUtcRange,
  normalizeAllDay,
  normalizeAudience,
  normalizeEventTimezone,
  normalizeEventType,
  normalizeReminderChannels,
  normalizeReminderMinutes,
  parseReminderChannels,
  parseRecipientIds,
  replaceEventRecipients,
  serializeReminderChannels,
  type EventExtras,
} from "../events.ts";
import {
  notifyEventCanceled,
  notifyEventChanged,
  notifyEventCreated,
} from "../eventNotifications.ts";
import {
  isReactionCode,
  loadClassReadStates,
  loadReactionSummaries,
  readReceiptsForOwnMessage,
  type ReactionSummary,
  type ReadReceipt,
} from "../reactions.ts";
import type {
  AppRequest,
  ClassroomRecord,
  EventRecord,
  MemberRecord,
  MemberRole,
  RateLimitConfig,
  UserRecord,
} from "../types.ts";

export const MAX_CLASSROOM_DESC_LENGTH = 2000;
export const MAX_EVENT_DESC_LENGTH = 4000;
export const MAX_MEMBERS_CAP = 1000;
export const MAX_CHAT_MESSAGE_LENGTH = 2000;

export const EVENT_COLORS = ["zinc", "blue", "emerald", "amber", "rose", "violet"] as const;
type EventColor = (typeof EVENT_COLORS)[number];
const EVENT_COLOR_SET = new Set<string>(EVENT_COLORS);

function normalizeEventColor(value: unknown): EventColor | null {
  if (value === undefined || value === null || value === "") return "zinc";
  return typeof value === "string" && EVENT_COLOR_SET.has(value) ? (value as EventColor) : null;
}

function parseBooleanFlag(value: unknown, fallback: number): number {
  if (value === true || value === 1 || value === "1" || value === "true") {
    return 1;
  }
  if (value === false || value === 0 || value === "0" || value === "false") {
    return 0;
  }
  return Number(fallback) === 1 ? 1 : 0;
}

function parseMaxMembersValue(value: unknown, fallback: number): number {
  if (value === undefined) {
    return Math.max(0, Math.min(MAX_MEMBERS_CAP, Math.floor(Number(fallback) || 0)));
  }
  if (value === null || value === "") {
    return 0;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(parsed) && parsed >= 0) {
    return Math.min(MAX_MEMBERS_CAP, Math.floor(parsed));
  }
  return Math.max(0, Math.min(MAX_MEMBERS_CAP, Math.floor(Number(fallback) || 0)));
}

function formatEventResponse(
  e: EventRecord & { creator_username: string; creator_display_name?: string | null },
  extras?: EventExtras
) {
  return {
    id: e.id,
    classroom_id: e.classroom_id,
    creator_id: e.creator_id,
    creator_username: e.creator_username,
    creator_display_name: e.creator_display_name || e.creator_username,
    title: e.title,
    description: e.description || undefined,
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    color: e.color || "zinc",
    event_type: normalizeEventType(e.event_type) || "general",
    audience: e.audience === "subgroup" ? "subgroup" : "class",
    all_day: Number(e.all_day) === 1,
    timezone: e.timezone || null,
    sequence: Number(e.sequence) || 0,
    reminder_minutes: e.reminder_minutes === null || e.reminder_minutes === undefined
      ? null
      : Number(e.reminder_minutes),
    reminder_channels: parseReminderChannels(e.reminder_channels),
    recipient_ids: extras?.recipient_ids || [],
    series_id: e.series_id || null,
    going_count: extras?.going_count || 0,
    not_going_count: extras?.not_going_count || 0,
    my_rsvp: extras?.my_rsvp || null,
    created_at: e.created_at,
    updated_at: e.updated_at,
  };
}

interface ChatMessageRow {
  id: string;
  classroom_id: string;
  sender_id: string;
  body: string;
  created_at: string;
  deleted_at: string | null;
  image_path: string | null;
  image_mime: string | null;
  image_width: number | null;
  image_height: number | null;
  image_expires_at: string | null;
  sender_username: string;
  sender_display_name: string;
  avatar_version: number | null;
}

function formatChatMessage(
  row: ChatMessageRow,
  extras: { reactions?: ReactionSummary[]; read_by?: ReadReceipt[] } = {}
) {
  return {
    id: row.id,
    classroom_id: row.classroom_id,
    sender_id: row.sender_id,
    sender_username: row.sender_username,
    sender_display_name: row.sender_display_name || row.sender_username,
    sender_avatar_url: avatarUrlFor(row.sender_id, row.avatar_version),
    body: row.body,
    created_at: row.created_at,
    image_url:
      row.image_path &&
      row.image_expires_at &&
      new Date(row.image_expires_at).getTime() > Date.now()
        ? `/api/classrooms/${encodeURIComponent(row.classroom_id)}/chat/messages/${encodeURIComponent(row.id)}/image`
        : null,
    image_width: row.image_width || null,
    image_height: row.image_height || null,
    image_expires_at: row.image_expires_at || null,
    image_expired: Boolean(
      row.image_expires_at && new Date(row.image_expires_at).getTime() <= Date.now()
    ),
    reactions: extras.reactions || [],
    read_by: extras.read_by || [],
  };
}

function formatScheduleImage(row: {
  id: string;
  classroom_id: string;
  date_at: string;
  uploader_id: string;
  uploader_username?: string | null;
  uploader_display_name?: string | null;
  expires_at: string;
  created_at: string;
}) {
  return {
    id: row.id,
    classroom_id: row.classroom_id,
    date_at: row.date_at,
    uploader_id: row.uploader_id,
    uploader_username: row.uploader_username || "unknown",
    uploader_display_name:
      row.uploader_display_name || row.uploader_username || "unknown",
    image_url: `/api/classrooms/${encodeURIComponent(row.classroom_id)}/schedule/${encodeURIComponent(row.id)}/image`,
    expires_at: row.expires_at,
    created_at: row.created_at,
  };
}

function chatExtras(
  db: Database.Database,
  classroomId: string,
  rows: ChatMessageRow[],
  viewerId: string
) {
  const reactions = loadReactionSummaries(db, "class", rows.map((row) => row.id), viewerId);
  const readStates = loadClassReadStates(db, classroomId);
  return new Map(
    rows.map((row) => [
      row.id,
      {
        reactions: reactions.get(row.id) || [],
        read_by: readReceiptsForOwnMessage(
          readStates,
          row.sender_id,
          row.created_at,
          viewerId
        ),
      },
    ])
  );
}

interface ClassroomRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
  uploadDir: string;
}

/**
 * Remove every classroom-scoped trace of a membership. Shared by "leave /
 * remove" and the owner denylist: if a removed person reappears later, stale
 * RSVP counters, read cursors or mute preferences must not be resurrected.
 */
function purgeMemberState(
  db: Database.Database,
  classroomId: string,
  userId: string
): void {
  db.prepare(
    `DELETE FROM event_recipients
     WHERE user_id = ? AND event_id IN (SELECT id FROM events WHERE classroom_id = ?)`
  ).run(userId, classroomId);
  db.prepare(
    `DELETE FROM event_rsvps
     WHERE user_id = ? AND event_id IN (SELECT id FROM events WHERE classroom_id = ?)`
  ).run(userId, classroomId);
  db.prepare(
    `DELETE FROM event_reminder_deliveries
     WHERE user_id = ? AND event_id IN (SELECT id FROM events WHERE classroom_id = ?)`
  ).run(userId, classroomId);
  db.prepare("DELETE FROM chat_read_state WHERE user_id = ? AND classroom_id = ?").run(
    userId,
    classroomId
  );
  db.prepare(
    `DELETE FROM class_chat_mutes
     WHERE classroom_id = ? AND (user_id = ? OR sender_id = ?)`
  ).run(classroomId, userId, userId);
  db.prepare("DELETE FROM members WHERE classroom_id = ? AND user_id = ?").run(
    classroomId,
    userId
  );
}

export function createClassroomRouter({
  db,
  enableRateLimit,
  rateLimits,
  uploadDir,
}: ClassroomRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  const loadClassroomMember = createLoadClassroomMember(db);
  // Account-scoped rather than IP-scoped: a whole group can share one school NAT,
  // and rotating IPs must not multiply an account's budget.
  const joinLimiter = createAccountRateLimiter(rateLimits.joinClassroom, enableRateLimit);
  const createClassroomLimiter = createAccountRateLimiter(
    rateLimits.createClassroom,
    enableRateLimit
  );
  const chatLimiter = createAccountRateLimiter(rateLimits.chatMessage, enableRateLimit);
  const reactionLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 120 },
    enableRateLimit
  );

  // List my classrooms
  router.get("/", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const rows = db
      .prepare(
        `
        SELECT c.*,
               CASE WHEN c.owner_id = m.user_id THEN 'owner' ELSE m.role END as user_role,
               u.username as owner_username,
               COALESCE(NULLIF(u.display_name, ''), u.username) as owner_display_name,
               (SELECT COUNT(*) FROM members m2 WHERE m2.classroom_id = c.id) as member_count
        FROM members m
        JOIN classrooms c ON c.id = m.classroom_id
        LEFT JOIN users u ON u.id = c.owner_id
        WHERE m.user_id = ?
        ORDER BY c.created_at DESC
        `
      )
      .all(req.user!.id) as Array<
      ClassroomRecord & {
        user_role: MemberRole;
        owner_username: string | null;
        owner_display_name: string | null;
        member_count: number;
      }
    >;

    res.json(rows.map((r) => formatClassroomResponse(r, r.user_role)));
  });

  // Create classroom
  router.post("/", authenticateUser, createClassroomLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["name", "description", "is_closed", "max_members"])) return;
    const { name, description, is_closed, max_members } = req.body || {};
    const cleanName = typeof name === "string" ? name.trim() : "";
    const cleanDesc =
      typeof description === "string" && description.trim() ? description.trim() : null;

    if (cleanName.length < 2 || cleanName.length > 100) {
      res.status(400).json({
        code: "INVALID_NAME",
        detail: "Название группы обязательно (от 2 до 100 символов).",
      });
      return;
    }

    if (cleanDesc && cleanDesc.length > MAX_CLASSROOM_DESC_LENGTH) {
      res.status(400).json({
        code: "DESCRIPTION_TOO_LONG",
        detail: `Описание класса не может превышать ${MAX_CLASSROOM_DESC_LENGTH} символов.`,
      });
      return;
    }

    const classroomId = "cr_" + crypto.randomBytes(8).toString("hex");
    const memberId = "mem_" + crypto.randomBytes(8).toString("hex");
    const inviteCode = generateUniqueInviteCode(db);
    const closedFlag = parseBooleanFlag(is_closed, 0);
    const cap = parseMaxMembersValue(max_members, 0);
    const nowIso = new Date().toISOString();

    db.transaction(() => {
      db.prepare(
        `INSERT INTO classrooms (id, name, description, owner_id, invite_code, is_closed, max_members, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        classroomId,
        cleanName,
        cleanDesc,
        req.user!.id,
        inviteCode,
        closedFlag,
        cap,
        nowIso,
        nowIso
      );

      db.prepare(
        "INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)"
      ).run(memberId, req.user!.id, classroomId, nowIso);
    })();

    res.status(201).json({
      id: classroomId,
      name: cleanName,
      description: cleanDesc || undefined,
      owner_id: req.user!.id,
      owner_username: req.user!.username,
      owner_display_name: req.user!.display_name,
      invite_code: inviteCode,
      user_role: "owner",
      is_closed: closedFlag === 1,
      max_members: cap,
      chat_enabled: true,
      member_count: 1,
      created_at: nowIso,
    });
  });

  // Join classroom by invite code
  router.post("/join", authenticateUser, joinLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["invite_code"])) return;
    const { invite_code } = req.body || {};
    const cleanCode = typeof invite_code === "string" ? invite_code.trim().toUpperCase() : "";

    if (!cleanCode) {
      res.status(400).json({
        code: "INVITE_CODE_REQUIRED",
        detail: "Введите код приглашения.",
      });
      return;
    }

    interface JoinOutcome {
      ok: boolean;
      payload?: ReturnType<typeof formatClassroomResponse>;
      status?: number;
      body?: Record<string, unknown>;
    }

    const outcome = db.transaction((): JoinOutcome => {
      const classroom = db
        .prepare(
          `SELECT c.*, u.username as owner_username,
                  COALESCE(NULLIF(u.display_name, ''), u.username) as owner_display_name
           FROM classrooms c
           LEFT JOIN users u ON u.id = c.owner_id
           WHERE UPPER(c.invite_code) = ?`
        )
        .get(cleanCode) as
        | (ClassroomRecord & { owner_username: string | null; owner_display_name: string | null })
        | undefined;

      if (!classroom) {
        return {
          ok: false,
          status: 404,
          body: {
            code: "CLASSROOM_NOT_FOUND",
            detail: "Класс с таким кодом приглашения не найден.",
          },
        };
      }

      const userId = req.user!.id;
      if (classroom.owner_id === userId) {
        ensureOwnerMembership(db, classroom);
      }

      // The denylist wins over any leftover membership row (for example a
      // database written before this feature) and over a stale invite link.
      const banned = db
        .prepare("SELECT 1 AS found FROM classroom_bans WHERE classroom_id = ? AND user_id = ?")
        .get(classroom.id, userId) as { found: number } | undefined;
      if (banned && classroom.owner_id !== userId) {
        return {
          ok: false,
          status: 403,
          body: {
            code: "CLASSROOM_BANNED",
            classroom_name: classroom.name,
            detail: "Владелец группы добавил вас в чёрный список. Вступить в эту группу нельзя.",
          },
        };
      }

      const existing = db
        .prepare("SELECT * FROM members WHERE user_id = ? AND classroom_id = ?")
        .get(userId, classroom.id) as MemberRecord | undefined;

      if (existing) {
        const fresh = getClassroomWithMeta(db, classroom.id) || { ...classroom, member_count: 1 };
        const effectiveRole: MemberRole = classroom.owner_id === userId ? "owner" : existing.role;
        return {
          ok: true,
          payload: formatClassroomResponse(fresh, effectiveRole),
        };
      }

      if (Number(classroom.is_closed) === 1) {
        return {
          ok: false,
          status: 403,
          body: {
            code: "CLASSROOM_CLOSED",
            classroom_name: classroom.name,
            detail:
              "Эта группа закрыта владельцем. Вступление новых участников по коду приглашения временно отключено.",
          },
        };
      }

      const maxCap = Math.max(0, Number(classroom.max_members || 0));
      const { count } = db
        .prepare("SELECT COUNT(*) as count FROM members WHERE classroom_id = ?")
        .get(classroom.id) as { count: number };

      if (maxCap > 0 && count >= maxCap) {
        return {
          ok: false,
          status: 403,
          body: {
            code: "CLASSROOM_FULL",
            classroom_name: classroom.name,
            max_members: maxCap,
            member_count: count,
            detail: `Достигнут лимит участников класса (${count} из ${maxCap}).`,
          },
        };
      }

      const memberId = "mem_" + crypto.randomBytes(8).toString("hex");
      const nowIso = new Date().toISOString();

      db.prepare(
        "INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, 'member', ?)"
      ).run(memberId, userId, classroom.id, nowIso);

      const fresh = getClassroomWithMeta(db, classroom.id) || {
        ...classroom,
        member_count: count + 1,
      };
      return {
        ok: true,
        payload: formatClassroomResponse(fresh, "member"),
      };
    })();

    if (!outcome.ok) {
      res.status(outcome.status || 400).json(outcome.body || {});
      return;
    }

    res.json(outcome.payload);
  });

  // Get classroom details
  router.get("/:classroom_id", authenticateUser, loadClassroomMember, (rawReq, res) => {
    const req = rawReq as AppRequest;
    res.json(formatClassroomResponse(req.classroom!, req.callerRole!));
  });

  // Update classroom settings (Owner only, supports partial updates)
  router.patch(
    "/:classroom_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Изменять настройки группы может только её владелец."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (
        !rejectUnknownFields(req, res, [
          "name",
          "description",
          "is_closed",
          "max_members",
          "chat_enabled",
          "members_can_create_events",
          "profanity_filter_enabled",
        ])
      )
        return;
      const classroom = req.classroom!;
      const {
        name,
        description,
        is_closed,
        max_members,
        chat_enabled,
        members_can_create_events,
        profanity_filter_enabled,
      } = req.body || {};

      let nextName = classroom.name;
      if (name !== undefined) {
        const trimmedName = typeof name === "string" ? name.trim() : "";
        if (trimmedName.length < 2 || trimmedName.length > 100) {
          res.status(400).json({
            code: "INVALID_NAME",
            detail: "Название группы обязательно (от 2 до 100 символов).",
          });
          return;
        }
        nextName = trimmedName;
      }

      let updatedDesc = classroom.description;
      if (description !== undefined) {
        const trimmedDesc =
          typeof description === "string" && description.trim() ? description.trim() : null;
        if (trimmedDesc && trimmedDesc.length > MAX_CLASSROOM_DESC_LENGTH) {
          res.status(400).json({
            code: "DESCRIPTION_TOO_LONG",
            detail: `Описание класса не может превышать ${MAX_CLASSROOM_DESC_LENGTH} символов.`,
          });
          return;
        }
        updatedDesc = trimmedDesc;
      }

      const updatedClosed = parseBooleanFlag(is_closed, classroom.is_closed);
      const updatedCap = parseMaxMembersValue(max_members, classroom.max_members);
      const updatedChat = parseBooleanFlag(chat_enabled, classroom.chat_enabled);
      const updatedMemberEvents = parseBooleanFlag(
        members_can_create_events,
        classroom.members_can_create_events
      );
      const updatedProfanityFilter = parseBooleanFlag(
        profanity_filter_enabled,
        classroom.profanity_filter_enabled
      );
      const nowIso = new Date().toISOString();

      db.prepare(
        `UPDATE classrooms
         SET name = ?, description = ?, is_closed = ?, max_members = ?,
             chat_enabled = ?, members_can_create_events = ?,
             profanity_filter_enabled = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        nextName,
        updatedDesc,
        updatedClosed,
        updatedCap,
        updatedChat,
        updatedMemberEvents,
        updatedProfanityFilter,
        nowIso,
        classroom.id
      );

      const freshClassroom = getClassroomWithMeta(db, classroom.id) || {
        ...classroom,
        name: nextName,
        description: updatedDesc,
        is_closed: updatedClosed,
        max_members: updatedCap,
        chat_enabled: updatedChat,
        members_can_create_events: updatedMemberEvents,
        profanity_filter_enabled: updatedProfanityFilter,
        updated_at: nowIso,
      };

      res.json(formatClassroomResponse(freshClassroom, "owner"));
    }
  );

  // Rotate the invite code. The old code stops working immediately, which is
  // the point: an accidentally published link can be revoked without deleting
  // the group or removing existing members.
  router.post(
    "/:classroom_id/invite-code/regenerate",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Пересоздать код приглашения может только владелец группы."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const nextCode = generateUniqueInviteCode(db);
      db.prepare("UPDATE classrooms SET invite_code = ?, updated_at = ? WHERE id = ?").run(
        nextCode,
        new Date().toISOString(),
        classroom.id
      );
      const fresh = getClassroomWithMeta(db, classroom.id);
      if (!fresh) {
        res.status(404).json({ code: "CLASSROOM_NOT_FOUND", detail: "Группа не найдена." });
        return;
      }
      res.json(formatClassroomResponse(fresh, "owner"));
    }
  );

  // Delete classroom (Owner only; cascades to events and members)
  router.delete(
    "/:classroom_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Удалить группу может только её владелец."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroomId = req.classroom!.id;
      const uploadedFiles = new Set<string>();
      const uploadRows = db
        .prepare(
          `SELECT image_path AS file_path FROM messages WHERE classroom_id = ? AND image_path IS NOT NULL
           UNION ALL
           SELECT file_path FROM class_schedule_images WHERE classroom_id = ? AND file_path IS NOT NULL
           UNION ALL
           SELECT file_path FROM class_files WHERE classroom_id = ? AND file_path IS NOT NULL`
        )
        .all(classroomId, classroomId, classroomId) as Array<{ file_path: string }>;
      for (const row of uploadRows) uploadedFiles.add(row.file_path);

      db.transaction(() => {
        const eventIds = (
          db.prepare("SELECT id FROM events WHERE classroom_id = ?").all(classroomId) as Array<{
            id: string;
          }>
        ).map((row) => row.id);
        forgetItemState(db, "class", eventIds);
        db.prepare("DELETE FROM events WHERE classroom_id = ?").run(classroomId);
        db.prepare("DELETE FROM members WHERE classroom_id = ?").run(classroomId);
        db.prepare("DELETE FROM classrooms WHERE id = ?").run(classroomId);
      })();

      // Cascade deletes drop the rows; the bytes live outside SQLite and are
      // removed best-effort so a deleted group leaves no photos on disk.
      for (const filePath of uploadedFiles) removeStoredImage(uploadDir, filePath);

      res.json({ success: true, message: "Класс и все связанные записи удалены." });
    }
  );

  // --- Classroom Members ---

  router.get("/:classroom_id/members", authenticateUser, loadClassroomMember, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const classroom = req.classroom!;

    const rows = db
      .prepare(
        `SELECT m.id, m.user_id, COALESCE(u.username, 'unknown') as username,
                COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as display_name,
                u.avatar_version, u.last_seen_at, u.bio,
                u.birth_date, u.birthday_visible,
                CASE WHEN ? = m.user_id THEN 'owner' ELSE m.role END as role,
                m.status_label,
                m.created_at
         FROM members m
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.classroom_id = ?
         ORDER BY CASE WHEN ? = m.user_id THEN 0 WHEN m.role = 'owner' THEN 0 WHEN m.role = 'admin' THEN 1 ELSE 2 END, m.created_at ASC`
      )
      .all(classroom.owner_id, classroom.id, classroom.owner_id) as Array<{
        id: string;
        user_id: string;
        username: string;
        display_name: string;
        avatar_version: number | null;
        last_seen_at: string | null;
        bio: string | null;
        birth_date: string | null;
        birthday_visible: number | null;
        role: MemberRole;
        status_label: string | null;
        created_at: string;
      }>;

    res.json(
      rows.map(({ birth_date, birthday_visible, ...row }) => ({
        ...row,
        bio: row.bio || null,
        // Peers only ever receive the day and month, never the year. Hiding
        // the birthday removes it from the roster and from calendar badges.
        birthday:
          birth_date && Number(birthday_visible ?? 1) === 1 ? birth_date.slice(5) : null,
        avatar_url: avatarUrlFor(row.user_id, row.avatar_version),
        avatar_version: undefined,
      }))
    );
  });

  // Birthday occurrences for the visible calendar range. They are computed
  // from the profile instead of materialised as annual event rows, so the
  // database does not grow one row per member per year. Only the day and month
  // leave the server; the birth year stays private.
  router.get("/:classroom_id/birthdays", authenticateUser, loadClassroomMember, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const classroom = req.classroom!;
    const now = new Date();
    const defaultFrom = `${now.toISOString().slice(0, 7)}-01`;
    const defaultTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0))
      .toISOString()
      .slice(0, 10);
    const from = typeof req.query.from === "string" && req.query.from ? req.query.from : defaultFrom;
    const to = typeof req.query.to === "string" && req.query.to ? req.query.to : defaultTo;

    if (!isDateAt(from) || !isDateAt(to) || from > to) {
      res.status(400).json({
        code: "INVALID_DATE_RANGE",
        detail: "Укажите корректный диапазон дат в формате ГГГГ-ММ-ДД.",
      });
      return;
    }
    const fromMs = new Date(`${from}T00:00:00.000Z`).getTime();
    const toMs = new Date(`${to}T00:00:00.000Z`).getTime();
    if (toMs - fromMs > 370 * 24 * 60 * 60 * 1000) {
      res.status(400).json({
        code: "DATE_RANGE_TOO_LARGE",
        detail: "Диапазон для дней рождения не должен превышать 370 дней.",
      });
      return;
    }

    const rows = db
      .prepare(
        `SELECT m.user_id, u.birth_date, u.avatar_version,
                COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as display_name,
                COALESCE(u.username, 'unknown') as username
         FROM members m
         JOIN users u ON u.id = m.user_id
         WHERE m.classroom_id = ?
           AND u.birth_date IS NOT NULL
           AND length(u.birth_date) = 10
           AND COALESCE(u.birthday_visible, 1) = 1`
      )
      .all(classroom.id) as Array<{
      user_id: string;
      birth_date: string;
      avatar_version: number | null;
      display_name: string;
      username: string;
    }>;

    const fromYear = Number(from.slice(0, 4));
    const toYear = Number(to.slice(0, 4));
    const occurrences: Array<{
      user_id: string;
      display_name: string;
      username: string;
      avatar_url: string | null;
      date_at: string;
      month_day: string;
    }> = [];

    for (const row of rows) {
      const monthDay = row.birth_date.slice(5);
      for (let year = fromYear; year <= toYear; year += 1) {
        const dateAt = birthdayDateForYear(monthDay, year);
        if (dateAt < from || dateAt > to) continue;
        occurrences.push({
          user_id: row.user_id,
          display_name: row.display_name,
          username: row.username,
          avatar_url: avatarUrlFor(row.user_id, row.avatar_version),
          date_at: dateAt,
          month_day: monthDay,
        });
      }
    }

    occurrences.sort(
      (a, b) => a.date_at.localeCompare(b.date_at) || a.display_name.localeCompare(b.display_name)
    );
    res.json(occurrences);
  });

  router.post(
    "/:classroom_id/members",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner", "admin"], "Недостаточно прав для добавления участников."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["username", "role"])) return;
      const classroomId = req.classroom!.id;
      const callerRole = req.callerRole!;
      const { username, role } = req.body || {};
      const cleanUsername = typeof username === "string" ? username.trim() : "";

      if (!cleanUsername || !role) {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Укажите имя пользователя и назначаемую роль.",
        });
        return;
      }

      if (role !== "admin" && role !== "member") {
        res.status(400).json({
          code: "INVALID_ROLE",
          detail: "Роль должна быть 'admin' или 'member'.",
        });
        return;
      }

      if (role === "admin" && callerRole !== "owner") {
        res.status(403).json({
          code: "FORBIDDEN_OWNER_ONLY",
          detail: "Назначать администраторов может только владелец группы.",
        });
        return;
      }

      interface AddMemberOutcome {
        ok: boolean;
        payload?: Record<string, unknown>;
        status?: number;
        body?: Record<string, unknown>;
      }

      const outcome = db.transaction((): AddMemberOutcome => {
        const freshClassroom = db
          .prepare("SELECT * FROM classrooms WHERE id = ?")
          .get(classroomId) as ClassroomRecord | undefined;

        if (!freshClassroom) {
          return {
            ok: false,
            status: 404,
            body: { code: "CLASSROOM_NOT_FOUND", detail: "Класс не найден." },
          };
        }

        const targetUser = db
          .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)")
          .get(cleanUsername) as UserRecord | undefined;

        if (!targetUser) {
          return {
            ok: false,
            status: 404,
            body: {
              code: "USER_NOT_FOUND",
              detail: `Пользователь «${cleanUsername}» не найден.`,
            },
          };
        }

        if (Number(targetUser.allow_group_add ?? 1) === 0) {
          return {
            ok: false,
            status: 403,
            body: {
              code: "USER_ADD_DISABLED",
              detail: "Этот пользователь запретил добавлять себя в группы. Попросите его вступить по коду приглашения.",
            },
          };
        }

        const banned = db
          .prepare("SELECT 1 AS found FROM classroom_bans WHERE classroom_id = ? AND user_id = ?")
          .get(classroomId, targetUser.id) as { found: number } | undefined;
        if (banned) {
          return {
            ok: false,
            status: 403,
            body: {
              code: "CLASSROOM_BANNED",
              detail: "Этот пользователь находится в чёрном списке группы. Сначала снимите блокировку.",
            },
          };
        }

        const existing = db
          .prepare("SELECT id FROM members WHERE classroom_id = ? AND user_id = ?")
          .get(classroomId, targetUser.id);

        if (existing) {
          return {
            ok: false,
            status: 400,
            body: {
              code: "ALREADY_MEMBER",
              detail: "Пользователь уже состоит в этой группе.",
            },
          };
        }

        const maxCap = Math.max(0, Number(freshClassroom.max_members || 0));
        if (maxCap > 0) {
          const { count } = db
            .prepare("SELECT COUNT(*) as count FROM members WHERE classroom_id = ?")
            .get(classroomId) as { count: number };
          if (count >= maxCap) {
            return {
              ok: false,
              status: 403,
              body: {
                code: "CLASSROOM_FULL",
                max_members: maxCap,
                member_count: count,
                detail: `Достигнут лимит участников класса (${count} из ${maxCap}).`,
              },
            };
          }
        }

        const memberId = "mem_" + crypto.randomBytes(8).toString("hex");
        const nowIso = new Date().toISOString();

        db.prepare(
          "INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
        ).run(memberId, targetUser.id, classroomId, role, nowIso);

        return {
          ok: true,
          payload: {
            id: memberId,
            user_id: targetUser.id,
            username: targetUser.username,
            display_name: targetUser.display_name || targetUser.username,
            role,
            status_label: null,
            created_at: nowIso,
          },
        };
      })();

      if (!outcome.ok) {
        res.status(outcome.status || 400).json(outcome.body || {});
        return;
      }

      res.status(201).json(outcome.payload);
    }
  );

  router.patch(
    "/:classroom_id/members/:member_id",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["role", "status_label"])) return;
      const classroom = req.classroom!;
      const { member_id } = req.params;
      const body = (req.body || {}) as Record<string, unknown>;
      const roleProvided = Object.prototype.hasOwnProperty.call(body, "role");
      const statusProvided = Object.prototype.hasOwnProperty.call(body, "status_label");

      if (!roleProvided && !statusProvided) {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Укажите роль или статус, который нужно изменить.",
        });
        return;
      }

      const targetMember = db
        .prepare("SELECT * FROM members WHERE id = ? AND classroom_id = ?")
        .get(member_id, classroom.id) as MemberRecord | undefined;

      if (!targetMember) {
        res.status(404).json({
          code: "MEMBER_NOT_FOUND",
          detail: "Участник не найден в этой группе.",
        });
        return;
      }

      let nextRole = targetMember.role;
      if (roleProvided) {
        if (req.callerRole !== "owner") {
          res.status(403).json({
            code: "FORBIDDEN_OWNER_ONLY",
            detail: "Изменять роли участников может только владелец группы.",
          });
          return;
        }
        if (targetMember.role === "owner" || targetMember.user_id === classroom.owner_id) {
          res.status(400).json({
            code: "OWNER_IMMUTABLE",
            detail: "Роль владельца группы не может быть изменена.",
          });
          return;
        }
        if (body.role !== "admin" && body.role !== "member") {
          res.status(400).json({
            code: "INVALID_ROLE",
            detail: "Роль должна быть 'admin' или 'member'.",
          });
          return;
        }
        nextRole = body.role;
      }

      let nextStatus = targetMember.status_label || null;
      if (statusProvided) {
        const canEditStatus =
          req.callerRole === "owner" ||
          req.callerRole === "admin" ||
          targetMember.user_id === req.user!.id;
        if (!canEditStatus) {
          res.status(403).json({
            code: "FORBIDDEN_STATUS",
            detail: "Статус другого участника могут менять только владелец и администраторы.",
          });
          return;
        }
        if (body.status_label === null || body.status_label === "") {
          nextStatus = null;
        } else if (
          typeof body.status_label === "string" &&
          body.status_label.trim().length <= 40 &&
          !/[\x00-\x1F\x7F]/.test(body.status_label)
        ) {
          const cleaned = body.status_label.trim().replace(/\s+/g, " ");
          nextStatus = cleaned.length > 0 ? cleaned : null;
        } else {
          res.status(400).json({
            code: "INVALID_STATUS",
            detail: "Статус должен быть не длиннее 40 символов и без служебных символов.",
          });
          return;
        }
      }

      db.prepare("UPDATE members SET role = ?, status_label = ? WHERE id = ?").run(
        nextRole,
        nextStatus,
        member_id
      );

      const u = db
        .prepare("SELECT username, display_name FROM users WHERE id = ?")
        .get(targetMember.user_id) as { username: string; display_name: string } | undefined;

      res.json({
        id: targetMember.id,
        user_id: targetMember.user_id,
        username: u ? u.username : "unknown",
        display_name: u ? u.display_name || u.username : "unknown",
        role: nextRole,
        status_label: nextStatus,
        created_at: targetMember.created_at,
      });
    }
  );

  // --- Owner-managed classroom denylist ---------------------------------
  //
  // A ban is deliberately stored separately from `members`: removing the
  // membership row is what makes the person leave, while the ban row is what
  // stops the same account from accepting an old invite link again.

  function formatBan(row: {
    user_id: string;
    username: string | null;
    display_name: string | null;
    avatar_version: number | null;
    created_at: string;
  }) {
    return {
      user_id: row.user_id,
      username: row.username || "unknown",
      display_name: row.display_name || row.username || "unknown",
      avatar_url: avatarUrlFor(row.user_id, row.avatar_version),
      created_at: row.created_at,
    };
  }

  router.get(
    "/:classroom_id/bans",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Чёрный список доступен только владельцу группы."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const rows = db
        .prepare(
          `SELECT b.user_id, b.created_at, u.username, u.display_name, u.avatar_version
           FROM classroom_bans b
           LEFT JOIN users u ON u.id = b.user_id
           WHERE b.classroom_id = ?
           ORDER BY b.created_at DESC`
        )
        .all(req.classroom!.id) as Array<{
        user_id: string;
        username: string | null;
        display_name: string | null;
        avatar_version: number | null;
        created_at: string;
      }>;
      res.json(rows.map(formatBan));
    }
  );

  router.post(
    "/:classroom_id/bans",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Добавлять в чёрный список может только владелец группы."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["username"])) return;
      const classroom = req.classroom!;
      const rawUsername = req.body?.username;
      const cleanUsername =
        typeof rawUsername === "string" ? rawUsername.trim().replace(/^@/, "") : "";

      if (!cleanUsername) {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Укажите имя пользователя, которого нужно заблокировать.",
        });
        return;
      }

      interface BanOutcome {
        ok: boolean;
        status?: number;
        body?: Record<string, unknown>;
      }

      let bannedUserId: string | null = null;
      const outcome = db.transaction((): BanOutcome => {
        const target = db
          .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)")
          .get(cleanUsername) as UserRecord | undefined;

        if (!target) {
          return {
            ok: false,
            status: 404,
            body: {
              code: "USER_NOT_FOUND",
              detail: `Пользователь «${cleanUsername}» не найден.`,
            },
          };
        }

        if (target.id === classroom.owner_id) {
          return {
            ok: false,
            status: 400,
            body: {
              code: "OWNER_IMMUTABLE",
              detail: "Владелец не может заблокировать самого себя.",
            },
          };
        }

        bannedUserId = target.id;
        db.prepare(
          `INSERT OR IGNORE INTO classroom_bans (classroom_id, user_id, banned_by, created_at)
           VALUES (?, ?, ?, ?)`
        ).run(classroom.id, target.id, classroom.owner_id, new Date().toISOString());

        // Adding a current member to the denylist also removes their access.
        // Re-running the purge for an already-banned account is harmless and
        // cleans up a membership created before this feature was deployed.
        purgeMemberState(db, classroom.id, target.id);

        return { ok: true };
      })();

      if (!outcome.ok) {
        res.status(outcome.status || 400).json(outcome.body || {});
        return;
      }

      const row = db
        .prepare(
          `SELECT b.user_id, b.created_at, u.username, u.display_name, u.avatar_version
           FROM classroom_bans b
           LEFT JOIN users u ON u.id = b.user_id
           WHERE b.classroom_id = ? AND b.user_id = ?`
        )
        .get(classroom.id, bannedUserId) as
        | {
            user_id: string;
            username: string | null;
            display_name: string | null;
            avatar_version: number | null;
            created_at: string;
          }
        | undefined;

      // Resolve the response by the id captured in the transaction so the
      // stored case of the handle does not matter.
      res.json(row ? formatBan(row) : { success: true });
    }
  );

  router.delete(
    "/:classroom_id/bans/:user_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner"], "Снимать блокировку может только владелец группы."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const userId = String(req.params.user_id || "");
      const result = db
        .prepare("DELETE FROM classroom_bans WHERE classroom_id = ? AND user_id = ?")
        .run(req.classroom!.id, userId);
      if (result.changes === 0) {
        res.status(404).json({
          code: "BAN_NOT_FOUND",
          detail: "Этот пользователь не находится в чёрном списке группы.",
        });
        return;
      }
      res.json({ success: true });
    }
  );

  // Private notes a person keeps about a group member. Every query filters by
  // the author, so no endpoint can return somebody else's note, and the unique
  // index keeps one note per author + classroom + target.
  const MEMBER_NOTE_MAX_LENGTH = 2000;
  const findClassroomMember = (classroomId: string, memberId: string) =>
    db
      .prepare("SELECT user_id FROM members WHERE id = ? AND classroom_id = ?")
      .get(memberId, classroomId) as { user_id: string } | undefined;

  const readMemberNote = (classroomId: string, authorId: string, targetUserId: string) =>
    db
      .prepare(
        "SELECT body, updated_at FROM member_notes WHERE classroom_id = ? AND author_id = ? AND target_user_id = ?"
      )
      .get(classroomId, authorId, targetUserId) as { body: string; updated_at: string } | undefined;

  const memberNotePayload = (row: { body: string; updated_at: string } | undefined) => ({
    note: row?.body ?? null,
    updated_at: row?.updated_at ?? null,
  });

  router.get(
    "/:classroom_id/members/:member_id/notes",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const target = findClassroomMember(classroom.id, req.params.member_id);
      if (!target) {
        res.status(404).json({
          code: "MEMBER_NOT_FOUND",
          detail: "Участник не найден в этой группе.",
        });
        return;
      }
      res.json(memberNotePayload(readMemberNote(classroom.id, req.user!.id, target.user_id)));
    }
  );

  router.put(
    "/:classroom_id/members/:member_id/notes",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["note"])) return;
      const classroom = req.classroom!;
      const target = findClassroomMember(classroom.id, req.params.member_id);
      if (!target) {
        res.status(404).json({
          code: "MEMBER_NOT_FOUND",
          detail: "Участник не найден в этой группе.",
        });
        return;
      }

      const rawNote = (req.body as { note?: unknown } | undefined)?.note;
      if (typeof rawNote !== "string") {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Заметка должна быть строкой.",
        });
        return;
      }

      const note = rawNote.replace(/\r\n/g, "\n").trim();
      if (note.length > MEMBER_NOTE_MAX_LENGTH) {
        res.status(400).json({
          code: "NOTE_TOO_LONG",
          detail: `Заметка не должна превышать ${MEMBER_NOTE_MAX_LENGTH} символов.`,
        });
        return;
      }

      if (!note) {
        // An empty note is the same wish as "delete": keep one code path so the
        // client cannot leave an empty row behind after clearing the field.
        db.prepare(
          "DELETE FROM member_notes WHERE classroom_id = ? AND author_id = ? AND target_user_id = ?"
        ).run(classroom.id, req.user!.id, target.user_id);
        res.json({ note: null, updated_at: null });
        return;
      }

      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO member_notes (id, classroom_id, author_id, target_user_id, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(author_id, classroom_id, target_user_id)
         DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`
      ).run(
        "note_" + crypto.randomBytes(8).toString("hex"),
        classroom.id,
        req.user!.id,
        target.user_id,
        note,
        nowIso,
        nowIso
      );

      res.json(memberNotePayload(readMemberNote(classroom.id, req.user!.id, target.user_id)));
    }
  );

  router.delete(
    "/:classroom_id/members/:member_id/notes",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const target = findClassroomMember(classroom.id, req.params.member_id);
      if (!target) {
        res.status(404).json({
          code: "MEMBER_NOT_FOUND",
          detail: "Участник не найден в этой группе.",
        });
        return;
      }
      db.prepare(
        "DELETE FROM member_notes WHERE classroom_id = ? AND author_id = ? AND target_user_id = ?"
      ).run(classroom.id, req.user!.id, target.user_id);
      res.json({ note: null, updated_at: null });
    }
  );

  router.delete(
    "/:classroom_id/members/:member_id",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const callerMembership = req.callerMembership!;
      const callerRole = req.callerRole!;
      const { member_id } = req.params;

      const targetMember = db
        .prepare("SELECT * FROM members WHERE id = ? AND classroom_id = ?")
        .get(member_id, classroom.id) as MemberRecord | undefined;

      if (!targetMember) {
        res.status(404).json({
          code: "MEMBER_NOT_FOUND",
          detail: "Участник не найден в этой группе.",
        });
        return;
      }

      if (targetMember.role === "owner" || targetMember.user_id === classroom.owner_id) {
        res.status(400).json({
          code: "OWNER_IMMUTABLE",
          detail: "Владелец не может покинуть группу или быть исключен.",
        });
        return;
      }

      const isSelf = callerMembership.user_id === targetMember.user_id;
      const canDismiss =
        isSelf ||
        callerRole === "owner" ||
        (callerRole === "admin" && targetMember.role === "member");

      if (!canDismiss) {
        res.status(403).json({
          code: "FORBIDDEN",
          detail: "Недостаточно прав для исключения этого участника.",
        });
        return;
      }

      // Removing a membership is not only a members-table operation. The
      // user's subgroup targeting, RSVP, reminder ledger, read cursor and mute
      // preferences are classroom-scoped state; leaving them behind would make
      // event counters wrong and would resurrect stale state after a rejoin.
      db.transaction(() => {
        purgeMemberState(db, classroom.id, targetMember.user_id);
      })();

      res.json({ success: true, message: "Участник удален из группы." });
    }
  );

  // --- Classroom Chat (group chat tied to one classroom) ---

  function getChatAnchor(classroomId: string, messageId: string) {
    // A cursor may point at a message that was soft-deleted after the client
    // loaded it. The row still defines a stable (created_at, rowid) position;
    // the page query itself filters deleted messages out.
    return db
      .prepare("SELECT rowid, created_at FROM messages WHERE id = ? AND classroom_id = ?")
      .get(messageId, classroomId) as { rowid: number; created_at: string } | undefined;
  }

  router.get(
    "/:classroom_id/chat/messages",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      if (Number(classroom.chat_enabled) === 0) {
        res.status(403).json({
          code: "CHAT_DISABLED",
          detail: "Общий чат этой группы отключён владельцем или администратором.",
        });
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
        SELECT m.id, m.classroom_id, m.sender_id, m.body, m.created_at, m.deleted_at,
               m.image_path, m.image_mime, m.image_width, m.image_height, m.image_expires_at,
               COALESCE(u.username, 'unknown') as sender_username,
               COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as sender_display_name,
               u.avatar_version
        FROM messages m
        LEFT JOIN users u ON u.id = m.sender_id
        WHERE m.classroom_id = ? AND m.deleted_at IS NULL
      `;

      let rows: ChatMessageRow[] = [];
      let hasMore = false;

      if (afterId) {
        const anchor = getChatAnchor(classroom.id, afterId);
        if (!anchor) {
          res.status(400).json({
            code: "INVALID_CURSOR",
            detail: "Сообщение-курсор не найдено.",
          });
          return;
        }
        rows = db
          .prepare(
            `${select}
             AND (m.created_at > ? OR (m.created_at = ? AND m.rowid > ?))
             ORDER BY m.created_at ASC, m.rowid ASC LIMIT ?`
          )
          .all(classroom.id, anchor.created_at, anchor.created_at, anchor.rowid, limit) as ChatMessageRow[];
        hasMore = rows.length === limit;
      } else if (beforeId) {
        const anchor = getChatAnchor(classroom.id, beforeId);
        if (!anchor) {
          res.status(400).json({
            code: "INVALID_CURSOR",
            detail: "Сообщение-курсор не найдено.",
          });
          return;
        }
        const desc = db
          .prepare(
            `${select}
             AND (m.created_at < ? OR (m.created_at = ? AND m.rowid < ?))
             ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`
          )
          .all(classroom.id, anchor.created_at, anchor.created_at, anchor.rowid, limit) as ChatMessageRow[];
        rows = desc.reverse();
        hasMore = desc.length === limit;
      } else {
        const desc = db
          .prepare(
            `${select}
             ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`
          )
          .all(classroom.id, limit) as ChatMessageRow[];
        rows = desc.reverse();
        hasMore = desc.length === limit;
      }

      const extras = chatExtras(db, classroom.id, rows, req.user!.id);
      res.json({
        messages: rows.map((row) => formatChatMessage(row, extras.get(row.id))),
        chat_enabled: true,
        has_more: hasMore,
        next_after: rows.length > 0 ? rows[rows.length - 1].id : null,
        next_before: rows.length > 0 ? rows[0].id : null,
      });
    }
  );

  router.post(
    "/:classroom_id/chat/messages",
    authenticateUser,
    loadClassroomMember,
    chatLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["body", "image"])) return;

      const classroom = req.classroom!;
      if (Number(classroom.chat_enabled) === 0) {
        res.status(403).json({
          code: "CHAT_DISABLED",
          detail: "Общий чат этой группы отключён владельцем или администратором.",
        });
        return;
      }

      const rawBody = req.body?.body;
      const normalizedBody =
        typeof rawBody === "string" ? rawBody.replace(/\r\n/g, "\n").trim() : "";
      const filtered =
        Number(classroom.profanity_filter_enabled ?? 1) !== 0
          ? filterProfanity(normalizedBody)
          : { text: normalizedBody, count: 0 };
      const body = filtered.text;
      if (
        body.length > MAX_CHAT_MESSAGE_LENGTH ||
        /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(body)
      ) {
        res.status(400).json({
          code: "INVALID_MESSAGE",
          detail: `Сообщение должно содержать не больше ${MAX_CHAT_MESSAGE_LENGTH} символов.`,
        });
        return;
      }

      const rawImage = (req.body || {}).image;
      if (!body && (rawImage === undefined || rawImage === null || rawImage === "")) {
        res.status(400).json({
          code: "INVALID_MESSAGE",
          detail: "Введите текст сообщения или прикрепите фотографию.",
        });
        return;
      }

      let image: { relativePath: string; mimeType: string; width: number; height: number } | null =
        null;
      if (rawImage !== undefined && rawImage !== null && rawImage !== "") {
        const stored = storeImageDataUrl(rawImage, uploadDir, "chat", MAX_CHAT_IMAGE_BYTES);
        if (!stored.ok) {
          res.status(400).json({ code: stored.code, detail: stored.detail });
          return;
        }
        image = stored.image;
      }

      const id = "msg_" + crypto.randomBytes(10).toString("hex");
      const createdAt = new Date().toISOString();
      const imageExpiresAt = image
        ? new Date(Date.now() + CHAT_IMAGE_RETENTION_MS).toISOString()
        : null;
      try {
        db.prepare(
          `INSERT INTO messages
             (id, classroom_id, sender_id, body, created_at, deleted_at, deleted_by,
              image_path, image_mime, image_width, image_height, image_expires_at)
           VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`
        ).run(
          id,
          classroom.id,
          req.user!.id,
          body,
          createdAt,
          image?.relativePath || null,
          image?.mimeType || null,
          image?.width || null,
          image?.height || null,
          imageExpiresAt
        );
      } catch (err) {
        if (image) removeStoredImage(uploadDir, image.relativePath);
        throw err;
      }

      const row = db
        .prepare(
          `SELECT m.id, m.classroom_id, m.sender_id, m.body, m.created_at, m.deleted_at,
                  m.image_path, m.image_mime, m.image_width, m.image_height, m.image_expires_at,
                  COALESCE(u.username, 'unknown') as sender_username,
                  COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as sender_display_name,
                  u.avatar_version
           FROM messages m LEFT JOIN users u ON u.id = m.sender_id
           WHERE m.id = ?`
        )
        .get(id) as ChatMessageRow;

      notifyClassMessage({
        db,
        classroomId: classroom.id,
        classroomName: classroom.name,
        messageId: row.id,
        senderId: req.user!.id,
        senderName: req.user!.display_name || req.user!.username,
        body: row.body || "Фото",
      });
      res.status(201).json({
        ...formatChatMessage(row),
        profanity_filtered: filtered.count > 0,
        profanity_filtered_count: filtered.count,
      });
    }
  );

  /** Chat photos are private to the group and disappear after seven days. */
  router.get(
    "/:classroom_id/chat/messages/:message_id/image",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const row = db
        .prepare(
          `SELECT id, image_path, image_mime, image_expires_at
           FROM messages
           WHERE id = ? AND classroom_id = ? AND deleted_at IS NULL`
        )
        .get(req.params.message_id, classroom.id) as
        | { id: string; image_path: string | null; image_mime: string | null; image_expires_at: string | null }
        | undefined;
      if (!row?.image_path || !row.image_expires_at) {
        res.status(404).json({ code: "IMAGE_NOT_FOUND", detail: "Фотография не найдена." });
        return;
      }
      if (new Date(row.image_expires_at).getTime() <= Date.now()) {
        res.status(410).json({ code: "IMAGE_EXPIRED", detail: "Срок хранения фотографии истёк." });
        return;
      }
      const target = resolveStoredImage(uploadDir, row.image_path);
      if (!target || !fs.existsSync(target)) {
        res.status(404).json({ code: "IMAGE_NOT_FOUND", detail: "Фотография не найдена." });
        return;
      }
      const extension = row.image_mime === "image/png" ? "png" : "jpg";
      const remaining = Math.max(
        60,
        Math.min(3600, Math.floor((new Date(row.image_expires_at).getTime() - Date.now()) / 1000))
      );
      res.setHeader("Cache-Control", `private, max-age=${remaining}`);
      res.setHeader(
        "Content-Disposition",
        req.query.download === "1"
          ? `attachment; filename="photo-${row.id}.${extension}"`
          : "inline"
      );
      res.type(row.image_mime || "image/jpeg");
      res.send(fs.readFileSync(target));
    }
  );

  router.put(
    "/:classroom_id/chat/messages/:message_id/reaction",
    authenticateUser,
    loadClassroomMember,
    reactionLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["reaction"])) return;
      const classroom = req.classroom!;
      if (Number(classroom.chat_enabled) === 0) {
        res.status(403).json({ code: "CHAT_DISABLED", detail: "Чат группы отключён." });
        return;
      }
      const reaction = req.body?.reaction;
      if (!isReactionCode(reaction)) {
        res.status(400).json({
          code: "INVALID_REACTION",
          detail: "Недопустимая реакция.",
        });
        return;
      }
      const message = db
        .prepare(
          "SELECT id FROM messages WHERE id = ? AND classroom_id = ? AND deleted_at IS NULL"
        )
        .get(req.params.message_id, classroom.id) as { id: string } | undefined;
      if (!message) {
        res.status(404).json({ code: "MESSAGE_NOT_FOUND", detail: "Сообщение не найдено." });
        return;
      }
      db.prepare(
        `INSERT INTO class_message_reactions (message_id, user_id, reaction, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id, user_id) DO UPDATE SET
           reaction = excluded.reaction, created_at = excluded.created_at`
      ).run(message.id, req.user!.id, reaction, new Date().toISOString());
      const summaries = loadReactionSummaries(db, "class", [message.id], req.user!.id);
      res.json({
        message_id: message.id,
        reactions: summaries.get(message.id) || [],
      });
    }
  );

  router.delete(
    "/:classroom_id/chat/messages/:message_id/reaction",
    authenticateUser,
    loadClassroomMember,
    reactionLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      if (Number(classroom.chat_enabled) === 0) {
        res.status(403).json({ code: "CHAT_DISABLED", detail: "Чат группы отключён." });
        return;
      }
      const message = db
        .prepare(
          "SELECT id FROM messages WHERE id = ? AND classroom_id = ? AND deleted_at IS NULL"
        )
        .get(req.params.message_id, classroom.id) as { id: string } | undefined;
      if (!message) {
        res.status(404).json({ code: "MESSAGE_NOT_FOUND", detail: "Сообщение не найдено." });
        return;
      }
      db.prepare(
        "DELETE FROM class_message_reactions WHERE message_id = ? AND user_id = ?"
      ).run(message.id, req.user!.id);
      const summaries = loadReactionSummaries(db, "class", [message.id], req.user!.id);
      res.json({
        message_id: message.id,
        reactions: summaries.get(message.id) || [],
      });
    }
  );

  router.patch(
    "/:classroom_id/chat",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(["owner", "admin"], "Включать и отключать чат могут владелец и администраторы группы."),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["enabled"])) return;

      const enabledRaw = req.body?.enabled;
      const enabled =
        enabledRaw === true || enabledRaw === 1 || enabledRaw === "1" || enabledRaw === "true"
          ? 1
          : enabledRaw === false || enabledRaw === 0 || enabledRaw === "0" || enabledRaw === "false"
          ? 0
          : null;

      if (enabled === null) {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Поле enabled должно быть true или false.",
        });
        return;
      }

      db.prepare("UPDATE classrooms SET chat_enabled = ? WHERE id = ?").run(
        enabled,
        req.classroom!.id
      );
      res.json({ chat_enabled: enabled === 1 });
    }
  );

  router.get(
    "/:classroom_id/chat/mutes",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const rows = db
        .prepare("SELECT sender_id FROM class_chat_mutes WHERE user_id = ? AND classroom_id = ?")
        .all(req.user!.id, req.classroom!.id) as Array<{ sender_id: string }>;
      res.json({ muted_user_ids: rows.map((row) => row.sender_id) });
    }
  );

  router.patch(
    "/:classroom_id/chat/mutes/:user_id",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["muted"])) return;

      const muted = req.body?.muted;
      if (typeof muted !== "boolean") {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Поле muted должно быть true или false.",
        });
        return;
      }

      const senderId = req.params.user_id;
      if (senderId === req.user!.id) {
        res.status(400).json({
          code: "INVALID_INPUT",
          detail: "Нельзя отключить уведомления от самого себя.",
        });
        return;
      }

      const member = db
        .prepare("SELECT 1 AS found FROM members WHERE classroom_id = ? AND user_id = ?")
        .get(req.classroom!.id, senderId) as { found: number } | undefined;
      if (!member) {
        res.status(404).json({ code: "MEMBER_NOT_FOUND", detail: "Участник не найден." });
        return;
      }

      if (muted) {
        db.prepare(
          "INSERT OR IGNORE INTO class_chat_mutes (user_id, classroom_id, sender_id, created_at) VALUES (?, ?, ?, ?)"
        ).run(req.user!.id, req.classroom!.id, senderId, new Date().toISOString());
      } else {
        db.prepare(
          "DELETE FROM class_chat_mutes WHERE user_id = ? AND classroom_id = ? AND sender_id = ?"
        ).run(req.user!.id, req.classroom!.id, senderId);
      }

      res.json({ user_id: senderId, muted });
    }
  );

  router.get(
    "/:classroom_id/chat/summary",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroom = req.classroom!;
      const read = db
        .prepare(
          "SELECT last_read_at FROM chat_read_state WHERE user_id = ? AND classroom_id = ?"
        )
        .get(req.user!.id, classroom.id) as { last_read_at: string } | undefined;

      const unread = db
        .prepare(
          `SELECT COUNT(*) as count FROM messages m
           WHERE m.classroom_id = ? AND m.deleted_at IS NULL AND m.sender_id <> ?
             AND m.created_at > ?
             AND NOT EXISTS (
               SELECT 1 FROM class_chat_mutes cm
               WHERE cm.user_id = ? AND cm.classroom_id = m.classroom_id
                 AND cm.sender_id = m.sender_id
             )`
        )
        .get(
          classroom.id,
          req.user!.id,
          read?.last_read_at || "",
          req.user!.id
        ) as { count: number };

      const chatEnabled = Number(classroom.chat_enabled) !== 0;
      res.json({
        chat_enabled: chatEnabled,
        unread_count: chatEnabled ? Number(unread.count || 0) : 0,
        last_read_at: read?.last_read_at || null,
      });
    }
  );

  router.post(
    "/:classroom_id/chat/read",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["last_read_at"])) return;

      const classroom = req.classroom!;
      const raw = req.body?.last_read_at;
      let lastReadAt = new Date().toISOString();
      if (raw !== undefined) {
        const parsed = typeof raw === "string" ? new Date(raw) : null;
        if (!parsed || Number.isNaN(parsed.getTime())) {
          res.status(400).json({
            code: "INVALID_INPUT",
            detail: "Некорректная дата прочтения.",
          });
          return;
        }
        lastReadAt = parsed.toISOString();
      }

      db.prepare(
        `INSERT INTO chat_read_state (user_id, classroom_id, last_read_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id, classroom_id) DO UPDATE SET last_read_at = excluded.last_read_at`
      ).run(req.user!.id, classroom.id, lastReadAt);

      res.json({ last_read_at: lastReadAt });
    }
  );

  // --- Daily schedule photos ---

  const scheduleLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 30 },
    enableRateLimit
  );

  router.get("/:classroom_id/schedule", authenticateUser, loadClassroomMember, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const classroom = req.classroom!;
    const now = new Date().toISOString();
    const from = typeof req.query.from === "string" ? req.query.from : "";
    const to = typeof req.query.to === "string" ? req.query.to : "";
    if ((from && !isDateAt(from)) || (to && !isDateAt(to))) {
      res.status(400).json({ code: "INVALID_DATE", detail: "Некорректный диапазон дат." });
      return;
    }
    const rows = db
      .prepare(
        `SELECT s.id, s.classroom_id, s.date_at, s.uploader_id, s.expires_at, s.created_at,
                u.username as uploader_username,
                COALESCE(NULLIF(u.display_name, ''), u.username) as uploader_display_name
         FROM class_schedule_images s
         LEFT JOIN users u ON u.id = s.uploader_id
         WHERE s.classroom_id = ? AND s.expires_at > ?
           AND (? = '' OR s.date_at >= ?)
           AND (? = '' OR s.date_at <= ?)
         ORDER BY s.date_at ASC`
      )
      .all(classroom.id, now, from, from, to, to) as Array<{
      id: string;
      classroom_id: string;
      date_at: string;
      uploader_id: string;
      uploader_username: string | null;
      uploader_display_name: string | null;
      expires_at: string;
      created_at: string;
    }>;
    res.json(rows.map(formatScheduleImage));
  });

  router.post(
    "/:classroom_id/schedule",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(
      ["owner", "admin"],
      "Загружать расписание на день могут владелец и администраторы группы."
    ),
    scheduleLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["date_at", "image"])) return;
      const classroom = req.classroom!;
      const dateAt = req.body?.date_at;
      if (!isDateAt(dateAt)) {
        res.status(400).json({
          code: "INVALID_DATE",
          detail: "Укажите корректную дату в формате ГГГГ-ММ-ДД.",
        });
        return;
      }
      const expiry = scheduleExpiryFor(dateAt);
      if (new Date(expiry).getTime() <= Date.now()) {
        res.status(400).json({
          code: "DATE_IN_PAST",
          detail: "Расписание можно загрузить только на текущий или будущий день.",
        });
        return;
      }

      const stored = storeImageDataUrl(
        req.body?.image,
        uploadDir,
        "schedule",
        MAX_SCHEDULE_IMAGE_BYTES
      );
      if (!stored.ok) {
        res.status(400).json({ code: stored.code, detail: stored.detail });
        return;
      }

      const existing = db
        .prepare(
          "SELECT id, file_path FROM class_schedule_images WHERE classroom_id = ? AND date_at = ?"
        )
        .get(classroom.id, dateAt) as { id: string; file_path: string } | undefined;
      const now = new Date().toISOString();
      const id = existing?.id || "sch_" + crypto.randomBytes(8).toString("hex");
      try {
        db.prepare(
          `INSERT INTO class_schedule_images
             (id, classroom_id, uploader_id, date_at, file_path, mime_type, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(classroom_id, date_at) DO UPDATE SET
             uploader_id = excluded.uploader_id,
             file_path = excluded.file_path,
             mime_type = excluded.mime_type,
             created_at = excluded.created_at,
             expires_at = excluded.expires_at`
        ).run(
          id,
          classroom.id,
          req.user!.id,
          dateAt,
          stored.image.relativePath,
          stored.image.mimeType,
          now,
          expiry
        );
      } catch (err) {
        removeStoredImage(uploadDir, stored.image.relativePath);
        throw err;
      }
      if (existing?.file_path && existing.file_path !== stored.image.relativePath) {
        removeStoredImage(uploadDir, existing.file_path);
      }

      const row = db
        .prepare(
          `SELECT s.id, s.classroom_id, s.date_at, s.uploader_id, s.expires_at, s.created_at,
                  u.username as uploader_username,
                  COALESCE(NULLIF(u.display_name, ''), u.username) as uploader_display_name
           FROM class_schedule_images s LEFT JOIN users u ON u.id = s.uploader_id
           WHERE s.id = ?`
        )
        .get(id) as {
        id: string;
        classroom_id: string;
        date_at: string;
        uploader_id: string;
        uploader_username: string | null;
        uploader_display_name: string | null;
        expires_at: string;
        created_at: string;
      };
      res.status(201).json(formatScheduleImage(row));
    }
  );

  router.delete(
    "/:classroom_id/schedule/:schedule_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(
      ["owner", "admin"],
      "Удалять расписание на день могут владелец и администраторы группы."
    ),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const row = db
        .prepare("SELECT file_path FROM class_schedule_images WHERE id = ? AND classroom_id = ?")
        .get(req.params.schedule_id, req.classroom!.id) as { file_path: string } | undefined;
      if (!row) {
        res.status(404).json({ code: "SCHEDULE_NOT_FOUND", detail: "Расписание не найдено." });
        return;
      }
      db.prepare("DELETE FROM class_schedule_images WHERE id = ? AND classroom_id = ?").run(
        req.params.schedule_id,
        req.classroom!.id
      );
      removeStoredImage(uploadDir, row.file_path);
      res.json({ success: true });
    }
  );

  router.get(
    "/:classroom_id/schedule/:schedule_id/image",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const row = db
        .prepare(
          `SELECT file_path, mime_type, expires_at FROM class_schedule_images
           WHERE id = ? AND classroom_id = ?`
        )
        .get(req.params.schedule_id, req.classroom!.id) as
        | { file_path: string; mime_type: string; expires_at: string }
        | undefined;
      if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
        res.status(404).json({ code: "SCHEDULE_NOT_FOUND", detail: "Расписание не найдено." });
        return;
      }
      const target = resolveStoredImage(uploadDir, row.file_path);
      if (!target || !fs.existsSync(target)) {
        res.status(404).json({ code: "SCHEDULE_NOT_FOUND", detail: "Расписание не найдено." });
        return;
      }
      const extension = row.mime_type === "image/png" ? "png" : "jpg";
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader(
        "Content-Disposition",
        req.query.download === "1"
          ? `attachment; filename="schedule-${req.params.schedule_id}.${extension}"`
          : "inline"
      );
      res.type(row.mime_type || "image/jpeg");
      res.send(fs.readFileSync(target));
    }
  );

  // --- Classroom Events ---

  router.get("/:classroom_id/events", authenticateUser, loadClassroomMember, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const classroomId = req.classroom!.id;
    const rawFrom = typeof req.query.from === "string" ? req.query.from.trim() : "";
    const rawTo = typeof req.query.to === "string" ? req.query.to.trim() : "";

    const conditions = ["e.classroom_id = ?"];
    const params: string[] = [classroomId];
    if (req.callerRole === "member") {
      conditions.push(
        "(e.audience = 'class' OR EXISTS (SELECT 1 FROM event_recipients er WHERE er.event_id = e.id AND er.user_id = ?))"
      );
      params.push(req.user!.id);
    }

    if (rawFrom) {
      const fromDate = new Date(rawFrom);
      if (Number.isNaN(fromDate.getTime())) {
        res.status(400).json({
          code: "INVALID_DATE_RANGE",
          detail: "Некорректный формат параметра from.",
        });
        return;
      }
      conditions.push("e.ends_at >= ?");
      params.push(fromDate.toISOString());
    }

    if (rawTo) {
      const toDate = new Date(rawTo);
      if (Number.isNaN(toDate.getTime())) {
        res.status(400).json({
          code: "INVALID_DATE_RANGE",
          detail: "Некорректный формат параметра to.",
        });
        return;
      }
      conditions.push("e.starts_at <= ?");
      params.push(toDate.toISOString());
    }

    const rows = db
      .prepare(
        `SELECT e.*, COALESCE(u.username, 'unknown') as creator_username,
                COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as creator_display_name
         FROM events e
         LEFT JOIN users u ON u.id = e.creator_id
         WHERE ${conditions.join(" AND ")}
         ORDER BY e.starts_at ASC
         LIMIT 10000`
      )
      .all(...params) as Array<
        EventRecord & { creator_username: string; creator_display_name: string }
      >;

    const extras = loadEventExtras(db, rows.map((row) => row.id), req.user!.id);
    res.json(rows.map((row) => formatEventResponse(row, extras.get(row.id))));
  });

  router.post(
    "/:classroom_id/events",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res, next) => {
      const req = rawReq as AppRequest;
      if (req.callerRole === "owner" || req.callerRole === "admin") return next();
      if (req.callerRole === "member" && Number(req.classroom?.members_can_create_events) === 1) {
        return next();
      }
      res.status(403).json({
        code: "FORBIDDEN",
        detail: "Создавать события могут только владелец и администраторы группы.",
      });
    },
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (
        !rejectUnknownFields(req, res, [
          "title",
          "description",
          "starts_at",
          "ends_at",
          "color",
          "event_type",
          "audience",
          "all_day",
          "timezone",
          "recipient_ids",
          "reminder_minutes",
          "reminder_channels",
          "recurrence",
        ])
      )
        return;
      const classroomId = req.classroom!.id;
      const {
        title,
        description,
        starts_at,
        ends_at,
        color,
        event_type,
        audience,
        all_day,
        timezone: rawTimezone,
        recipient_ids,
        reminder_minutes,
        reminder_channels,
        recurrence: rawRecurrence,
      } = req.body || {};

      const allDay = normalizeAllDay(all_day);
      if (allDay === null) {
        res.status(400).json({
          code: "INVALID_ALL_DAY",
          detail: "Признак события на весь день задаётся true или false.",
        });
        return;
      }
      const eventTimezone = normalizeEventTimezone(rawTimezone);
      if (eventTimezone === null) {
        res.status(400).json({
          code: "INVALID_TIMEZONE",
          detail: "Неизвестный часовой пояс события.",
        });
        return;
      }

      let recurrence = null;
      if (rawRecurrence !== undefined && rawRecurrence !== null) {
        const parsed = parseRecurrence(rawRecurrence);
        if (!parsed.ok) {
          res.status(400).json({ code: parsed.code, detail: parsed.detail });
          return;
        }
        recurrence = parsed.recurrence;
      }

      const eventType = normalizeEventType(event_type);
      if (!eventType) {
        res.status(400).json({
          code: "INVALID_EVENT_TYPE",
          detail: `Недопустимый тип события. Допустимые значения: ${EVENT_TYPES.join(", ")}.`,
        });
        return;
      }

      const eventAudience = normalizeAudience(audience);
      if (!eventAudience) {
        res.status(400).json({
          code: "INVALID_EVENT_AUDIENCE",
          detail: "Адресаты события: весь класс или выбранные участники.",
        });
        return;
      }

      const eventColor =
        color === undefined ? EVENT_TYPE_COLORS[eventType] : normalizeEventColor(color);
      if (!eventColor) {
        res.status(400).json({
          code: "INVALID_EVENT_COLOR",
          detail: `Недопустимый цвет события. Допустимые значения: ${EVENT_COLORS.join(", ")}.`,
        });
        return;
      }

      const recipients = parseRecipientIds(recipient_ids);
      if (!recipients) {
        res.status(400).json({
          code: "INVALID_EVENT_RECIPIENTS",
          detail: "Некорректный список адресатов.",
        });
        return;
      }
      if (eventAudience === "subgroup" && recipients.length === 0) {
        res.status(400).json({
          code: "INVALID_EVENT_RECIPIENTS",
          detail: "Выберите хотя бы одного участника для подгруппы.",
        });
        return;
      }
      const missing = missingRecipientIds(db, classroomId, recipients);
      if (missing.length > 0) {
        res.status(400).json({
          code: "INVALID_EVENT_RECIPIENTS",
          detail: "Некоторые адресаты не являются участниками группы.",
        });
        return;
      }

      const reminderMinutes = normalizeReminderMinutes(reminder_minutes, null);
      if (reminderMinutes === undefined) {
        res.status(400).json({
          code: "INVALID_REMINDER",
          detail: "Напоминание задаётся от 1 до 10080 минут до начала.",
        });
        return;
      }
      const channels = normalizeReminderChannels(reminder_channels, ["push"]);
      if (!channels || (reminderMinutes !== null && channels.length === 0)) {
        res.status(400).json({
          code: "INVALID_REMINDER_CHANNELS",
          detail: "Выберите хотя бы один канал напоминания: push или email.",
        });
        return;
      }

      const cleanTitle = typeof title === "string" ? title.trim() : "";
      if (
        cleanTitle.length < 2 ||
        cleanTitle.length > 150 ||
        typeof starts_at !== "string" ||
        typeof ends_at !== "string"
      ) {
        res.status(400).json({
          code: "INVALID_EVENT_INPUT",
          detail: "Укажите название события (от 2 до 150 символов), время начала и окончания.",
        });
        return;
      }

      const cleanDesc =
        typeof description === "string" && description.trim() ? description.trim() : null;
      if (cleanDesc && cleanDesc.length > MAX_EVENT_DESC_LENGTH) {
        res.status(400).json({
          code: "DESCRIPTION_TOO_LONG",
          detail: `Описание события не может превышать ${MAX_EVENT_DESC_LENGTH} символов.`,
        });
        return;
      }

      const startDate = new Date(starts_at);
      const endDate = new Date(ends_at);
      if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
        res.status(400).json({
          code: "INVALID_EVENT_TIME",
          detail: "Некорректный формат даты или времени события.",
        });
        return;
      }

      if (endDate.getTime() <= startDate.getTime()) {
        res.status(400).json({
          code: "INVALID_EVENT_RANGE",
          detail: "Время окончания события должно быть позже времени начала.",
        });
        return;
      }

      const range = allDay
        ? allDayUtcRange(startDate, endDate)
        : { starts_at: startDate.toISOString(), ends_at: endDate.toISOString() };
      const utcStarts = range.starts_at;
      const utcEnds = range.ends_at;
      const nowIso = new Date().toISOString();
      const seriesId = recurrence ? "ser_" + crypto.randomBytes(8).toString("hex") : null;

      let occurrences: Array<{ starts_at: string; ends_at: string }> = [
        { starts_at: utcStarts, ends_at: utcEnds },
      ];
      if (recurrence) {
        // An all-day series is a calendar-date series: repeating it in the
        // author's zone would move a summer occurrence to the previous day.
        const expansionInput = allDay ? { ...recurrence, timezone: "UTC" } : recurrence;
        const expanded = expandRecurrence(utcStarts, utcEnds, expansionInput);
        if (!expanded.ok) {
          res.status(400).json({ code: expanded.code, detail: expanded.detail });
          return;
        }
        occurrences = expanded.occurrences;
      }

      const createdEvents: EventRecord[] = occurrences.map((occurrence) => ({
        id: "ev_" + crypto.randomBytes(8).toString("hex"),
        classroom_id: classroomId,
        creator_id: req.user!.id,
        title: cleanTitle,
        description: cleanDesc,
        starts_at: occurrence.starts_at,
        ends_at: occurrence.ends_at,
        color: eventColor,
        event_type: eventType,
        audience: eventAudience,
        all_day: allDay ? 1 : 0,
        timezone: eventTimezone ?? null,
        sequence: 0,
        reminder_minutes: reminderMinutes,
        reminder_channels: serializeReminderChannels(channels),
        series_id: seriesId,
        created_at: nowIso,
        updated_at: nowIso,
      }));

      db.transaction(() => {
        const insert = db.prepare(
          `INSERT INTO events
             (id, classroom_id, creator_id, title, description, starts_at, ends_at,
              color, event_type, audience, all_day, timezone, sequence, reminder_minutes,
              reminder_channels, series_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`
        );
        for (const created of createdEvents) {
          insert.run(
            created.id,
            classroomId,
            req.user!.id,
            cleanTitle,
            cleanDesc,
            created.starts_at,
            created.ends_at,
            eventColor,
            eventType,
            eventAudience,
            allDay ? 1 : 0,
            eventTimezone ?? null,
            reminderMinutes,
            serializeReminderChannels(channels),
            seriesId,
            nowIso,
            nowIso
          );
          replaceEventRecipients(db, created.id, eventAudience, recipients);
        }
      })();

      // One notification for the whole series: a timetable of 30 lessons must
      // not turn into 30 pushes.
      const first = createdEvents[0];
      notifyEventCreated(
        db,
        first,
        eventRecipientUserIds(db, first),
        req.user!.id
      );

      const extras = loadEventExtras(db, [first.id], req.user!.id);
      res.status(201).json({
        ...formatEventResponse(
          {
            ...first,
            creator_username: req.user!.username,
            creator_display_name: req.user!.display_name,
          },
          extras.get(first.id)
        ),
        series_id: seriesId,
        series_count: createdEvents.length,
      });
    }
  );

  router.get(
    "/:classroom_id/events/:event_id",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroomId = req.classroom!.id;
      const { event_id } = req.params;

      const event = db
        .prepare(
          `SELECT e.*, COALESCE(u.username, 'unknown') as creator_username,
                  COALESCE(NULLIF(u.display_name, ''), u.username, 'unknown') as creator_display_name
           FROM events e
           LEFT JOIN users u ON u.id = e.creator_id
           WHERE e.id = ? AND e.classroom_id = ?`
        )
        .get(event_id, classroomId) as
        | (EventRecord & { creator_username: string; creator_display_name: string })
        | undefined;

      if (
        !event ||
        !canViewerSeeEvent(db, event, req.user!.id, req.callerRole)
      ) {
        res.status(404).json({
          code: "EVENT_NOT_FOUND",
          detail: "Событие не найдено.",
        });
        return;
      }

      const extras = loadEventExtras(db, [event.id], req.user!.id);
      res.json(formatEventResponse(event, extras.get(event.id)));
    }
  );

  router.patch(
    "/:classroom_id/events/:event_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(
      ["owner", "admin"],
      "Редактировать события могут только владелец и администраторы группы."
    ),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (
        !rejectUnknownFields(req, res, [
          "title",
          "description",
          "starts_at",
          "ends_at",
          "color",
          "event_type",
          "audience",
          "all_day",
          "timezone",
          "recipient_ids",
          "reminder_minutes",
          "reminder_channels",
        ])
      )
        return;
      const classroomId = req.classroom!.id;
      const { event_id } = req.params;
      const {
        title,
        description,
        starts_at,
        ends_at,
        color,
        event_type,
        audience,
        all_day,
        timezone: rawTimezone,
        recipient_ids,
        reminder_minutes,
        reminder_channels,
      } = req.body || {};

      const event = db
        .prepare("SELECT * FROM events WHERE id = ? AND classroom_id = ?")
        .get(event_id, classroomId) as EventRecord | undefined;

      const nextTimezone = normalizeEventTimezone(rawTimezone);
      if (nextTimezone === null) {
        res.status(400).json({
          code: "INVALID_TIMEZONE",
          detail: "Неизвестный часовой пояс события.",
        });
        return;
      }

      const nextAllDay = normalizeAllDay(all_day, Number(event?.all_day) === 1);
      if (nextAllDay === null) {
        res.status(400).json({
          code: "INVALID_ALL_DAY",
          detail: "Признак события на весь день задаётся true или false.",
        });
        return;
      }

      if (!event) {
        res.status(404).json({
          code: "EVENT_NOT_FOUND",
          detail: "Событие не найдено.",
        });
        return;
      }

      const beforeRecipients = eventRecipientUserIds(db, event);

      let nextColor = event.color || "zinc";
      if (color !== undefined) {
        const parsedColor = normalizeEventColor(color);
        if (!parsedColor) {
          res.status(400).json({
            code: "INVALID_EVENT_COLOR",
            detail: `Недопустимый цвет события. Допустимые значения: ${EVENT_COLORS.join(", ")}.`,
          });
          return;
        }
        nextColor = parsedColor;
      }

      const nextType = normalizeEventType(event_type, normalizeEventType(event.event_type) || "general");
      if (!nextType) {
        res.status(400).json({
          code: "INVALID_EVENT_TYPE",
          detail: `Недопустимый тип события. Допустимые значения: ${EVENT_TYPES.join(", ")}.`,
        });
        return;
      }

      const nextAudience = normalizeAudience(
        audience,
        event.audience === "subgroup" ? "subgroup" : "class"
      );
      if (!nextAudience) {
        res.status(400).json({
          code: "INVALID_EVENT_AUDIENCE",
          detail: "Адресаты события: весь класс или выбранные участники.",
        });
        return;
      }

      let recipients: string[];
      if (recipient_ids !== undefined) {
        const parsed = parseRecipientIds(recipient_ids);
        if (!parsed) {
          res.status(400).json({
            code: "INVALID_EVENT_RECIPIENTS",
            detail: "Некорректный список адресатов.",
          });
          return;
        }
        recipients = parsed;
      } else if (nextAudience === "subgroup") {
        recipients = beforeRecipients;
      } else {
        recipients = [];
      }
      if (nextAudience === "subgroup" && recipients.length === 0) {
        res.status(400).json({
          code: "INVALID_EVENT_RECIPIENTS",
          detail: "Выберите хотя бы одного участника для подгруппы.",
        });
        return;
      }
      if (nextAudience === "class") recipients = [];
      const missing = missingRecipientIds(db, classroomId, recipients);
      if (missing.length > 0) {
        res.status(400).json({
          code: "INVALID_EVENT_RECIPIENTS",
          detail: "Некоторые адресаты не являются участниками группы.",
        });
        return;
      }

      const nextReminder = normalizeReminderMinutes(
        reminder_minutes,
        event.reminder_minutes === null || event.reminder_minutes === undefined
          ? null
          : Number(event.reminder_minutes)
      );
      if (nextReminder === undefined) {
        res.status(400).json({
          code: "INVALID_REMINDER",
          detail: "Напоминание задаётся от 1 до 10080 минут до начала.",
        });
        return;
      }
      const nextChannels = normalizeReminderChannels(
        reminder_channels,
        parseReminderChannels(event.reminder_channels)
      );
      if (
        !nextChannels ||
        (nextReminder !== null && nextChannels.length === 0)
      ) {
        res.status(400).json({
          code: "INVALID_REMINDER_CHANNELS",
          detail: "Выберите хотя бы один канал напоминания: push или email.",
        });
        return;
      }

      let nextTitle = event.title;
      if (title !== undefined) {
        const trimmed = typeof title === "string" ? title.trim() : "";
        if (trimmed.length < 2 || trimmed.length > 150) {
          res.status(400).json({
            code: "INVALID_EVENT_INPUT",
            detail: "Название события должно содержать от 2 до 150 символов.",
          });
          return;
        }
        nextTitle = trimmed;
      }

      let nextDesc = event.description;
      if (description !== undefined) {
        const trimmedDesc =
          typeof description === "string" && description.trim() ? description.trim() : null;
        if (trimmedDesc && trimmedDesc.length > MAX_EVENT_DESC_LENGTH) {
          res.status(400).json({
            code: "DESCRIPTION_TOO_LONG",
            detail: `Описание события не может превышать ${MAX_EVENT_DESC_LENGTH} символов.`,
          });
          return;
        }
        nextDesc = trimmedDesc;
      }

      const rawStarts = starts_at !== undefined ? starts_at : event.starts_at;
      const rawEnds = ends_at !== undefined ? ends_at : event.ends_at;
      const startDate = new Date(rawStarts);
      const endDate = new Date(rawEnds);

      if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
        res.status(400).json({
          code: "INVALID_EVENT_TIME",
          detail: "Некорректный формат даты или времени события.",
        });
        return;
      }

      if (endDate.getTime() <= startDate.getTime()) {
        res.status(400).json({
          code: "INVALID_EVENT_RANGE",
          detail: "Время окончания события должно быть позже времени начала.",
        });
        return;
      }

      const range = nextAllDay
        ? allDayUtcRange(startDate, endDate)
        : { starts_at: startDate.toISOString(), ends_at: endDate.toISOString() };
      const utcStarts = range.starts_at;
      const utcEnds = range.ends_at;
      const nowIso = new Date().toISOString();
      const nextSequence = Math.max(0, Number(event.sequence) || 0) + 1;

      db.transaction(() => {
        db.prepare(
          `UPDATE events
           SET title = ?, description = ?, starts_at = ?, ends_at = ?, color = ?,
               event_type = ?, audience = ?, all_day = ?, timezone = ?, sequence = ?, reminder_minutes = ?,
               reminder_channels = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          nextTitle,
          nextDesc,
          utcStarts,
          utcEnds,
          nextColor,
          nextType,
          nextAudience,
          nextAllDay ? 1 : 0,
          nextTimezone === undefined ? event.timezone ?? null : nextTimezone,
          nextSequence,
          nextReminder,
          serializeReminderChannels(nextChannels),
          nowIso,
          event.id
        );
        replaceEventRecipients(db, event.id, nextAudience, recipients);
        // A moved event or a new offset describes a *different* reminder.
        // Clear the delivery ledger so the engine can fire it again, while a
        // pure description/colour edit keeps the already-sent reminders.
        const reminderScheduleChanged =
          utcStarts !== event.starts_at ||
          (nextReminder === null ? null : Number(nextReminder)) !==
            (event.reminder_minutes === null || event.reminder_minutes === undefined
              ? null
              : Number(event.reminder_minutes));
        if (reminderScheduleChanged) {
          db.prepare("DELETE FROM event_reminder_deliveries WHERE event_id = ?").run(event.id);
        }
      })();

      const after: EventRecord = {
        ...event,
        title: nextTitle,
        description: nextDesc,
        starts_at: utcStarts,
        ends_at: utcEnds,
        color: nextColor,
        event_type: nextType,
        audience: nextAudience,
        all_day: nextAllDay ? 1 : 0,
        timezone: nextTimezone === undefined ? event.timezone ?? null : nextTimezone,
        sequence: nextSequence,
        reminder_minutes: nextReminder,
        reminder_channels: serializeReminderChannels(nextChannels),
        updated_at: nowIso,
      };
      const afterRecipients = eventRecipientUserIds(db, after);
      const recipientsChanged =
        beforeRecipients.length !== afterRecipients.length ||
        beforeRecipients.some((id) => !afterRecipients.includes(id));
      notifyEventChanged(
        db,
        after,
        event,
        Array.from(new Set([...beforeRecipients, ...afterRecipients])),
        req.user!.id,
        recipientsChanged
      );

      const creator = db
        .prepare("SELECT username, display_name FROM users WHERE id = ?")
        .get(event.creator_id) as { username: string; display_name: string } | undefined;
      const extras = loadEventExtras(db, [event.id], req.user!.id);
      res.json(
        formatEventResponse(
          {
            ...after,
            creator_username: creator ? creator.username : "unknown",
            creator_display_name: creator ? creator.display_name || creator.username : "unknown",
          },
          extras.get(event.id)
        )
      );
    }
  );

  router.delete(
    "/:classroom_id/events/:event_id",
    authenticateUser,
    loadClassroomMember,
    requireClassroomRole(
      ["owner", "admin"],
      "Удалять события могут только владелец и администраторы группы."
    ),
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroomId = req.classroom!.id;
      const { event_id } = req.params;

      const event = db
        .prepare("SELECT * FROM events WHERE id = ? AND classroom_id = ?")
        .get(event_id, classroomId) as EventRecord | undefined;
      if (!event) {
        res.status(404).json({
          code: "EVENT_NOT_FOUND",
          detail: "Событие не найдено.",
        });
        return;
      }
      const recipients = eventRecipientUserIds(db, event);

      if (req.query.scope === "series" && event.series_id) {
        const series = db
          .prepare(
            "SELECT * FROM events WHERE classroom_id = ? AND series_id = ? ORDER BY starts_at"
          )
          .all(classroomId, event.series_id) as EventRecord[];
        const cancelAt = new Date().toISOString();
        const cancel = db.prepare(
          `INSERT INTO event_cancellations
             (uid, classroom_id, title, starts_at, ends_at, sequence,
              audience, recipient_ids, canceled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(uid) DO UPDATE SET
             title = excluded.title,
             starts_at = excluded.starts_at,
             ends_at = excluded.ends_at,
             sequence = excluded.sequence,
             audience = excluded.audience,
             recipient_ids = excluded.recipient_ids,
             canceled_at = excluded.canceled_at`
        );
        const remove = db.prepare("DELETE FROM events WHERE id = ? AND classroom_id = ?");
        db.transaction(() => {
          for (const row of series) {
            const rowRecipients = eventRecipientUserIds(db, row);
            cancel.run(
              eventUid(row.id),
              classroomId,
              row.title,
              row.starts_at,
              row.ends_at,
              Math.max(0, Number(row.sequence) || 0) + 1,
              row.audience === "subgroup" ? "subgroup" : "class",
              row.audience === "subgroup" ? `,${rowRecipients.join(",")},` : "",
              cancelAt
            );
            remove.run(row.id, classroomId);
            forgetItemState(db, "class", [row.id]);
          }
        })();
        // One notification for the series, matching the one-push creation rule.
        notifyEventCanceled(db, event, recipients, req.user!.id);
        res.json({ success: true, deleted: series.length, message: "Серия событий удалена." });
        return;
      }

      db.transaction(() => {
        db.prepare(
          `INSERT INTO event_cancellations
             (uid, classroom_id, title, starts_at, ends_at, sequence,
              audience, recipient_ids, canceled_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(uid) DO UPDATE SET
             title = excluded.title,
             starts_at = excluded.starts_at,
             ends_at = excluded.ends_at,
             sequence = excluded.sequence,
             audience = excluded.audience,
             recipient_ids = excluded.recipient_ids,
             canceled_at = excluded.canceled_at`
        ).run(
          eventUid(event.id),
          classroomId,
          event.title,
          event.starts_at,
          event.ends_at,
          Math.max(0, Number(event.sequence) || 0) + 1,
          event.audience === "subgroup" ? "subgroup" : "class",
          event.audience === "subgroup" ? `,${recipients.join(",")},` : "",
          new Date().toISOString()
        );
        db.prepare("DELETE FROM events WHERE id = ? AND classroom_id = ?").run(event_id, classroomId);
        // The overlay has no foreign key (its id is polymorphic), so remove the
        // per-user hidden/pinned/note rows explicitly instead of leaving them
        // behind for a future event that reuses the id.
        forgetItemState(db, "class", [event_id]);
      })();

      notifyEventCanceled(db, event, recipients, req.user!.id);
      res.json({ success: true, message: "Событие удалено." });
    }
  );

  router.put(
    "/:classroom_id/events/:event_id/rsvp",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["status"])) return;
      const classroomId = req.classroom!.id;
      const { event_id } = req.params;
      const event = db
        .prepare("SELECT id, audience FROM events WHERE id = ? AND classroom_id = ?")
        .get(event_id, classroomId) as { id: string; audience: string } | undefined;
      if (!event || !canViewerSeeEvent(db, event, req.user!.id, req.callerRole)) {
        res.status(404).json({ code: "EVENT_NOT_FOUND", detail: "Событие не найдено." });
        return;
      }

      const status = req.body?.status;
      if (status === null || status === "" || status === undefined) {
        db.prepare("DELETE FROM event_rsvps WHERE event_id = ? AND user_id = ?").run(
          event.id,
          req.user!.id
        );
      } else if (status === "going" || status === "not_going") {
        db.prepare(
          `INSERT INTO event_rsvps (event_id, user_id, status, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(event_id, user_id) DO UPDATE SET
             status = excluded.status,
             updated_at = excluded.updated_at`
        ).run(event.id, req.user!.id, status, new Date().toISOString());
      } else {
        res.status(400).json({
          code: "INVALID_RSVP",
          detail: "Ответ может быть going, not_going или null.",
        });
        return;
      }

      const extras = loadEventExtras(db, [event.id], req.user!.id);
      res.json(extras.get(event.id) || {
        recipient_ids: [],
        going_count: 0,
        not_going_count: 0,
        my_rsvp: null,
      });
    }
  );

  return router;
}
