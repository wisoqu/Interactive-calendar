import crypto from "crypto";
import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { detectAvatarImage } from "./avatar.ts";
import { removeStoredImage, resolveStoredImage } from "./images.ts";

/** A shared file may not outlive one month, per the product rule. */
export const STORE_FILE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const STORE_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const STORE_TITLE_MAX = 120;
export const STORE_DESCRIPTION_MAX = 1000;
export const STORE_MAX_ITEMS = 300;

export type StoreFileKind = "link" | "image" | "document";

export interface StoreFileRecord {
  id: string;
  classroom_id: string;
  uploader_id: string;
  kind: StoreFileKind;
  title: string;
  description: string | null;
  url: string | null;
  file_path: string | null;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number;
  created_at: string;
  expires_at: string;
}

export interface StoreFileRow extends StoreFileRecord {
  uploader_username: string | null;
  uploader_display_name: string | null;
}

export type StoreUploadResult =
  | {
      ok: true;
      kind: "image" | "document";
      relativePath: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
    }
  | { ok: false; code: string; detail: string };

export function formatStoreFile(row: StoreFileRow) {
  return {
    id: row.id,
    classroom_id: row.classroom_id,
    uploader_id: row.uploader_id,
    uploader_username: row.uploader_username || "unknown",
    uploader_display_name:
      row.uploader_display_name || row.uploader_username || "unknown",
    kind: row.kind,
    title: row.title,
    description: row.description || null,
    url: row.url || null,
    file_name: row.file_name || null,
    mime_type: row.mime_type || null,
    size_bytes: Number(row.size_bytes || 0),
    content_url:
      row.kind !== "link" && row.file_path
        ? `/api/classrooms/${encodeURIComponent(row.classroom_id)}/files/${encodeURIComponent(row.id)}/content${row.kind === "image" ? "?inline=1" : ""}`
        : null,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

export function normalizeStoreTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.trim().replace(/\s+/g, " ");
  if (!title || title.length > STORE_TITLE_MAX || /[\x00-\x1F\x7F]/.test(title)) {
    return null;
  }
  return title;
}

export function normalizeStoreDescription(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const description = value.replace(/\r\n/g, "\n").trim();
  if (description.length > STORE_DESCRIPTION_MAX || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(description)) {
    return undefined;
  }
  return description || null;
}

export function normalizeStoreLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  if (!candidate || candidate.length > 2048 || /[\s\x00-\x1F\x7F]/.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeFileName(value: unknown): string {
  if (typeof value !== "string") return "file";
  const base = value.split(/[\\/]/).pop() || "file";
  const cleaned = base.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, 120);
  return cleaned || "file";
}

interface DetectedFile {
  extension: string;
  mimeType: string;
  kind: "image" | "document";
}

function detectFile(buffer: Buffer, originalName: string): DetectedFile | null {
  const avatars = detectAvatarImage(buffer);
  if (avatars) {
    return {
      extension: avatars.extension === "png" ? "png" : "jpg",
      mimeType: avatars.mimeType,
      kind: "image",
    };
  }
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
    return { extension: "pdf", mimeType: "application/pdf", kind: "document" };
  }
  const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (isZip) {
    const extension = path.extname(originalName).toLowerCase();
    const office: Record<string, string> = {
      ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    };
    if (office[extension]) {
      return { extension: extension.slice(1), mimeType: office[extension], kind: "document" };
    }
    return null;
  }
  const extension = path.extname(originalName).toLowerCase();
  if (extension === ".txt" || extension === ".csv") {
    const text = buffer.toString("utf8");
    if (text.includes("\uFFFD") || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text)) return null;
    return {
      extension: extension.slice(1),
      mimeType: extension === ".csv" ? "text/csv" : "text/plain",
      kind: "document",
    };
  }
  return null;
}

/**
 * Accepts the same JSON data-URL transport as avatars and chat photos. The
 * declared MIME type is ignored: the real bytes decide the extension.
 */
export function storeUploadedFile(
  rawDataUrl: unknown,
  originalName: unknown,
  uploadDir: string
): StoreUploadResult {
  if (
    typeof rawDataUrl !== "string" ||
    rawDataUrl.length === 0 ||
    rawDataUrl.length > Math.ceil(STORE_FILE_MAX_BYTES * 1.5)
  ) {
    return {
      ok: false,
      code: "INVALID_FILE",
      detail: `Файл должен быть не больше ${Math.round(STORE_FILE_MAX_BYTES / 1024 / 1024)} МБ.`,
    };
  }
  const match = rawDataUrl.match(/^data:[^;,]*;base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return {
      ok: false,
      code: "INVALID_FILE",
      detail: "Не удалось прочитать файл. Выберите его ещё раз.",
    };
  }
  const buffer = Buffer.from(match[1].replace(/\s/g, ""), "base64");
  if (buffer.length < 4 || buffer.length > STORE_FILE_MAX_BYTES) {
    return {
      ok: false,
      code: "INVALID_FILE",
      detail: `Файл должен быть не больше ${Math.round(STORE_FILE_MAX_BYTES / 1024 / 1024)} МБ.`,
    };
  }

  const fileName = sanitizeFileName(originalName);
  const detected = detectFile(buffer, fileName);
  if (!detected) {
    return {
      ok: false,
      code: "UNSUPPORTED_FILE",
      detail: "Поддерживаются PDF, PNG, JPEG, DOCX, XLSX, PPTX, TXT и CSV.",
    };
  }

  const directory = path.join(uploadDir, "files");
  fs.mkdirSync(directory, { recursive: true });
  const storedName = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}.${detected.extension}`;
  const relativePath = path.posix.join("files", storedName);
  const target = path.join(uploadDir, relativePath);
  const temp = path.join(directory, `.${storedName}.tmp`);
  fs.writeFileSync(temp, buffer, { mode: 0o600 });
  fs.renameSync(temp, target);

  return {
    ok: true,
    kind: detected.kind,
    relativePath,
    fileName,
    mimeType: detected.mimeType,
    sizeBytes: buffer.length,
  };
}

export function storeFileExpiry(): string {
  return new Date(Date.now() + STORE_FILE_RETENTION_MS).toISOString();
}

export function cleanupExpiredStoreFiles(db: Database.Database, uploadDir: string): number {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare("SELECT id, file_path FROM class_files WHERE expires_at <= ?")
    .all(nowIso) as Array<{ id: string; file_path: string | null }>;
  for (const row of rows) {
    if (row.file_path) removeStoredImage(uploadDir, row.file_path);
  }
  if (rows.length > 0) {
    db.prepare("DELETE FROM class_files WHERE expires_at <= ?").run(nowIso);
  }
  return rows.length;
}

export function resolveStoreFile(uploadDir: string, relativePath: string | null): string | null {
  return resolveStoredImage(uploadDir, relativePath);
}
