import type Database from "better-sqlite3";

/**
 * Ordered, idempotent schema migrations.
 *
 * The application used to rely on "CREATE TABLE IF NOT EXISTS" plus a few
 * guarded ALTER TABLE statements. That is fine for adding a column, but it
 * gives no record of what has already been applied and makes multi-step changes
 * hard to reason about. Every schema change now goes through this list and is
 * recorded in `schema_migrations`, so an in-place server update is predictable.
 *
 * Rules for future migrations:
 *   1. Never drop or rewrite user data in a migration.
 *   2. Add a new version; do not edit an already released migration.
 *   3. Keep each migration safe to run on a database created by any older version.
 */

interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((row) => row.name === column);
}

function addColumnIfMissing(
  db: Database.Database,
  table: string,
  column: string,
  definition: string
): void {
  if (!hasColumn(db, table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function tryExec(db: Database.Database, sql: string, label: string): void {
  try {
    db.exec(sql);
  } catch (err) {
    // Historical databases may contain duplicate usernames/emails or duplicate
    // membership rows. The API still enforces uniqueness, so a failed index must
    // not prevent the server from starting after an update.
    console.warn(`[SQLite] Миграция: не удалось выполнить ${label}:`, err);
  }
}

const migrations: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          email TEXT,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS classrooms (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT,
          owner_id TEXT NOT NULL,
          invite_code TEXT UNIQUE NOT NULL,
          is_closed INTEGER NOT NULL DEFAULT 0,
          max_members INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS members (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          classroom_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
          created_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          session_id TEXT UNIQUE NOT NULL,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS reset_codes (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
      `);

      // Columns added by earlier releases of the application. They are kept here
      // so a very old database reaches the same shape as a fresh one.
      addColumnIfMissing(db, "users", "email", "TEXT");
      addColumnIfMissing(db, "classrooms", "description", "TEXT");
      addColumnIfMissing(db, "classrooms", "is_closed", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "classrooms", "max_members", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "sessions", "revoked_at", "TEXT");
      addColumnIfMissing(db, "reset_codes", "used_at", "TEXT");
      addColumnIfMissing(db, "reset_codes", "attempts", "INTEGER NOT NULL DEFAULT 0");

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_classrooms_invite_code ON classrooms(invite_code);
        CREATE INDEX IF NOT EXISTS idx_classrooms_owner ON classrooms(owner_id);
        CREATE INDEX IF NOT EXISTS idx_members_classroom ON members(classroom_id);
        CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);
        CREATE INDEX IF NOT EXISTS idx_events_classroom_starts ON events(classroom_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_events_creator ON events(creator_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(session_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS idx_reset_codes_user ON reset_codes(user_id, created_at);
      `);

      tryExec(
        db,
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))",
        "idx_users_username_lower"
      );
      tryExec(
        db,
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(LOWER(email)) WHERE email IS NOT NULL",
        "idx_users_email_lower"
      );
      tryExec(
        db,
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_members_user_classroom ON members(user_id, classroom_id)",
        "idx_members_user_classroom"
      );
    },
  },
  {
    version: 2,
    name: "user_avatars",
    up: (db) => {
      addColumnIfMissing(db, "users", "avatar_version", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 3,
    name: "classroom_chat",
    up: (db) => {
      addColumnIfMissing(db, "classrooms", "chat_enabled", "INTEGER NOT NULL DEFAULT 1");

      db.exec(`
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL,
          deleted_at TEXT,
          deleted_by TEXT,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS chat_read_state (
          user_id TEXT NOT NULL,
          classroom_id TEXT NOT NULL,
          last_read_at TEXT NOT NULL,
          PRIMARY KEY (user_id, classroom_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_messages_classroom_created
          ON messages(classroom_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_messages_sender
          ON messages(sender_id);
        CREATE INDEX IF NOT EXISTS idx_chat_read_state_classroom
          ON chat_read_state(classroom_id);
      `);
    },
  },
  {
    version: 4,
    name: "direct_messages",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS direct_messages (
          id TEXT PRIMARY KEY,
          sender_id TEXT NOT NULL,
          recipient_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL,
          deleted_at TEXT,
          deleted_by TEXT,
          CHECK (sender_id <> recipient_id),
          FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS direct_message_read_state (
          user_id TEXT NOT NULL,
          peer_id TEXT NOT NULL,
          last_read_at TEXT NOT NULL,
          PRIMARY KEY (user_id, peer_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_forward
          ON direct_messages(sender_id, recipient_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_direct_messages_pair_reverse
          ON direct_messages(recipient_id, sender_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_direct_messages_recipient_created
          ON direct_messages(recipient_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_direct_message_read_state_peer
          ON direct_message_read_state(peer_id);
      `);
    },
  },
  {
    version: 5,
    name: "direct_message_preferences",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS direct_message_preferences (
          user_id TEXT NOT NULL,
          peer_id TEXT NOT NULL,
          muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
          blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, peer_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (peer_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_direct_message_preferences_peer
          ON direct_message_preferences(peer_id);

        CREATE TABLE IF NOT EXISTS class_chat_mutes (
          user_id TEXT NOT NULL,
          classroom_id TEXT NOT NULL,
          sender_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (user_id, classroom_id, sender_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_class_chat_mutes_scope
          ON class_chat_mutes(classroom_id, sender_id);
      `);
    },
  },
  {
    version: 6,
    name: "event_colors",
    up: (db) => {
      const columns = db.prepare("PRAGMA table_info(events)").all() as Array<{ name: string }>;
      if (!columns.some((column) => column.name === "color")) {
        db.exec("ALTER TABLE events ADD COLUMN color TEXT NOT NULL DEFAULT 'zinc'");
      }
    },
  },
  {
    version: 7,
    name: "user_display_names",
    up: (db) => {
      addColumnIfMissing(db, "users", "display_name", "TEXT NOT NULL DEFAULT ''");
      // Existing accounts keep their current visible name: the login handle is
      // the only name the application has shown so far.
      db.prepare(
        "UPDATE users SET display_name = username WHERE TRIM(COALESCE(display_name, '')) = ''"
      ).run();
    },
  },
  {
    version: 8,
    name: "presence_reactions_push",
    up: (db) => {
      addColumnIfMissing(db, "users", "last_seen_at", "TEXT");
      addColumnIfMissing(
        db,
        "classrooms",
        "members_can_create_events",
        "INTEGER NOT NULL DEFAULT 0"
      );

      db.exec(`
        CREATE TABLE IF NOT EXISTS class_message_reactions (
          message_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          reaction TEXT NOT NULL CHECK (reaction IN ('like','heart','laugh','wow','sad','party')),
          created_at TEXT NOT NULL,
          PRIMARY KEY (message_id, user_id),
          FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS direct_message_reactions (
          message_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          reaction TEXT NOT NULL CHECK (reaction IN ('like','heart','laugh','wow','sad','party')),
          created_at TEXT NOT NULL,
          PRIMARY KEY (message_id, user_id),
          FOREIGN KEY (message_id) REFERENCES direct_messages(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          endpoint TEXT NOT NULL UNIQUE,
          p256dh TEXT NOT NULL,
          auth TEXT NOT NULL,
          user_agent TEXT,
          created_at TEXT NOT NULL,
          last_used_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_class_reactions_message
          ON class_message_reactions(message_id);
        CREATE INDEX IF NOT EXISTS idx_direct_reactions_message
          ON direct_message_reactions(message_id);
        CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
          ON push_subscriptions(user_id);
        CREATE INDEX IF NOT EXISTS idx_users_last_seen
          ON users(last_seen_at);
      `);
    },
  },
  {
    version: 9,
    name: "event_types_audience_reminders",
    up: (db) => {
      addColumnIfMissing(db, "events", "event_type", "TEXT NOT NULL DEFAULT 'general'");
      addColumnIfMissing(db, "events", "audience", "TEXT NOT NULL DEFAULT 'class'");
      addColumnIfMissing(db, "events", "sequence", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "events", "reminder_minutes", "INTEGER");
      addColumnIfMissing(db, "events", "reminder_channels", "TEXT NOT NULL DEFAULT 'push'");

      db.exec(`
        CREATE TABLE IF NOT EXISTS event_recipients (
          event_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (event_id, user_id),
          FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS event_rsvps (
          event_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('going','not_going')),
          updated_at TEXT NOT NULL,
          PRIMARY KEY (event_id, user_id),
          FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS event_reminder_deliveries (
          event_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          offset_minutes INTEGER NOT NULL,
          channel TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          PRIMARY KEY (event_id, user_id, offset_minutes, channel),
          FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS event_cancellations (
          uid TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          title TEXT NOT NULL,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          sequence INTEGER NOT NULL,
          audience TEXT NOT NULL DEFAULT 'class',
          recipient_ids TEXT NOT NULL DEFAULT '',
          canceled_at TEXT NOT NULL,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS calendar_feed_tokens (
          token TEXT PRIMARY KEY,
          user_id TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL,
          last_used_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_event_recipients_user
          ON event_recipients(user_id);
        CREATE INDEX IF NOT EXISTS idx_event_rsvps_event
          ON event_rsvps(event_id);
        CREATE INDEX IF NOT EXISTS idx_event_reminder_deliveries_event
          ON event_reminder_deliveries(event_id);
        CREATE INDEX IF NOT EXISTS idx_event_cancellations_classroom
          ON event_cancellations(classroom_id);
        CREATE INDEX IF NOT EXISTS idx_events_reminder
          ON events(starts_at, reminder_minutes);
      `);
    },
  },

  {
    version: 10,
    name: "class_board_storage",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS class_board_items (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','date','event')),
          title TEXT NOT NULL,
          body TEXT,
          date_at TEXT,
          color TEXT NOT NULL DEFAULT 'zinc',
          pinned INTEGER NOT NULL DEFAULT 0,
          x INTEGER NOT NULL DEFAULT 32,
          y INTEGER NOT NULL DEFAULT 32,
          z INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_board_classroom_order
          ON class_board_items(classroom_id, pinned, date_at, updated_at);
        CREATE INDEX IF NOT EXISTS idx_board_classroom_position
          ON class_board_items(classroom_id, z);
        CREATE INDEX IF NOT EXISTS idx_board_creator
          ON class_board_items(creator_id);
      `);
    },
  },

  {
    version: 11,
    name: "profiles_key_dates_and_images",
    up: (db) => {
      addColumnIfMissing(db, "users", "bio", "TEXT");
      addColumnIfMissing(db, "users", "birth_date", "TEXT");
      addColumnIfMissing(db, "users", "onboarding_completed_at", "TEXT");

      // Existing accounts already know the product; only accounts created after
      // this migration start with an empty onboarding timestamp.
      db.prepare(
        "UPDATE users SET onboarding_completed_at = ? WHERE onboarding_completed_at IS NULL"
      ).run(new Date().toISOString());

      db.exec(`
        CREATE TABLE IF NOT EXISTS user_key_dates (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          date_at TEXT NOT NULL,
          recurring INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_user_key_dates_user
          ON user_key_dates(user_id, date_at);

        CREATE TABLE IF NOT EXISTS class_schedule_images (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          uploader_id TEXT NOT NULL,
          date_at TEXT NOT NULL,
          file_path TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          UNIQUE (classroom_id, date_at),
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_schedule_images_classroom_date
          ON class_schedule_images(classroom_id, date_at);
        CREATE INDEX IF NOT EXISTS idx_schedule_images_expiry
          ON class_schedule_images(expires_at);
      `);

      addColumnIfMissing(db, "messages", "image_path", "TEXT");
      addColumnIfMissing(db, "messages", "image_mime", "TEXT");
      addColumnIfMissing(db, "messages", "image_width", "INTEGER");
      addColumnIfMissing(db, "messages", "image_height", "INTEGER");
      addColumnIfMissing(db, "messages", "image_expires_at", "TEXT");

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_messages_image_expiry
          ON messages(image_expires_at)
          WHERE image_expires_at IS NOT NULL;
      `);
    },
  },

  {
    version: 12,
    name: "birthday_visibility_and_deliveries",
    up: (db) => {
      // Existing birthdays become visible by default, matching the product
      // decision for newly added dates. The year is never exposed to peers.
      addColumnIfMissing(db, "users", "birthday_visible", "INTEGER NOT NULL DEFAULT 1");

      db.exec(`
        CREATE TABLE IF NOT EXISTS birthday_notifications (
          birthday_user_id TEXT NOT NULL,
          recipient_id TEXT NOT NULL,
          year INTEGER NOT NULL,
          channel TEXT NOT NULL,
          delivered_at TEXT NOT NULL,
          PRIMARY KEY (birthday_user_id, recipient_id, year, channel),
          FOREIGN KEY (birthday_user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_birthday_notifications_recipient
          ON birthday_notifications(recipient_id, year);
      `);
    },
  },
  {
    version: 13,
    name: "telegram_username",
    up: (db) => {
      // Optional contact handle for the future Telegram bot. A bot cannot open
      // a direct chat by @username; this is stored so the person can later be
      // recognised after they press Start and the chat_id is linked.
      addColumnIfMissing(db, "users", "telegram_username", "TEXT");
    },
  },
  {
    version: 14,
    name: "classroom_bans",
    up: (db) => {
      // Owner-managed denylist. A row survives the member row on purpose: it is
      // checked before every join path (invite code and manual enrolment), so a
      // removed person cannot silently return with an old invite link.
      db.exec(`
        CREATE TABLE IF NOT EXISTS classroom_bans (
          classroom_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          banned_by TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (classroom_id, user_id),
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (banned_by) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_classroom_bans_user
          ON classroom_bans(user_id, classroom_id);
      `);
    },
  },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map(
      (row) => row.version
    )
  );

  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;

    db.transaction(() => {
      migration.up(db);
      // INSERT OR IGNORE makes two processes starting at the same time safe:
      // SQLite serializes the transaction, and the loser records nothing twice.
      db.prepare(
        "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
      ).run(migration.version, migration.name, new Date().toISOString());
    })();

    console.log(`[SQLite] Применена миграция ${migration.version}: ${migration.name}`);
  }
}

export function getSchemaVersion(db: Database.Database): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
    .get() as { version: number } | undefined;
  return Number(row?.version || 0);
}

export const LATEST_SCHEMA_VERSION = migrations[migrations.length - 1]?.version || 0;
