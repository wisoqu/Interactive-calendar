import crypto from "crypto";
import type Database from "better-sqlite3";

export const BOARD_KINDS = ["note", "date", "event"] as const;
export type BoardKind = (typeof BOARD_KINDS)[number];
const BOARD_KIND_SET = new Set<string>(BOARD_KINDS);

export const BOARD_COLORS = ["zinc", "blue", "emerald", "amber", "rose", "violet"] as const;
export type BoardColor = (typeof BOARD_COLORS)[number];
const BOARD_COLOR_SET = new Set<string>(BOARD_COLORS);

export const BOARD_KIND_COLORS: Record<BoardKind, BoardColor> = {
  note: "zinc",
  date: "amber",
  event: "blue",
};

export const BOARD_MAX_ITEMS = 200;
export const BOARD_TITLE_MAX = 140;
export const BOARD_BODY_MAX = 3000;
export const BOARD_MAX_COORD = 5000;
export const BOARD_MAX_Z = 100000;

export interface BoardItemRecord {
  id: string;
  classroom_id: string;
  creator_id: string;
  kind: string;
  title: string;
  body: string | null;
  date_at: string | null;
  color: string;
  pinned: number;
  x: number;
  y: number;
  z: number;
  created_at: string;
  updated_at: string;
}

export interface BoardItemRow extends BoardItemRecord {
  creator_username: string | null;
  creator_display_name: string | null;
}

export function normalizeBoardKind(value: unknown, fallback: BoardKind = "note"): BoardKind | null {
  if (value === undefined || value === null || value === "") return fallback;
  return typeof value === "string" && BOARD_KIND_SET.has(value) ? (value as BoardKind) : null;
}

export function normalizeBoardColor(value: unknown, fallback: BoardColor = "zinc"): BoardColor | null {
  if (value === undefined || value === null || value === "") return fallback;
  return typeof value === "string" && BOARD_COLOR_SET.has(value) ? (value as BoardColor) : null;
}

/**
 * Board dates are calendar dates, not instants: `YYYY-MM-DD` avoids shifting an
 * important date by a day when the viewer is west of UTC.
 */
export function normalizeBoardDate(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return undefined;
  const normalized = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${normalized}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== normalized) {
    return undefined;
  }
  return normalized;
}

export function normalizeBoardCoordinate(
  value: unknown,
  fallback: number,
  max = BOARD_MAX_COORD,
  min = 0
): number | null {
  if (value === undefined) return fallback;
  // `Number([]) === 0` and `Number(true) === 1`, so a plain Number() coercion
  // would silently accept arrays and booleans as coordinates. Only numbers and
  // numeric strings are valid API input.
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

export function normalizeBoardPinned(value: unknown, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (value === true || value === 1 || value === "1" || value === "true") return 1;
  if (value === false || value === 0 || value === "0" || value === "false") return 0;
  return null;
}

export function canEditBoardItem(
  item: { creator_id: string },
  userId: string,
  role: string | undefined
): boolean {
  return item.creator_id === userId || role === "owner" || role === "admin";
}

export function boardItemId(): string {
  return "bi_" + crypto.randomBytes(8).toString("hex");
}

export function defaultBoardPlacement(
  db: Database.Database,
  classroomId: string
): { x: number; y: number; z: number } {
  const rows = db
    .prepare("SELECT x, y FROM class_board_items WHERE classroom_id = ?")
    .all(classroomId) as Array<{ x: number; y: number }>;
  const occupied = new Set(rows.map((row) => `${row.x}:${row.y}`));
  let x = 32;
  let y = 32;
  for (let slot = 0; slot < BOARD_MAX_ITEMS; slot += 1) {
    x = 32 + (slot % 3) * 248;
    y = 32 + Math.floor(slot / 3) * 196;
    if (!occupied.has(`${x}:${y}`)) break;
  }
  const maxZ = Number(
    (
      db
        .prepare("SELECT COALESCE(MAX(z), 0) AS max_z FROM class_board_items WHERE classroom_id = ?")
        .get(classroomId) as { max_z: number }
    ).max_z
  );
  let z = maxZ + 1;
  if (z > BOARD_MAX_Z) {
    // A client may have painted a card at the topmost legal layer. Do not give
    // every later card the same z; reuse the first free layer instead.
    const used = new Set(
      (
        db
          .prepare("SELECT z FROM class_board_items WHERE classroom_id = ?")
          .all(classroomId) as Array<{ z: number }>
      ).map((row) => Number(row.z))
    );
    z = 1;
    while (used.has(z) && z < BOARD_MAX_Z) z += 1;
  }
  return { x, y, z };
}

export function formatBoardItem(row: BoardItemRow) {
  return {
    id: row.id,
    classroom_id: row.classroom_id,
    creator_id: row.creator_id,
    creator_username: row.creator_username || "unknown",
    creator_display_name: row.creator_display_name || row.creator_username || "unknown",
    kind: normalizeBoardKind(row.kind) || "note",
    title: row.title,
    body: row.body || null,
    date_at: row.date_at || null,
    color: normalizeBoardColor(row.color) || "zinc",
    pinned: Boolean(row.pinned),
    x: Number(row.x) || 0,
    y: Number(row.y) || 0,
    z: Number(row.z) || 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
