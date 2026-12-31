import crypto from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { runMigrations } from "./migrations.ts";
import type { ClassroomRecord, ClassroomWithMeta, MemberRecord, MemberRole } from "./types.ts";

const LEGACY_JSON_DB_FILE = path.join(process.cwd(), "calendar_db.json");

export function initDatabase(dbFilePath: string, allowLegacyJsonMigration = false): Database.Database {
  const resolvedDir = path.dirname(dbFilePath);
  if (!fs.existsSync(resolvedDir)) {
    fs.mkdirSync(resolvedDir, { recursive: true });
  }

  const db = new Database(dbFilePath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  runMigrations(db);

  // One-time migration from legacy calendar_db.json if SQLite database is empty
  if (allowLegacyJsonMigration && fs.existsSync(LEGACY_JSON_DB_FILE)) {
    try {
      const userCount = db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number };
      if (userCount.count === 0) {
        const raw = fs.readFileSync(LEGACY_JSON_DB_FILE, "utf-8");
        const jsonDb = JSON.parse(raw);
        db.transaction(() => {
          if (Array.isArray(jsonDb.users)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO users (id, username, display_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"
            );
            for (const u of jsonDb.users) {
              stmt.run(
                u.id,
                u.username,
                u.display_name || u.username,
                u.email || null,
                u.password_hash,
                u.created_at
              );
            }
          }
          if (Array.isArray(jsonDb.classrooms)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO classrooms (id, name, description, owner_id, invite_code, is_closed, max_members, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
            );
            for (const c of jsonDb.classrooms) {
              stmt.run(
                c.id,
                c.name,
                c.description || null,
                c.owner_id,
                c.invite_code,
                c.is_closed ? 1 : 0,
                c.max_members || 0,
                c.created_at,
                c.updated_at
              );
            }
          }
          if (Array.isArray(jsonDb.members)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
            );
            for (const m of jsonDb.members) {
              stmt.run(m.id, m.user_id, m.classroom_id, m.role, m.created_at);
            }
          }
          if (Array.isArray(jsonDb.events)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO events (id, classroom_id, creator_id, title, description, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
            );
            for (const e of jsonDb.events) {
              stmt.run(
                e.id,
                e.classroom_id,
                e.creator_id,
                e.title,
                e.description || null,
                e.starts_at,
                e.ends_at,
                e.created_at,
                e.updated_at
              );
            }
          }
          if (Array.isArray(jsonDb.sessions)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO sessions (id, session_id, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)"
            );
            for (const s of jsonDb.sessions) {
              stmt.run(s.id, s.session_id, s.user_id, s.created_at, s.expires_at, s.revoked_at || null);
            }
          }
          if (Array.isArray(jsonDb.reset_codes)) {
            const stmt = db.prepare(
              "INSERT OR IGNORE INTO reset_codes (id, user_id, code_hash, expires_at, used_at, attempts, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)"
            );
            for (const r of jsonDb.reset_codes) {
              stmt.run(r.id, r.user_id, r.code_hash, r.expires_at, r.used_at || null, r.created_at);
            }
          }
        })();
        console.log("[SQLite] Выполнена миграция данных из calendar_db.json");
      }
    } catch (err) {
      console.error("[SQLite] Ошибка при миграции calendar_db.json:", err);
    }
  }

  cleanupExpiredAuthRecords(db);
  return db;
}

/**
 * Removes one-time credentials that can no longer be used. Email confirmation
 * requests are cleared together with sessions and reset codes: an expired letter
 * and a used link are dead rows, and keeping them would leave stale addresses in
 * the database forever.
 */
export function cleanupExpiredAuthRecords(db: Database.Database): {
  deletedSessions: number;
  deletedResetCodes: number;
  deletedEmailVerifications: number;
} {
  const nowIso = new Date().toISOString();
  const sRes = db
    .prepare("DELETE FROM sessions WHERE expires_at < ? OR revoked_at IS NOT NULL")
    .run(nowIso);
  const rRes = db
    .prepare("DELETE FROM reset_codes WHERE expires_at < ? OR used_at IS NOT NULL")
    .run(nowIso);
  const vRes = db
    .prepare("DELETE FROM email_verifications WHERE expires_at < ? OR used_at IS NOT NULL")
    .run(nowIso);
  return {
    deletedSessions: sRes.changes,
    deletedResetCodes: rRes.changes,
    deletedEmailVerifications: vRes.changes,
  };
}

export function generateUniqueInviteCode(db: Database.Database): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const checkStmt = db.prepare("SELECT 1 FROM classrooms WHERE invite_code = ?");
  while (true) {
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars.charAt(crypto.randomInt(0, chars.length));
    }
    if (!checkStmt.get(code)) {
      return code;
    }
  }
}

export function getClassroomWithMeta(
  db: Database.Database,
  classroomId: string
): ClassroomWithMeta | undefined {
  return db
    .prepare(
      `SELECT c.*, u.username as owner_username,
              COALESCE(NULLIF(u.display_name, ''), u.username) as owner_display_name,
              (SELECT COUNT(*) FROM members m2 WHERE m2.classroom_id = c.id) as member_count
       FROM classrooms c
       LEFT JOIN users u ON u.id = c.owner_id
       WHERE c.id = ?`
    )
    .get(classroomId) as ClassroomWithMeta | undefined;
}

export function ensureOwnerMembership(
  db: Database.Database,
  classroom: ClassroomRecord
): MemberRecord {
  const existing = db
    .prepare("SELECT * FROM members WHERE user_id = ? AND classroom_id = ?")
    .get(classroom.owner_id, classroom.id) as MemberRecord | undefined;

  if (!existing) {
    const memberId = "mem_" + crypto.randomBytes(8).toString("hex");
    const nowIso = new Date().toISOString();
    db.prepare(
      "INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, 'owner', ?)"
    ).run(memberId, classroom.owner_id, classroom.id, nowIso);
    return {
      id: memberId,
      user_id: classroom.owner_id,
      classroom_id: classroom.id,
      role: "owner",
      status_label: null,
      created_at: nowIso,
    };
  }

  if (existing.role !== "owner") {
    db.prepare("UPDATE members SET role = 'owner' WHERE id = ?").run(existing.id);
    return { ...existing, role: "owner" };
  }

  return existing;
}

export function avatarUrlFor(userId: string, avatarVersion: number | null | undefined): string | null {
  const version = Number(avatarVersion || 0);
  // The revision lives in the path, not only in a query string. Caches and
  // reverse proxies that key on the path then cannot serve an old face under
  // the URL of a freshly uploaded one.
  return version > 0
    ? `/api/auth/avatar/${encodeURIComponent(userId)}/${version}`
    : null;
}

export function formatClassroomResponse(
  row: ClassroomRecord & {
    owner_username?: string | null;
    owner_display_name?: string | null;
    member_count?: number;
  },
  userRole: MemberRole
) {
  return {
    id: row.id,
    name: row.name,
    description: row.description || undefined,
    owner_id: row.owner_id,
    owner_username: row.owner_username || "unknown",
    owner_display_name: row.owner_display_name || row.owner_username || "unknown",
    // The invite code is the key to the group: whoever reads it can walk in.
    // Only managers may pass it on, so for a plain member the field is omitted
    // instead of being hidden by the UI alone.
    invite_code:
      userRole === "owner" || userRole === "admin" ? row.invite_code : undefined,
    user_role: userRole,
    is_closed: Number(row.is_closed) === 1,
    max_members: Math.max(0, Number(row.max_members || 0)),
    chat_enabled: Number(row.chat_enabled) !== 0,
    members_can_create_events: Number(row.members_can_create_events) === 1,
    profanity_filter_enabled: Number(row.profanity_filter_enabled ?? 1) !== 0,
    member_count: Math.max(1, Number(row.member_count || 1)),
    created_at: row.created_at,
  };
}
