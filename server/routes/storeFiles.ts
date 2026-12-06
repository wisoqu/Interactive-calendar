import crypto from "crypto";
import fs from "fs";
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
  STORE_DESCRIPTION_MAX,
  STORE_FILE_MAX_BYTES,
  STORE_MAX_ITEMS,
  STORE_TITLE_MAX,
  cleanupExpiredStoreFiles,
  formatStoreFile,
  normalizeStoreDescription,
  normalizeStoreLink,
  normalizeStoreTitle,
  resolveStoreFile,
  storeFileExpiry,
  storeUploadedFile,
  type StoreFileRecord,
  type StoreFileRow,
} from "../storeFiles.ts";
import type { AppRequest, RateLimitConfig } from "../types.ts";

interface StoreFilesRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
  uploadDir: string;
}

const STORE_FIELDS = [
  "kind",
  "title",
  "description",
  "url",
  "data_url",
  "file_name",
  "mime_type",
] as const;

function loadFile(
  db: Database.Database,
  classroomId: string,
  fileId: string
): StoreFileRow | undefined {
  return db
    .prepare(
      `SELECT f.*, u.username AS uploader_username,
              COALESCE(NULLIF(u.display_name, ''), u.username) AS uploader_display_name
       FROM class_files f
       LEFT JOIN users u ON u.id = f.uploader_id
       WHERE f.id = ? AND f.classroom_id = ?`
    )
    .get(fileId, classroomId) as StoreFileRow | undefined;
}

export function createStoreFilesRouter({
  db,
  enableRateLimit,
  rateLimits,
  uploadDir,
}: StoreFilesRouterDeps) {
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
    { windowMs: 60_000, max: 40 },
    enableRateLimit
  );

  // Expired files disappear from the list immediately, even if the hourly
  // cleanup job has not run yet.
  router.get(
    "/:classroom_id/files",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      try {
        cleanupExpiredStoreFiles(db, uploadDir);
      } catch {
        // A missing file on disk must not break the whole workspace.
      }
      const rows = db
        .prepare(
          `SELECT f.*, u.username AS uploader_username,
                  COALESCE(NULLIF(u.display_name, ''), u.username) AS uploader_display_name
           FROM class_files f
           LEFT JOIN users u ON u.id = f.uploader_id
           WHERE f.classroom_id = ? AND f.expires_at > ?
           ORDER BY f.created_at DESC`
        )
        .all(req.classroom!.id, new Date().toISOString()) as StoreFileRow[];
      res.json(rows.map(formatStoreFile));
    }
  );

  router.post(
    "/:classroom_id/files",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, [...STORE_FIELDS])) return;
      const classroomId = req.classroom!.id;
      const body = (req.body || {}) as Record<string, unknown>;

      const { count } = db
        .prepare("SELECT COUNT(*) AS count FROM class_files WHERE classroom_id = ?")
        .get(classroomId) as { count: number };
      if (count >= STORE_MAX_ITEMS) {
        res.status(400).json({
          code: "STORE_FULL",
          detail: `В хранилище уже ${STORE_MAX_ITEMS} файлов. Удалите что-нибудь, чтобы продолжить.`,
        });
        return;
      }

      const title = normalizeStoreTitle(body.title);
      if (!title) {
        res.status(400).json({
          code: "INVALID_TITLE",
          detail: `Название должно быть от 1 до ${STORE_TITLE_MAX} символов.`,
        });
        return;
      }
      const description = normalizeStoreDescription(body.description);
      if (description === undefined) {
        res.status(400).json({
          code: "INVALID_DESCRIPTION",
          detail: `Описание должно быть не длиннее ${STORE_DESCRIPTION_MAX} символов.`,
        });
        return;
      }

      let kind: "link" | "image" | "document";
      let url: string | null = null;
      let uploaded:
        | {
            relativePath: string;
            fileName: string;
            mimeType: string;
            sizeBytes: number;
          }
        | null = null;

      if (body.kind === "link") {
        const link = normalizeStoreLink(body.url);
        if (!link) {
          res.status(400).json({
            code: "INVALID_URL",
            detail: "Ссылка должна начинаться с http:// или https://.",
          });
          return;
        }
        kind = "link";
        url = link;
      } else if (body.kind === "file") {
        const stored = storeUploadedFile(body.data_url, body.file_name, uploadDir);
        if (!stored.ok) {
          res.status(400).json({ code: stored.code, detail: stored.detail });
          return;
        }
        kind = stored.kind;
        uploaded = {
          relativePath: stored.relativePath,
          fileName: stored.fileName,
          mimeType: stored.mimeType,
          sizeBytes: stored.sizeBytes,
        };
      } else {
        res.status(400).json({
          code: "INVALID_KIND",
          detail: "Укажите, что добавляете: ссылку или файл.",
        });
        return;
      }

      const now = new Date().toISOString();
      const record: StoreFileRecord = {
        id: "file_" + crypto.randomBytes(10).toString("hex"),
        classroom_id: classroomId,
        uploader_id: req.user!.id,
        kind,
        title,
        description: description || null,
        url,
        file_path: uploaded?.relativePath || null,
        file_name: uploaded?.fileName || null,
        mime_type: uploaded?.mimeType || null,
        size_bytes: uploaded?.sizeBytes || 0,
        created_at: now,
        expires_at: storeFileExpiry(),
      };

      try {
        db.prepare(
          `INSERT INTO class_files
             (id, classroom_id, uploader_id, kind, title, description, url,
              file_path, file_name, mime_type, size_bytes, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          record.id,
          record.classroom_id,
          record.uploader_id,
          record.kind,
          record.title,
          record.description,
          record.url,
          record.file_path,
          record.file_name,
          record.mime_type,
          record.size_bytes,
          record.created_at,
          record.expires_at
        );
      } catch (err) {
        if (record.file_path) {
          const target = resolveStoreFile(uploadDir, record.file_path);
          if (target) fs.rmSync(target, { force: true });
        }
        throw err;
      }

      const created = loadFile(db, classroomId, record.id);
      res.status(201).json(formatStoreFile(created || { ...record, uploader_username: req.user!.username, uploader_display_name: req.user!.display_name }));
    }
  );

  router.get(
    "/:classroom_id/files/:file_id/content",
    authenticateUser,
    loadClassroomMember,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const file = loadFile(db, req.classroom!.id, req.params.file_id);
      if (!file || file.kind === "link" || !file.file_path) {
        res.status(404).json({ code: "FILE_NOT_FOUND", detail: "Файл не найден." });
        return;
      }
      if (new Date(file.expires_at).getTime() <= Date.now()) {
        res.status(410).json({ code: "FILE_EXPIRED", detail: "Срок хранения файла истёк." });
        return;
      }
      const target = resolveStoreFile(uploadDir, file.file_path);
      if (!target || !fs.existsSync(target)) {
        res.status(404).json({ code: "FILE_NOT_FOUND", detail: "Файл не найден." });
        return;
      }
      const inline = file.kind === "image" && req.query.inline === "1";
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.type(file.mime_type || "application/octet-stream");
      res.setHeader(
        "Content-Disposition",
        `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.file_name || "file")}`
      );
      res.sendFile(target);
    }
  );

  router.delete(
    "/:classroom_id/files/:file_id",
    authenticateUser,
    loadClassroomMember,
    mutateLimiter,
    (rawReq, res) => {
      const req = rawReq as AppRequest;
      const file = loadFile(db, req.classroom!.id, req.params.file_id);
      if (!file) {
        res.status(404).json({ code: "FILE_NOT_FOUND", detail: "Файл не найден." });
        return;
      }
      const canDelete =
        file.uploader_id === req.user!.id ||
        req.callerRole === "owner" ||
        req.callerRole === "admin";
      if (!canDelete) {
        res.status(403).json({
          code: "FORBIDDEN",
          detail: "Удалить файл может его автор или администратор группы.",
        });
        return;
      }
      db.prepare("DELETE FROM class_files WHERE id = ? AND classroom_id = ?").run(
        file.id,
        req.classroom!.id
      );
      if (file.file_path) {
        const target = resolveStoreFile(uploadDir, file.file_path);
        if (target) fs.rmSync(target, { force: true });
      }
      res.json({ success: true, message: "Файл удалён." });
    }
  );

  return router;
}

export { STORE_FILE_MAX_BYTES };
