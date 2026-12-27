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
  {
    version: 15,
    name: "personal_calendar",
    up: (db) => {
      // A personal event belongs to exactly one person. It is never copied into
      // a classroom and never visible to a group: the classroom stays the owner
      // of class events, and this table is the owner of "my own" events. That
      // separation is intentional — writing a pupil's private event into the
      // shared class feed would leak personal plans to the whole group.
      db.exec(`
        CREATE TABLE IF NOT EXISTS personal_events (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          location TEXT,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          all_day INTEGER NOT NULL DEFAULT 0,
          color TEXT NOT NULL DEFAULT 'zinc',
          reminder_minutes INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_personal_events_user_range
          ON personal_events(user_id, starts_at);

        -- Per-user overlay on top of any calendar item: hide, pin ("изучать" /
        -- important) and a private note. The id is polymorphic (class event,
        -- personal event, imported event), so there is no foreign key; the API
        -- validates visibility before it writes a row.
        CREATE TABLE IF NOT EXISTS calendar_item_state (
          user_id TEXT NOT NULL,
          item_type TEXT NOT NULL CHECK (item_type IN ('class','personal','external')),
          item_id TEXT NOT NULL,
          hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
          pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
          note TEXT,
          last_seen_at TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, item_type, item_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_calendar_item_state_user
          ON calendar_item_state(user_id, item_type);

        -- A subscribed read-only calendar (Google/Outlook/Yandex/Apple share a
        -- secret ICS address). The URL is a credential: it is never logged and
        -- never returned to anyone except its owner.
        CREATE TABLE IF NOT EXISTS calendar_sources (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          url TEXT NOT NULL,
          color TEXT NOT NULL DEFAULT 'violet',
          enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
          last_synced_at TEXT,
          last_sync_status TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_calendar_sources_user
          ON calendar_sources(user_id, created_at);

        -- Recurring ICS events are expanded at sync time into concrete
        -- occurrences inside a rolling window, so rendering a day never runs a
        -- recurrence engine. The unique key makes a re-sync idempotent.
        CREATE TABLE IF NOT EXISTS external_events (
          id TEXT PRIMARY KEY,
          source_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          uid TEXT NOT NULL,
          recurrence_id TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          description TEXT,
          location TEXT,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          all_day INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          UNIQUE (source_id, uid, recurrence_id, starts_at),
          FOREIGN KEY (source_id) REFERENCES calendar_sources(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_external_events_user_range
          ON external_events(user_id, starts_at);
        CREATE INDEX IF NOT EXISTS idx_external_events_source
          ON external_events(source_id);

        -- Personal reminders have their own ledger: event_reminder_deliveries
        -- references events(id), and a personal event is deliberately not a
        -- classroom event. The primary key keeps restarts idempotent.
        CREATE TABLE IF NOT EXISTS personal_reminder_deliveries (
          event_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          offset_minutes INTEGER NOT NULL,
          channel TEXT NOT NULL,
          sent_at TEXT NOT NULL,
          PRIMARY KEY (event_id, user_id, offset_minutes, channel),
          FOREIGN KEY (event_id) REFERENCES personal_events(id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_personal_reminder_deliveries_user
          ON personal_reminder_deliveries(user_id, sent_at);
      `);
    },
  },
  {
    version: 16,
    name: "event_series",
    up: (db) => {
      // Weekly schedules are materialised at creation time into ordinary
      // events. The marker lets a teacher cancel the whole series without a
      // recurrence engine in every read path (feed, reminders, RSVP).
      addColumnIfMissing(db, "events", "series_id", "TEXT");
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_events_series ON events(classroom_id, series_id);"
      );
    },
  },
  {
    version: 17,
    name: "telegram_digest",
    up: (db) => {
      // Telegram is an optional personal convenience, not an official channel:
      // the link lives on the user, the bot only reads what that user may see,
      // and unlinking removes the chat id immediately.
      db.exec(`
        CREATE TABLE IF NOT EXISTS telegram_links (
          user_id TEXT PRIMARY KEY,
          chat_id TEXT NOT NULL UNIQUE,
          username TEXT,
          digest_mode TEXT NOT NULL DEFAULT 'off',
          digest_time TEXT NOT NULL DEFAULT '19:00',
          timezone TEXT NOT NULL DEFAULT 'UTC',
          last_digest_on TEXT,
          linked_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_telegram_links_due
          ON telegram_links(digest_mode, digest_time);

        CREATE TABLE IF NOT EXISTS telegram_link_codes (
          code TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_telegram_link_codes_user
          ON telegram_link_codes(user_id, expires_at);
      `);
    },
  },

  {
    version: 18,
    name: "custom_roles_store_files_and_board_links",
    up: (db) => {
      // 1) Members may carry a free-form status ("староста", "помощник", ...)
      //    in addition to the technical owner/admin/member role. The CHECK
      //    constraint on `role` stays untouched: permissions never depend on
      //    the label.
      addColumnIfMissing(db, "members", "status_label", "TEXT");

      // 2) A member can refuse to be added to groups by other people. Joining
      //    by an invite code remains a deliberate action of that member.
      addColumnIfMissing(db, "users", "allow_group_add", "INTEGER NOT NULL DEFAULT 1");

      // 3) The group-wide profanity filter is on by default and can be turned
      //    off by the owner from the group settings.
      addColumnIfMissing(
        db,
        "classrooms",
        "profanity_filter_enabled",
        "INTEGER NOT NULL DEFAULT 1"
      );

      // 4) A file workspace lives next to the note board. Links and uploaded
      //    files expire after at most 30 days; the cleanup job deletes both the
      //    database row and the bytes on disk.
      db.exec(`
        CREATE TABLE IF NOT EXISTS class_files (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          uploader_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('link','image','document')),
          title TEXT NOT NULL,
          description TEXT,
          url TEXT,
          file_path TEXT,
          file_name TEXT,
          mime_type TEXT,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_class_files_classroom
          ON class_files(classroom_id, expires_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_class_files_expiry
          ON class_files(expires_at);

        CREATE TABLE IF NOT EXISTS class_board_links (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          from_item_id TEXT NOT NULL,
          to_item_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (classroom_id, from_item_id, to_item_id),
          CHECK (from_item_id <> to_item_id),
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (from_item_id) REFERENCES class_board_items(id) ON DELETE CASCADE,
          FOREIGN KEY (to_item_id) REFERENCES class_board_items(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_board_links_classroom
          ON class_board_links(classroom_id);
        CREATE INDEX IF NOT EXISTS idx_board_links_from
          ON class_board_links(from_item_id);
        CREATE INDEX IF NOT EXISTS idx_board_links_to
          ON class_board_links(to_item_id);
      `);
    },
  },
  {
    version: 19,
    name: "email_verification",
    up: (db) => {
      // An address is trusted only after its owner opened the link or typed the
      // code. `users.email` therefore always holds a confirmed address, while a
      // requested-but-unconfirmed address waits in `users.pending_email`: the
      // previous (confirmed) address keeps working for password recovery and
      // reminders until the new one is proven.
      addColumnIfMissing(db, "users", "email_verified_at", "TEXT");
      addColumnIfMissing(db, "users", "pending_email", "TEXT");
      tryExec(
        db,
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_pending_email_lower ON users(LOWER(pending_email)) WHERE pending_email IS NOT NULL",
        "idx_users_pending_email_lower"
      );

      db.exec(`
        CREATE TABLE IF NOT EXISTS email_verifications (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          email TEXT NOT NULL,
          code_hash TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_email_verifications_user
          ON email_verifications(user_id, created_at);
      `);

      // Addresses recorded before this migration were typed by the account
      // owner and already receive password-reset codes. Marking them as pending
      // would block recovery for every existing account until SMTP answers, so
      // they are treated as confirmed at the moment they were created.
      db.prepare(
        "UPDATE users SET email_verified_at = created_at WHERE email IS NOT NULL AND email_verified_at IS NULL"
      ).run();
    },
  },
  {
    version: 20,
    name: "member_notes",
    up: (db) => {
      // Private notes about a group member. A note belongs to its author only:
      // there is no endpoint that returns someone else's note, and the unique
      // index keeps exactly one note per author, classroom and target, so
      // saving twice updates the same row instead of piling up history.
      db.exec(`
        CREATE TABLE IF NOT EXISTS member_notes (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          author_id TEXT NOT NULL,
          target_user_id TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
          FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_member_notes_author_target
          ON member_notes(author_id, classroom_id, target_user_id);

        CREATE INDEX IF NOT EXISTS idx_member_notes_target
          ON member_notes(target_user_id);
      `);
    },
  },
  {
    version: 21,
    name: "event_all_day",
    up: (db) => {
      // A celebration or a day off occupies the whole day, not 00:00-24:00 on the
      // clock. The flag keeps the grid from drawing it as an hour-long item and
      // lets the ICS export use VALUE=DATE.
      addColumnIfMissing(db, "events", "all_day", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 22,
    name: "personal_series_and_event_timezone",
    up: (db) => {
      // A yearly personal celebration is materialised into one row per year;
      // the shared series id lets one request delete them all again.
      addColumnIfMissing(db, "personal_events", "series_id", "TEXT");
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_personal_events_series
           ON personal_events(user_id, series_id)`
      );
      // The zone of the event's own day. An all-day reminder is anchored to
      // 09:00 there instead of 00:00 UTC, which used to push at night or on the
      // previous day for anyone not living in Greenwich.
      addColumnIfMissing(db, "events", "timezone", "TEXT");
      addColumnIfMissing(db, "personal_events", "timezone", "TEXT");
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
