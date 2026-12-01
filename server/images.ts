import crypto from "crypto";
import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { detectAvatarImage, type DetectedImage } from "./avatar.ts";

export const MAX_CHAT_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_SCHEDULE_IMAGE_BYTES = 3 * 1024 * 1024;
export const CHAT_IMAGE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_IMAGE_SIDE = 2400;
const MIN_IMAGE_SIDE = 16;

export interface StoredImage {
  relativePath: string;
  mimeType: string;
  width: number;
  height: number;
}

export type ImageStoreResult =
  | { ok: true; image: StoredImage }
  | { ok: false; code: string; detail: string };

function isUsableDimensions(image: DetectedImage): boolean {
  return (
    Number.isInteger(image.width) &&
    Number.isInteger(image.height) &&
    image.width >= MIN_IMAGE_SIDE &&
    image.height >= MIN_IMAGE_SIDE &&
    image.width <= MAX_IMAGE_SIDE &&
    image.height <= MAX_IMAGE_SIDE
  );
}

/**
 * Accepts the same small JSON data-URL format as avatars. The server ignores
 * the declared MIME type and reads the real image header before writing bytes.
 */
export function storeImageDataUrl(
  raw: unknown,
  uploadDir: string,
  folder: "chat" | "schedule",
  maxBytes: number
): ImageStoreResult {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > Math.ceil(maxBytes * 1.5)) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      detail: "Выберите изображение PNG или JPEG в допустимом размере.",
    };
  }

  const match = raw.match(/^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      detail: "Поддерживаются только изображения PNG или JPEG.",
    };
  }

  const buffer = Buffer.from(match[1].replace(/\s/g, ""), "base64");
  if (buffer.length < 32 || buffer.length > maxBytes) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      detail: `Размер изображения должен быть не больше ${Math.round(maxBytes / 1024 / 1024)} МБ.`,
    };
  }

  const detected = detectAvatarImage(buffer);
  if (!detected || !isUsableDimensions(detected)) {
    return {
      ok: false,
      code: "INVALID_IMAGE",
      detail: "Файл повреждён или разрешение изображения больше 2400×2400.",
    };
  }

  const directory = path.join(uploadDir, folder);
  fs.mkdirSync(directory, { recursive: true });
  const filename = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}.${detected.extension}`;
  const relativePath = path.posix.join(folder, filename);
  const target = path.join(uploadDir, relativePath);
  const temp = path.join(directory, `.${filename}.tmp`);
  fs.writeFileSync(temp, buffer, { mode: 0o600 });
  fs.renameSync(temp, target);

  return {
    ok: true,
    image: {
      relativePath,
      mimeType: detected.mimeType,
      width: detected.width,
      height: detected.height,
    },
  };
}

export function resolveStoredImage(uploadDir: string, relativePath: string | null): string | null {
  if (!relativePath) return null;
  const root = path.resolve(uploadDir);
  const candidate = path.resolve(root, relativePath);
  if (!candidate.startsWith(root + path.sep)) return null;
  return candidate;
}

export function removeStoredImage(uploadDir: string, relativePath: string | null): void {
  const target = resolveStoredImage(uploadDir, relativePath);
  if (!target) return;
  try {
    fs.rmSync(target, { force: true });
  } catch {
    // A missing file must never break a request; expiry cleanup retries.
  }
}

/** A schedule photo lives until the start of the following UTC day. */
export function scheduleExpiryFor(dateAt: string): string {
  const start = new Date(`${dateAt}T00:00:00.000Z`);
  return new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString();
}

export function isDateAt(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function cleanupExpiredImages(
  db: Database.Database,
  uploadDir: string
): { chatImages: number; scheduleImages: number } {
  const nowIso = new Date().toISOString();

  const expiredChat = db
    .prepare(
      `SELECT id, image_path FROM messages
       WHERE image_path IS NOT NULL AND image_expires_at IS NOT NULL AND image_expires_at <= ?`
    )
    .all(nowIso) as Array<{ id: string; image_path: string }>;
  for (const row of expiredChat) {
    removeStoredImage(uploadDir, row.image_path);
  }
  if (expiredChat.length > 0) {
    db.prepare(
      `UPDATE messages SET image_path = NULL, image_mime = NULL,
              image_width = NULL, image_height = NULL
       WHERE image_path IS NOT NULL AND image_expires_at IS NOT NULL AND image_expires_at <= ?`
    ).run(nowIso);
  }

  const expiredSchedule = db
    .prepare(
      "SELECT id, file_path FROM class_schedule_images WHERE expires_at <= ?"
    )
    .all(nowIso) as Array<{ id: string; file_path: string }>;
  for (const row of expiredSchedule) {
    removeStoredImage(uploadDir, row.file_path);
  }
  if (expiredSchedule.length > 0) {
    db.prepare("DELETE FROM class_schedule_images WHERE expires_at <= ?").run(nowIso);
  }

  return { chatImages: expiredChat.length, scheduleImages: expiredSchedule.length };
}
