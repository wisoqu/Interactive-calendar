# Domain Model - Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

This document defines the core domain model, entities, roles, and business invariants implemented in the Interactive Calendar application (`server/db.ts` + SQLite).

All tables enforce real foreign key constraints (`PRAGMA foreign_keys = ON`) with `ON DELETE CASCADE` on child tables.

## 1. Entities

### User (`users`)
Represents an individual who can authenticate and participate in shared groups.
* `id`: unique string identifier (`usr_...`).
* `username`: unique login handle (3–50 characters, enforced via `UNIQUE` index on `LOWER(username)`). Required. Used for sign-in and for adding a person to a group by handle.
* `display_name`: visible name shown in groups, chats and events (3–50 characters). Required, defaults to `username`, and is deliberately **not** unique, so two people can share a name. Editable without a password; the login handle is not changed by it.
**Email invariants.** `email` always holds an address its owner has proven, and `pending_email` holds one that is waiting for its code: at most one of every mailbox may exist across both columns (`UNIQUE` index on `LOWER(email)` and a partial one on `LOWER(pending_email)`). A pending address keeps its slot only while an unexpired letter exists, so a typo or an abandoned registration releases the mailbox after 24 hours. Only a confirmed address receives password-recovery codes — an unproven address could belong to a stranger, and a code sent there would hand them the account.
* `email`: optional confirmed email address (enforced via `UNIQUE` index on `LOWER(email)` when set). Required for email password recovery, reminders and birthday letters.
* `email_verified_at`: UTC timestamp of the successful confirmation of `email`; `NULL` when there is no address. Migration v19 marked every address that existed before it as confirmed at `created_at`, so nobody lost recovery on update.
* `pending_email`: address requested by the person and not yet proven. Shown only to its owner, never to other members, and never used for delivery.
* `password_hash`: PBKDF2-SHA256 salted password hash (`pbkdf2_sha256$600000$<salt>$<hash>`). New passwords are restricted to 10–128 characters and checked against common/trivial patterns; existing passwords keep working and old 100k hashes are upgraded on the next successful login.
* `avatar_version`: integer incremented on each avatar upload; `0` means no uploaded avatar. The image itself is stored in `data/avatars/` under the persistent Docker volume; `avatar_url` is derived only for authenticated requests.
* `last_seen_at`: UTC ISO-8601 timestamp of the last authenticated request, written at most once every 30 s. Clients treat the last 90 s as online.
* `bio`: optional short self-description, up to 600 characters. Visible to members of shared groups; rendered as plain text.
* `birth_date`: optional `YYYY-MM-DD`; the full date (including the year) is returned only to the account owner in `/api/auth/me`. The year is never exposed to peers.
* `birthday_visible`: boolean (`0`/`1`, default `1`). When enabled, members of shared groups receive `MM-DD` in the roster and virtual calendar occurrences; when disabled, the birthday disappears from the roster, calendar and ICS feed.
* `telegram_username`: optional normalised Telegram handle (5–32 Latin letters, digits or `_`, no leading `@`). Stored as a contact only; delivery uses the separate `telegram_links.chat_id` obtained after `/start`, because a bot cannot open a chat by handle.
* `onboarding_completed_at`: UTC timestamp set when a new account finishes or skips the full-screen onboarding. Existing accounts were marked complete by migration v11.
* `created_at`: UTC ISO-8601 timestamp of account creation.

#### Account deletion
A user is the aggregate root of their own data. `DELETE /api/auth/me` verifies the current password and deletes the `users` row in one transaction; cascades remove the profile, sessions, memberships, messages, direct messages, reactions, read cursors, preferences, key dates and push subscriptions. Groups where the account is `owner_id` are deleted as well, taking their events, members, store cards, bans and photos with them. Disk files are not part of SQLite, so avatar revisions and the account's chat/schedule images are unlinked explicitly after the commit, best effort. There is no soft-delete or tombstone: the username and email become free for a future registration, and old credentials stop working immediately.

### Classroom (`classrooms`)
An academic class, club, or school group containing events and members.
* `id`: unique string identifier (`cr_...`).
* `name`: display name of the classroom (2–100 characters). Required.
* `description`: optional text description (up to 2000 characters).
* `owner_id`: references `users(id) ON DELETE CASCADE` for the creating user holding the `owner` role.
* `invite_code`: unique 6-character alphanumeric code used to join the group.
* `is_closed`: boolean flag (`0` / `1` in SQLite). When enabled, joining via invite code is blocked.
* `max_members`: integer capacity limit (`0` = unlimited, up to `1000`). When `> 0`, new enrollments are blocked once current member count reaches `max_members`.
* `chat_enabled`: boolean (`0` / `1`) toggled by the classroom owner or an admin. When disabled, reading and posting return `403 CHAT_DISABLED`; messages are retained and become available again after re-enabling.
* `members_can_create_events`: boolean (`0` / `1`). When enabled, ordinary members may create events; editing and deleting remain owner/admin-only.
* `created_at`: UTC ISO-8601 timestamp of classroom creation.
* `updated_at`: UTC ISO-8601 timestamp of last settings update.

### ClassMember (`members`)
Maps a `User` to a `Classroom` with a specific access role.
* `id`: unique association identifier (`mem_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `classroom_id`: references `classrooms(id) ON DELETE CASCADE`.
* `role`: `MemberRole` (`owner` | `admin` | `member`); enforced by a SQLite `CHECK` constraint on newly created databases and by strict API validation for databases created by earlier versions.
* `created_at`: UTC ISO-8601 timestamp of enrollment.
* *Constraint*: Unique pair `(user_id, classroom_id)`.

### ClassroomBan (`classroom_bans`)
Owner-managed denylist that survives membership removal.
* `classroom_id` + `user_id`: composite primary key; both cascade with the group/account.
* `banned_by`: owner who created the ban; cascades with the account.
* `created_at`: UTC ISO-8601 timestamp.
* *Invariant*: a banned user cannot be present in `members`. Adding a ban removes the membership and its group-scoped RSVP/read/mute rows. Both join paths (`POST /classrooms/join` and manual add) check this table before adding anyone, so an old invite code does not restore access. Only the owner can list, add or remove bans.

### ChatMessage (`messages`)
A plain-text message in a classroom's group chat.
* `id`: unique identifier (`msg_...`).
* `classroom_id`: references `classrooms(id) ON DELETE CASCADE`.
* `sender_id`: references `users(id) ON DELETE CASCADE`.
* `body`: plain text, 0–2000 characters; never rendered as HTML. Empty only when the message carries a photo.
* `image_path`, `image_mime`, `image_width`, `image_height`: optional validated PNG/JPEG stored under `data/uploads/chat` and served through a membership-checked route.
* `image_expires_at`: UTC timestamp exactly seven days after sending. Reads hide the image after expiry; the hourly cleanup removes the file and nulls the path while keeping the message shell.
* `created_at`: UTC ISO-8601 timestamp.
* `deleted_at`, `deleted_by`: reserved for soft deletion/moderation.

### DirectMessage (`direct_messages`)
A private plain-text message from one user to another. `sender_id` and `recipient_id` must differ (`CHECK`), and both are `ON DELETE CASCADE`. Threads are derived from the ordered pair of participants rather than stored as a separate conversation row. Sending requires a shared classroom membership; history remains readable after a membership ends.

### DirectMessageReadState (`direct_message_read_state`)
Per-user, per-peer `last_read_at` timestamp used for unread counts and badges. It is independent of `chat_read_state` so muting one scope does not affect the other.

### DirectMessagePreference (`direct_message_preferences`)
Per-user, per-peer delivery preferences.
* `user_id` + `peer_id`: composite primary key.
* `muted`: boolean (`0` / `1`); the conversation stays readable, but unread badges and notifications stop counting it as unread.
* `blocked`: boolean (`0` / `1`); reversible. While either participant blocks, sends in that conversation are rejected with `403 DM_BLOCKED`; the existing history remains readable and the blocker can unblock from the dialog.
* `updated_at`: UTC ISO-8601 timestamp of the last change.

The preference rows are directed (A's row does not change B's settings), but the send guard checks both directions. `blocked_by_peer` is computed for the UI so the other side sees that sending is unavailable.

### ClassChatMute (`class_chat_mutes`)
Per-user list of muted senders inside one classroom's group chat.
* `user_id`, `classroom_id`, `sender_id`: composite primary key.
* `created_at`: UTC ISO-8601 timestamp of the mute.
* Muting affects only the muting user's unread counter/badges; messages remain in the shared history and other members still see them. Unmuting deletes the row.

### SchemaMigration (`schema_migrations`)
Service table written by `server/migrations.ts`.
* `version`: integer primary key, current maximum is **11**.
* `name`: human-readable migration name.
* `applied_at`: UTC ISO-8601 timestamp of application.

### ChatReadState (`chat_read_state`)
Per-user, per-classroom read cursor used for unread counts.
* `user_id` + `classroom_id`: composite primary key.
* `last_read_at`: UTC ISO-8601 timestamp of the last read.

### ClassMessageReaction (`class_message_reactions`)
One row per user and group-chat message.
* `message_id` + `user_id`: composite primary key; both foreign keys cascade.
* `reaction`: one of `like`, `heart`, `laugh`, `wow`, `sad`, `party` (`CHECK`). Repeating the same code deletes the row; a different code replaces it.
* `created_at`: UTC ISO-8601 timestamp.

### DirectMessageReaction (`direct_message_reactions`)
Same shape and rules as `class_message_reactions`, but the message FK points at `direct_messages(id)`.

### PushSubscription (`push_subscriptions`)
A browser push endpoint opted in by one user.
* `id`: internal identifier (`psub_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `endpoint`: unique HTTPS URL on an allowlisted push service (SSRF guard).
* `p256dh`, `auth`: Web Push encryption keys supplied by the browser.
* `user_agent`, `created_at`, `last_used_at`: diagnostics; at most 20 subscriptions per user, oldest pruned.

### AppSetting (`app_settings`)
Small key/value store for server-side settings that must survive a restart. Holds the generated VAPID key pair when `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are not supplied via the environment.

### EventRecipient (`event_recipients`)
One row per selected member of a subgroup event. `event_id` and `user_id` are unique together and cascade with the event/classroom.

### EventRsvp (`event_rsvps`)
`event_id`, `user_id`, `status` (`going` / `not_going`), `updated_at`; one answer per member and event.

### EventReminderDelivery (`event_reminder_deliveries`)
Delivery ledger keyed by `(event_id, user_id, offset_minutes, channel)`. The primary key makes the reminder engine idempotent across restarts and offset changes.

### EventCancellation (`event_cancellations`)
Stable ICS `uid`, title, original times and `sequence` of a deleted event, retained for 180 days so subscribed calendars receive `STATUS:CANCELLED`. `audience` and the comma-wrapped `recipient_ids` snapshot keep subgroup cancellations visible only to their recipients in ICS feeds.

### CalendarFeedToken (`calendar_feed_tokens`)
Per-user secret for the public ICS URL (`token` primary key, `user_id` unique). Rotating replaces the token; deleting the row revokes the URL immediately.

### TelegramLink (`telegram_links`)
One optional Telegram chat per user. `user_id` is the primary key and cascades with the account; `chat_id` is unique, so a chat can only be bound to one account.
* `chat_id`, `username`: chat identity obtained after `/start`; never exposed to other users.
* `digest_mode`: `off`, `personal` or `groups`; `groups` limits the digest to class events, `personal` also includes private and imported items.
* `digest_time`: local `HH:MM`; `timezone`: IANA zone captured from the browser.
* `last_digest_on`: local date key written only after Telegram accepts the message, making the scheduler idempotent per day.
* `linked_at`, `updated_at`: UTC timestamps.

### TelegramLinkCode (`telegram_link_codes`)
Short-lived one-time code (`code` primary key, 10 minutes) that ties a Telegram chat to the account that requested it. `used_at` prevents replay; requesting a new code invalidates the previous one. Rows cascade with the user.

### Event (`events`)
A scheduled event occurring within a specific group. Events belong to the group, not to the person: a member sees them through their personal calendar, which is a projection over memberships, recipients and their own overlay state.
* `id`: unique identifier (`ev_...`).
* `classroom_id`: references `classrooms(id) ON DELETE CASCADE`.
* `creator_id`: references `users(id) ON DELETE CASCADE` who created the event.
* `title`: event title (2–150 characters). Required.
* `description`: optional event details/notes (up to 4000 characters).
* `starts_at`: UTC ISO-8601 timestamp of event start.
* `ends_at`: UTC ISO-8601 timestamp of event end.
* `color`: one of `zinc` (default), `blue`, `emerald`, `amber`, `rose`, `violet`; a presentation hint chosen by the event editor, never used for access control.
* `event_type`: `general` (default), `test`, `deadline` or `meeting`; supplies a default colour and the filter chips.
* `audience`: `class` (default) or `subgroup`; subgroup visibility is resolved through `event_recipients`.
* `sequence`: revision counter used by ICS clients to replace an event after an edit.
* `reminder_minutes`: minutes before the start (`1…10080`), `NULL` when reminders are off.
* `reminder_channels`: comma-separated subset of `push` and `email`.
* `series_id`: nullable marker (`ser_...`) shared by all occurrences of one weekly schedule. Series are materialised at creation time; the read path, reminders, RSVP and ICS still see ordinary events. `NULL` for a one-off event.
* `created_at`: UTC ISO-8601 timestamp of event creation.
* `updated_at`: UTC ISO-8601 timestamp of last edit.

### PersonalEvent (`personal_events`)
A private event owned by exactly one person, never published to a group.
* `id`: unique identifier (`pe_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`; the only visibility boundary.
* `title`, `description`, `location`, `starts_at`, `ends_at`, `all_day`, `color`, `reminder_minutes`, `reminder_channels`: same shapes and limits as a classroom event, except that the colour is a free presentation hint and the title may be 2–150 characters.
* `created_at`, `updated_at`: UTC ISO-8601 timestamps.

A personal event is invisible to every other account, including the owner of a group the person belongs to. It appears in the person's own calendar and in their personal ICS feed only. Copying it into a classroom is deliberately **not** supported: a person's calendar aggregates group sources, it does not push into them.

### CalendarItemState (`calendar_item_state`)
Per-user overlay for any calendar item that the person does not own.
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `item_type`: `class`, `personal` or `external`.
* `item_id`: id of the classroom event, personal event or imported occurrence; deliberately **not** a foreign key, because the three live in different tables.
* `hidden`: boolean, excluded from the day/week grid and from reminders (class and personal) while true.
* `pinned`: boolean, keeps the item above the chronological list.
* `note`: optional private note (up to 2000 characters), never written back to the event and never shown to the author.
* `updated_at`: UTC timestamp.

Because `item_id` is not a foreign key, every path that deletes the underlying item calls `forgetItemState` in the same transaction (event deletion, classroom deletion, source removal, re-sync that changes occurrence ids). Otherwise a later item with a recycled id could inherit somebody else's mark.

### PersonalReminderDelivery (`personal_reminder_deliveries`)
Idempotency ledger for a reminder about a private event.
* `event_id`: references `personal_events(id) ON DELETE CASCADE`; a personal event cannot reuse `event_reminder_deliveries`, which points at classroom events.
* `user_id`: references `users(id) ON DELETE CASCADE`; always the owner.
* `offset_minutes`, `channel` (`push`), `sent_at`; the composite primary key prevents a duplicate after a restart.

### CalendarSource (`calendar_sources`)
Subscription to an external read-only calendar.
* `id`: unique identifier (`src_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `url`: the secret `.ics` address. Treated as a credential: never logged, never returned by the API (only `host_label` is), never put into error messages.
* `name`, `color`: presentation overrides.
* `enabled`: boolean; a disabled source keeps its last occurrences but stops refreshing.
* `last_synced_at`, `last_sync_status` (`ok` / `error`), `last_error`: sync state. Error codes are `ICS_TIMEOUT`, `ICS_TOO_LARGE`, `ICS_HTTP_<status>`, `ICS_NOT_A_CALENDAR`, `ICS_BAD_REDIRECT`, `ICS_TOO_MANY_REDIRECTS`, `BLOCKED_ADDRESS` and `SYNC_FAILED`.

### ExternalEvent (`external_events`)
One materialised occurrence of a subscribed calendar, replaced on every sync.
* `id`: deterministic id (`ext_...`) derived from source id, UID and the occurrence start, so a refresh does not reshuffle overlay rows.
* `source_id`: references `calendar_sources(id) ON DELETE CASCADE`.
* `uid`, `recurrence_id`, `title`, `description`, `location`, `starts_at`, `ends_at`, `all_day`, `cancelled`, `updated_at`.
* Occurrences are expanded server-side (`RRULE` `DAILY`/`WEEKLY`, `COUNT`, `UNTIL`, `INTERVAL`, `BYDAY`, `EXDATE`, `DURATION`, all-day `VALUE=DATE`, `TZID`, `STATUS:CANCELLED`) into a bounded horizon; the URL is re-validated on every fetch, including redirects.

### BirthdayNotification (`birthday_notifications`)
Idempotency ledger for annual birthday notifications. It stores no content and no birth year.
* `birthday_user_id`, `recipient_id`: references `users(id) ON DELETE CASCADE`.
* `year`: calendar year of the birthday being reminded about (not necessarily the year the push was sent — a reminder sent on 26 December for 2 January belongs to the next year).
* `channel`: `push` or `email`; the composite primary key `(birthday_user_id, recipient_id, year, channel)` prevents a duplicate after a restart.
* `delivered_at`: UTC ISO-8601 timestamp.
* Recipients are co-members of shared groups, excluding the birthday person; hidden birthdays are skipped. Push is always attempted; email is attempted when SMTP is configured and the recipient has an address, and is recorded only after a successful send.

### UserKeyDate (`user_key_dates`)
Personal date remembered by one account. Private to that account.
* `id`: unique identifier (`kd_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`; maximum 20 rows per user.
* `title`: 1–80 characters, plain text.
* `date_at`: `YYYY-MM-DD`; may be in the past or future (1900–2100).
* `recurring`: boolean (`0`/`1`); the UI treats `1` as “every year”.
* `created_at`, `updated_at`: UTC ISO-8601 timestamps.

### ClassScheduleImage (`class_schedule_images`)
One daily schedule photo per classroom and date.
* `id`: unique identifier (`sch_...`).
* `classroom_id`: references `classrooms(id) ON DELETE CASCADE`.
* `uploader_id`: references `users(id) ON DELETE CASCADE`; only owner/admin uploads.
* `date_at`: local calendar date `YYYY-MM-DD`; unique together with `classroom_id`.
* `file_path`, `mime_type`: validated PNG/JPEG under `data/uploads/schedule`.
* `created_at`, `expires_at`: UTC timestamps. `expires_at` is `00:00Z` of the following day; expired rows are hidden and cleaned hourly.

### BoardItem (`class_board_items`)
A card in the classroom's shared store. Cards are deliberately independent from calendar `events`: `kind = "event"` is a label for an important happening, not a foreign key, so a card never changes the schedule by itself.
* `id`: unique identifier (`bi_...`).
* `classroom_id`: references `classrooms(id) ON DELETE CASCADE`.
* `creator_id`: references `users(id) ON DELETE CASCADE`.
* `kind`: `note` (default), `date` or `event`; enforced by a SQLite `CHECK` constraint.
* `title`: 2–140 characters. Required.
* `body`: optional text, up to 3000 characters.
* `date_at`: optional calendar date `YYYY-MM-DD`; required for `date` and `event`, `NULL` for `note`. Stored without a timezone so an important date never shifts by one day for viewers west of UTC.
* `color`: `zinc` (default for notes), `blue` (default for events), `emerald`, `amber` (default for dates), `rose` or `violet`; presentation only.
* `pinned`: boolean (`0` / `1`); pinned cards sort first in both views.
* `x`, `y`: integer board coordinates in the 0–5000 range. They are only meaningful in the board view; the list ignores them.
* `z`: integer stacking layer (1–100000). Higher layers paint above lower ones. The layer endpoint atomically renumbers all cards to `1…N` after an up/down/front move, so ties never accumulate.
* `created_at`, `updated_at`: UTC ISO-8601 timestamps.
* *Constraint*: at most 200 cards per classroom, enforced by the API before insert.

### UserSession (`sessions`)
Represents a server-side authentication session transmitted via an `HttpOnly; SameSite=Strict` cookie.
* `id`: unique database key (`sid_...`).
* `session_id`: `sha256$…` digest of the cryptographically random `sess_...` token kept in the `session_id` cookie. The raw token is never stored in SQLite.
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `created_at`: UTC ISO-8601 login timestamp.
* `expires_at`: UTC ISO-8601 expiration timestamp (7 days).
* `revoked_at`: optional UTC ISO-8601 timestamp set upon logout or password reset.

### EmailVerification (`email_verifications`)
One pending confirmation request: either the 6-digit code or the one-click link completes it.
* `id`: unique identifier (`emv_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`; the only owner of the request.
* `email`: the address being confirmed, stored lower-cased.
* `code_hash`: SHA-256 hex digest of the 6-digit code (the raw code is never stored).
* `token_hash`: SHA-256 hex digest of the link token; also `UNIQUE`, so a token identifies exactly one request.
* `attempts`: failed code entries (the request closes at 8).
* `expires_at`: UTC ISO-8601 expiry, 24 hours from creation.
* `used_at`: set when the request is consumed, replaced by a newer letter, or cancelled.
* `created_at`: UTC ISO-8601 request timestamp; also drives the one-letter-per-minute resend cooldown.

### PasswordResetCode (`reset_codes`)
One-time 6-digit email verification code for password recovery.
* `id`: unique identifier (`rst_...`).
* `user_id`: references `users(id) ON DELETE CASCADE`.
* `code_hash`: SHA-256 hex digest of the 6-digit verification code (raw code is never stored in SQLite).
* `attempts`: failed verification counter (code is invalidated once `attempts >= 5`).
* `expires_at`: UTC ISO-8601 expiration timestamp (15 minutes from creation).
* `used_at`: optional UTC ISO-8601 timestamp set once consumed.
* `created_at`: UTC ISO-8601 request timestamp.

---

## 2. Roles (`MemberRole`)

* `owner`: Full privileges over the classroom, including updating settings (`name`, `description`, `is_closed`, `max_members`), promoting/demoting `admin`s, managing events, removing members and managing the group denylist, managing every card in the class store, and deleting the classroom.
* `admin`: Event management (create, edit, delete), adding `member`s by username, removing regular `member`s, enabling/disabling the group chat, and moving/pinning/deleting any class-store card. Cannot modify other classroom settings or manage `owner` / other `admin`s.
* `member`: Read-only access to the classroom calendar, event details, member list and shared store; can create class-store cards and edit/move/delete their own cards. Can leave the classroom at any time. May create events when the owner enables `members_can_create_events`; editing/deleting events remains owner/admin-only.

---

## 3. Core Business Invariants & Policies

1. **Single Enrollment per Classroom**: A user can belong to a classroom at most once (`UNIQUE(user_id, classroom_id)`).
2. **Case-Insensitive Identity Uniqueness**: Two accounts cannot differ only in capitalization of `username` or `email`.
3. **Explicit Ownership**: Every classroom has a single `owner`. The owner cannot leave or be removed from their own classroom; to disband the group, the owner deletes the classroom. Every class-scoped row (memberships, events and all event children, messages and reactions, read state, mutes and class-store cards) is removed by SQLite foreign keys; user-scoped rows (direct messages, push subscriptions, feed tokens, sessions) remain. Event cancellation tombstones are class-scoped and therefore do not survive, so deleting a group does not emit `STATUS:CANCELLED` to ICS subscribers.
4. **Strict Role Hierarchy**:
   * `member` cannot edit or delete events, manage members, or change classroom settings. Creation is allowed only while `members_can_create_events = 1`.
   * `admin` cannot modify classroom settings (`PATCH /api/classrooms/:id`), cannot assign the `admin` role, and cannot remove the `owner` or another `admin`.
   * Only `owner` can modify classroom settings (`name`, `description`, `is_closed`, `max_members`, `members_can_create_events`), change member roles (`member <-> admin`), or delete the classroom. `chat_enabled` can also be toggled by an `admin` from the chat header.
5. **Join & Capacity Controls**:
   * When `is_closed = true`, joining via `invite_code` is rejected (`403`, `CLASSROOM_CLOSED`).
   * When `max_members > 0` and member count `>= max_members`, both code-joining and manual member addition are rejected (`403`, `CLASSROOM_FULL`). The owner denylist is checked first: a banned account receives `403 CLASSROOM_BANNED` even if the invite code is valid and capacity is free.
6. **DateTime Consistency**:
   * `ends_at` must be strictly later than `starts_at`.
   * Timestamps are normalized and persisted in **UTC** ISO-8601 format and sorted chronologically in SQL.
7. **Password Reset Hardening & Session Revocation**:
   * Reset requests never disclose whether an email address is registered.
   * Reset codes lock out after 5 invalid attempts (`429`, `RESET_CODE_LOCKED`).
   * Confirming a password reset marks the verification code as used and immediately revokes all active sessions of that user (`revoked_at`).
8. **Account & Chat Hardening**:
   * Registration and profile endpoints reject unknown fields; there is no site-wide `role` column to mass-assign.
   * Changing the login `username` or the password requires the current password; changing only `display_name` does not. A password change revokes all other sessions and unused reset codes. Display names are never used for authentication or uniqueness checks.
   * Avatars are validated by magic bytes and dimensions, stored outside SQLite in the persistent data volume, and served only to authenticated users.
   * Chat access is checked on every read/write through group membership; group admins cannot read anything beyond the group chat. Direct messages are visible only to their two participants and can be sent only while both share a group. All messages are plain text and rendered safely by React.
9. **Notification Preferences Are Reversible and Per-User**:
   * A classroom mute suppresses unread/badge growth only for the user who set it; it never hides messages from other members and never blocks sending.
   * A DM `muted` preference suppresses unread counting for that user; `blocked` rejects new messages in both directions with `403 DM_BLOCKED` but keeps the existing history readable.
   * Both preferences are directed and can be cleared at any time; no moderator or owner can set them on behalf of another user.
10. **Reactions, Receipts and Presence**:
   * A user has at most one reaction per message; reaction attribution is visible to everyone who can read the message.
   * `read_by` is populated only on the caller's own messages, so non-senders cannot enumerate readers.
   * Presence is derived from `users.last_seen_at`; reads are exposed only to people sharing a classroom.

11. **Push Delivery**: Subscriptions are per browser and per user; a mute or DM block suppresses the push for that recipient. Push failures never fail message delivery, and unknown/dead endpoints (`404`/`410`) are pruned.

12. **Periodic Hygiene**:
   * Expired/revoked sessions and expired/consumed/locked reset codes are periodically purged from SQLite at startup and every hour.

13. **Session Semantics**:
   * A login creates a new server-side session row with a random `sess_...` token (7-day TTL). Logout marks that session as revoked; a successful password reset revokes **all** sessions of the user.

14. **Shared Store Ownership & Limits**:
   * Every card belongs to exactly one classroom and one author. All members can read the store and create cards; only the author, an `admin` or the `owner` can edit, move, pin, restack or delete a card.
   * Dates are calendar dates (`YYYY-MM-DD`), validated as real dates; coordinates and layers are integer-bounded, and a classroom may hold at most 200 cards.
   * The store is intentionally decoupled from the calendar and chat: deleting a card never deletes a calendar event, and posting in chat never changes the store.
