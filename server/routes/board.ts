import crypto from "crypto";
import express from "express";
import type Database from "better-sqlite3";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  createLoadClassroomMember,
  installRouteRateLimits,
} from "../middleware.ts";
import { rejectUnknownFields } from "../validation.ts";
import {
  BOARD_BODY_MAX,
  BOARD_KIND_COLORS,
  BOARD_KINDS,
  BOARD_MAX_COORD,
  BOARD_MAX_ITEMS,
  BOARD_MAX_Z,
  BOARD_TITLE_MAX,
  boardItemId,
  canEditBoardItem,
  defaultBoardPlacement,
  formatBoardItem,
  normalizeBoardColor,
  normalizeBoardCoordinate,
  normalizeBoardDate,
  normalizeBoardKind,
  normalizeBoardPinned,
  type BoardItemRow,
} from "../board.ts";
import type { AppRequest, RateLimitConfig } from "../types.ts";

interface BoardRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
}

const BOARD_FIELDS = [
  "kind",
  "title",
  "body",
  "date_at",
  "color",
  "pinned",
  "x",
  "y",
  "z",
] as const;

function loadBoardItem(
  db: Database.Database,
  classroomId: string,
  itemId: string
): BoardItemRow | undefined {
  return db
    .prepare(
      `SELECT b.*, u.username AS creator_username,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS creator_display_name
       FROM class_board_items b
       LEFT JOIN users u ON u.id = b.creator_id
       WHERE b.id = ? AND b.classroom_id = ?`
    )
    .get(itemId, classroomId) as BoardItemRow | undefined;
}

function listBoardItems(db: Database.Database, classroomId: string): BoardItemRow[] {
  return db
    .prepare(
      `SELECT b.*, u.username AS creator_username,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS creator_display_name
       FROM class_board_items b
       LEFT JOIN users u ON u.id = b.creator_id
       WHERE b.classroom_id = ?
       ORDER BY b.pinned DESC,
                CASE WHEN b.date_at IS NULL THEN 1 ELSE 0 END ASC,
                b.date_at ASC,
                b.updated_at DESC`
    )
    .all(classroomId) as BoardItemRow[];
}

function invalid(res: express.Response, code: string, detail: string): void {
  res.status(400).json({ code, detail });
}

export function createBoardRouter({ db, enableRateLimit, rateLimits }: BoardRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  const loadClassroomMember = createLoadClassroomMember(db);
  const mutateLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 90 },
    enableRateLimit
  );

  router.get(
    "/:classroom_id/board",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      res.json(listBoardItems(db, req.classroom!.id).map(formatBoardItem));
    }
  );

  router.post(
    "/:classroom_id/board",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, [...BOARD_FIELDS])) return;
      const classroomId = req.classroom!.id;
      const body = req.body || {};

      const count = (
        db
          .prepare("SELECT COUNT(*) AS count FROM class_board_items WHERE classroom_id = ?")
          .get(classroomId) as { count: number }
      ).count;
      if (Number(count) >= BOARD_MAX_ITEMS) {
        res.status(400).json({
          code: "BOARD_FULL",
          detail: `В хранилище уже ${BOARD_MAX_ITEMS} карточек. Удалите ненужные, чтобы добавить новые.`,
        });
        return;
      }

      const kind = normalizeBoardKind(body.kind, "note");
      if (!kind) {
        invalid(res, "INVALID_BOARD_KIND", `Тип карточки: ${BOARD_KINDS.join(", ")}.`);
        return;
      }

      const cleanTitle = typeof body.title === "string" ? body.title.trim() : "";
      if (cleanTitle.length < 2 || cleanTitle.length > BOARD_TITLE_MAX) {
        invalid(res, "INVALID_BOARD_ITEM", `Заголовок карточки — от 2 до ${BOARD_TITLE_MAX} символов.`);
        return;
      }

      let cleanBody: string | null = null;
      if (body.body !== undefined && body.body !== null) {
        if (typeof body.body !== "string") {
          invalid(res, "INVALID_BOARD_ITEM", "Описание карточки должно быть текстом.");
          return;
        }
        const trimmed = body.body.trim();
        if (trimmed.length > BOARD_BODY_MAX) {
          invalid(res, "INVALID_BOARD_ITEM", `Описание не может быть длиннее ${BOARD_BODY_MAX} символов.`);
          return;
        }
        cleanBody = trimmed || null;
      }

      let dateAt: string | null = null;
      if (body.date_at !== undefined) {
        const parsedDate = normalizeBoardDate(body.date_at);
        if (parsedDate === undefined) {
          invalid(res, "INVALID_BOARD_DATE", "Дата указывается в формате ГГГГ-ММ-ДД.");
          return;
        }
        dateAt = parsedDate;
      }
      if (kind !== "note" && !dateAt) {
        invalid(res, "INVALID_BOARD_DATE", "Для даты или мероприятия укажите дату.");
        return;
      }

      const color = normalizeBoardColor(body.color, BOARD_KIND_COLORS[kind]);
      if (!color) {
        invalid(res, "INVALID_BOARD_COLOR", "Недопустимый цвет карточки.");
        return;
      }

      const pinned = normalizeBoardPinned(body.pinned, 0);
      if (pinned === null) {
        invalid(res, "INVALID_BOARD_ITEM", "Флаг закрепления должен быть true или false.");
        return;
      }

      const placement = defaultBoardPlacement(db, classroomId);
      const x = normalizeBoardCoordinate(body.x, placement.x);
      const y = normalizeBoardCoordinate(body.y, placement.y);
      const z = normalizeBoardCoordinate(body.z, placement.z, BOARD_MAX_Z, 1);
      if (x === null || y === null || z === null) {
        invalid(
          res,
          "INVALID_BOARD_POSITION",
          `Координаты — целые числа от 0 до ${BOARD_MAX_COORD}, слой — от 1 до ${BOARD_MAX_Z}.`
        );
        return;
      }

      const id = boardItemId();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO class_board_items
           (id, classroom_id, creator_id, kind, title, body, date_at, color,
            pinned, x, y, z, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        classroomId,
        req.user!.id,
        kind,
        cleanTitle,
        cleanBody,
        kind === "note" ? null : dateAt,
        color,
        pinned,
        x,
        y,
        z,
        now,
        now
      );

      const created = loadBoardItem(db, classroomId, id);
      res.status(201).json(formatBoardItem(created!));
    }
  );

  router.patch(
    "/:classroom_id/board/:item_id",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, [...BOARD_FIELDS])) return;
      const classroomId = req.classroom!.id;
      const item = loadBoardItem(db, classroomId, req.params.item_id);
      if (!item) {
        res.status(404).json({ code: "BOARD_ITEM_NOT_FOUND", detail: "Карточка не найдена." });
        return;
      }
      if (!canEditBoardItem(item, req.user!.id, req.callerRole)) {
        res.status(403).json({
          code: "FORBIDDEN",
          detail: "Менять карточку может её автор или администратор группы.",
        });
        return;
      }

      const body = req.body || {};
      if (Object.keys(body).length === 0) {
        invalid(res, "NO_CHANGES", "Нет полей для изменения.");
        return;
      }

      let nextTitle = item.title;
      if (body.title !== undefined) {
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (title.length < 2 || title.length > BOARD_TITLE_MAX) {
          invalid(res, "INVALID_BOARD_ITEM", `Заголовок карточки — от 2 до ${BOARD_TITLE_MAX} символов.`);
          return;
        }
        nextTitle = title;
      }

      let nextBody = item.body;
      if (body.body !== undefined) {
        if (body.body !== null && typeof body.body !== "string") {
          invalid(res, "INVALID_BOARD_ITEM", "Описание карточки должно быть текстом.");
          return;
        }
        const trimmed = typeof body.body === "string" ? body.body.trim() : "";
        if (trimmed.length > BOARD_BODY_MAX) {
          invalid(res, "INVALID_BOARD_ITEM", `Описание не может быть длиннее ${BOARD_BODY_MAX} символов.`);
          return;
        }
        nextBody = trimmed || null;
      }

      const nextKind = normalizeBoardKind(body.kind, normalizeBoardKind(item.kind) || "note");
      if (!nextKind) {
        invalid(res, "INVALID_BOARD_KIND", `Тип карточки: ${BOARD_KINDS.join(", ")}.`);
        return;
      }

      const dateAt = normalizeBoardDate(body.date_at === undefined ? item.date_at : body.date_at);
      if (dateAt === undefined) {
        invalid(res, "INVALID_BOARD_DATE", "Дата указывается в формате ГГГГ-ММ-ДД.");
        return;
      }
      const nextDate = nextKind === "note" ? null : dateAt;
      if (nextKind !== "note" && !nextDate) {
        invalid(res, "INVALID_BOARD_DATE", "Для даты или мероприятия укажите дату.");
        return;
      }

      const nextColor = normalizeBoardColor(
        body.color === undefined ? item.color : body.color,
        BOARD_KIND_COLORS[nextKind]
      );
      if (!nextColor) {
        invalid(res, "INVALID_BOARD_COLOR", "Недопустимый цвет карточки.");
        return;
      }

      const nextPinned = normalizeBoardPinned(body.pinned, item.pinned);
      if (nextPinned === null) {
        invalid(res, "INVALID_BOARD_ITEM", "Флаг закрепления должен быть true или false.");
        return;
      }

      const x = normalizeBoardCoordinate(body.x, item.x);
      const y = normalizeBoardCoordinate(body.y, item.y);
      const z = normalizeBoardCoordinate(body.z, item.z, BOARD_MAX_Z, 1);
      if (x === null || y === null || z === null) {
        invalid(
          res,
          "INVALID_BOARD_POSITION",
          `Координаты — целые числа от 0 до ${BOARD_MAX_COORD}, слой — от 1 до ${BOARD_MAX_Z}.`
        );
        return;
      }

      db.prepare(
        `UPDATE class_board_items
         SET kind = ?, title = ?, body = ?, date_at = ?, color = ?,
             pinned = ?, x = ?, y = ?, z = ?, updated_at = ?
         WHERE id = ? AND classroom_id = ?`
      ).run(
        nextKind,
        nextTitle,
        nextBody,
        nextDate,
        nextColor,
        nextPinned,
        x,
        y,
        z,
        new Date().toISOString(),
        item.id,
        classroomId
      );

      res.json(formatBoardItem(loadBoardItem(db, classroomId, item.id)!));
    }
  );

  router.post(
    "/:classroom_id/board/:item_id/layer",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["direction"])) return;
      const classroomId = req.classroom!.id;
      const item = loadBoardItem(db, classroomId, req.params.item_id);
      if (!item) {
        res.status(404).json({ code: "BOARD_ITEM_NOT_FOUND", detail: "Карточка не найдена." });
        return;
      }
      if (!canEditBoardItem(item, req.user!.id, req.callerRole)) {
        res.status(403).json({
          code: "FORBIDDEN",
          detail: "Менять слой карточки может её автор или администратор группы.",
        });
        return;
      }

      const direction = req.body?.direction;
      if (direction !== "up" && direction !== "down" && direction !== "front") {
        invalid(res, "INVALID_BOARD_LAYER", "Направление слоя: up, down или front.");
        return;
      }

      const orderedIds = (
        db
          .prepare(
            `SELECT id FROM class_board_items
             WHERE classroom_id = ?
             ORDER BY z ASC, created_at ASC, id ASC`
          )
          .all(classroomId) as Array<{ id: string }>
      ).map((row) => row.id);
      const index = orderedIds.indexOf(item.id);
      if (index === -1) {
        res.status(404).json({ code: "BOARD_ITEM_NOT_FOUND", detail: "Карточка не найдена." });
        return;
      }

      let nextIndex = index;
      if (direction === "front") nextIndex = orderedIds.length - 1;
      if (direction === "up") nextIndex = Math.min(orderedIds.length - 1, index + 1);
      if (direction === "down") nextIndex = Math.max(0, index - 1);

      if (nextIndex !== index) {
        orderedIds.splice(index, 1);
        orderedIds.splice(nextIndex, 0, item.id);
        const updateLayer = db.prepare(
          "UPDATE class_board_items SET z = ? WHERE id = ? AND classroom_id = ?"
        );
        const now = new Date().toISOString();
        db.transaction(() => {
          orderedIds.forEach((id, layer) => updateLayer.run(layer + 1, id, classroomId));
          db.prepare("UPDATE class_board_items SET updated_at = ? WHERE id = ? AND classroom_id = ?").run(
            now,
            item.id,
            classroomId
          );
        })();
      }

      res.json(listBoardItems(db, classroomId).map(formatBoardItem));
    }
  );

  router.get(
    "/:classroom_id/board/links",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const rows = db
        .prepare(
          `SELECT id, classroom_id, from_item_id, to_item_id, created_at
           FROM class_board_links
           WHERE classroom_id = ?
           ORDER BY created_at ASC`
        )
        .all(req.classroom!.id) as Array<{
        id: string;
        classroom_id: string;
        from_item_id: string;
        to_item_id: string;
        created_at: string;
      }>;
      res.json(rows);
    }
  );

  router.post(
    "/:classroom_id/board/links",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["from_item_id", "to_item_id"])) return;
      const classroomId = req.classroom!.id;
      const fromItemId = req.body?.from_item_id;
      const toItemId = req.body?.to_item_id;
      if (
        typeof fromItemId !== "string" ||
        typeof toItemId !== "string" ||
        !fromItemId ||
        !toItemId ||
        fromItemId === toItemId
      ) {
        res.status(400).json({
          code: "INVALID_LINK",
          detail: "Связка должна соединять две разные карточки этой группы.",
        });
        return;
      }
      const from = loadBoardItem(db, classroomId, fromItemId);
      const to = loadBoardItem(db, classroomId, toItemId);
      if (!from || !to) {
        res.status(404).json({
          code: "BOARD_ITEM_NOT_FOUND",
          detail: "Одна из карточек не найдена в этой группе.",
        });
        return;
      }
      const existing = db
        .prepare(
          `SELECT id, classroom_id, from_item_id, to_item_id, created_at
           FROM class_board_links
           WHERE classroom_id = ? AND
             ((from_item_id = ? AND to_item_id = ?) OR
              (from_item_id = ? AND to_item_id = ?))`
        )
        .get(classroomId, fromItemId, toItemId, toItemId, fromItemId) as
        | { id: string; classroom_id: string; from_item_id: string; to_item_id: string; created_at: string }
        | undefined;
      if (existing) {
        res.json(existing);
        return;
      }
      const { count } = db
        .prepare("SELECT COUNT(*) AS count FROM class_board_links WHERE classroom_id = ?")
        .get(classroomId) as { count: number };
      if (count >= 500) {
        res.status(400).json({
          code: "TOO_MANY_LINKS",
          detail: "В группе уже слишком много связок. Удалите лишние.",
        });
        return;
      }
      const link = {
        id: "blk_" + crypto.randomBytes(10).toString("hex"),
        classroom_id: classroomId,
        from_item_id: fromItemId,
        to_item_id: toItemId,
        created_at: new Date().toISOString(),
      };
      db.prepare(
        `INSERT INTO class_board_links
           (id, classroom_id, from_item_id, to_item_id, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(link.id, link.classroom_id, link.from_item_id, link.to_item_id, link.created_at);
      res.status(201).json(link);
    }
  );

  router.delete(
    "/:classroom_id/board/links/:link_id",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const result = db
        .prepare("DELETE FROM class_board_links WHERE id = ? AND classroom_id = ?")
        .run(req.params.link_id, req.classroom!.id);
      if (result.changes === 0) {
        res.status(404).json({ code: "LINK_NOT_FOUND", detail: "Связка не найдена." });
        return;
      }
      res.json({ success: true, message: "Связка удалена." });
    }
  );

  router.delete(
    "/:classroom_id/board/:item_id",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const classroomId = req.classroom!.id;
      const item = loadBoardItem(db, classroomId, req.params.item_id);
      if (!item) {
        res.status(404).json({ code: "BOARD_ITEM_NOT_FOUND", detail: "Карточка не найдена." });
        return;
      }
      if (!canEditBoardItem(item, req.user!.id, req.callerRole)) {
        res.status(403).json({
          code: "FORBIDDEN",
          detail: "Удалить карточку может её автор или администратор группы.",
        });
        return;
      }
      db.prepare("DELETE FROM class_board_items WHERE id = ? AND classroom_id = ?").run(
        item.id,
        classroomId
      );
      res.json({ success: true, message: "Карточка удалена." });
    }
  );

  return router;
}
