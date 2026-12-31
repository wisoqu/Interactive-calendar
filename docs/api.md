# API Contract - Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

All endpoints accept and return JSON (`application/json`). Every API route is mounted under `/api/...` (used by the React SPA client), with direct root aliases (`/auth/...`, `/classrooms/...`, `/health`) also available. Unknown `/api/*` paths return `404` JSON instead of SPA HTML. The API is intentionally **same-origin only**: CORS is not enabled and `Access-Control-Allow-Origin` is never emitted.

### Localization

The REST contract is language-neutral: errors carry a stable machine-readable `code` plus a human-readable `detail` (Russian). The SPA translates codes into its seven UI languages on the client. Email templates and `detail` strings intentionally support only Russian and English; `POST /api/auth/password-reset/request` accepts `lang: "ru" | "en"` and falls back to English for any other value. Do not build logic on `detail` — switch on `code`.

### Authentication & Security Model
* **Sessions**: Strictly cookie-based using the `session_id` `HttpOnly` cookie (`SameSite=Strict`, 7-day `Max-Age`). The `Secure` flag is added when the request is HTTPS, either directly or via `X-Forwarded-Proto: https` **from a trusted proxy** (`TRUST_PROXY=1`, set by `install.sh` for the Nginx profile; the code default is `0`). Session tokens are **never** exposed in JSON responses and are **never** accepted from `X-Session-Token` headers. The SQLite `sessions.session_id` column stores only a `sha256$…` digest; the raw `sess_…` token exists only in the cookie, so a read-only database leak cannot be replayed. Legacy plaintext rows are upgraded on their next request. Logout, password change and password reset revoke server-side sessions.
* **Transport hardening**: over HTTPS the server also sends `Strict-Transport-Security: max-age=15552000; includeSubDomains`. With `TRUST_PROXY=0` (direct `IP:3000` access) `X-Forwarded-*` headers are ignored entirely.
* **Same-origin & CSRF**: every `/api/*`, `/auth/*`, `/classrooms/*`, `/dm/*`, `/push/*` and `/health*` request that carries `Origin` must match the request `Host`; host mismatches return `403 CORS_REJECTED`. A TLS-terminating front proxy commonly forwards plain HTTP to Node, so an `https://` Origin for the same `Host` is accepted over an HTTP upstream; the reverse (HTTP Origin against an HTTPS API) is rejected. If the proxy also rewrites `Host`, set `ALLOWED_ORIGINS` to a comma-separated list of exact public origins (no wildcards). Cross-origin preflights are rejected, same-origin `OPTIONS` returns `204` without any CORS allow headers. State-changing requests without `Origin` fall back to the same-origin `Referer` check (`403 CSRF_REJECTED`). The cookie is also `SameSite=Strict` as defense in depth.
* **Rate Limiting**: Every HTTP route is protected by sliding-window limits. A refusal returns `429 Too Many Requests` with `code: "RATE_LIMITED"` and a `Retry-After` header, and consumes only that route's budget: a flooded `/api/health` does not stop `/api/auth/config` or a user's calendar. The layers are:
  * all traffic — `IP`, 3000 / minute, counted before JSON parsing and including static files;
  * all API-like traffic (including the public ICS feed) — `IP`, 1800 / minute, counted before JSON parsing;
  * each individual route — `IP`, 600 / minute for GET/HEAD and 120 / minute for POST/PUT/PATCH/DELETE. The bucket key contains the matched route pattern, so changing an id does not mint a new budget;
  * authenticated traffic — the account id, 600 / minute per router, independent of the client IP. Rotating IPs does not reset this budget;
  * login — `IP + username`, 20 / 15 min; all attempts from one IP — 600 / 15 min; **failed credentials only** from one IP — 200 / 15 min. A correct password is always accepted, so one mistyping student cannot lock out a whole school NAT;
  * registration — `IP`, 50 / hour;
  * password-reset request — `IP + email`, 5 / 15 min (plus 100 / IP / 15 min);
  * password-reset confirm — `IP + email`, 15 / 15 min (plus 60 / IP / 15 min);
  * email-availability check — `IP`, 60 / 15 min (the field asks once typing pauses);
  * email confirmation (code entry, resend, cancel) — authenticated account, 20 / 15 min; link confirmation — `IP`, 60 / 15 min;
  * invite-code join — authenticated account, 25 / 15 min;
  * chat message and direct message — authenticated account, 30 / minute;
  * reactions — authenticated account, 120 / minute;
  * avatar reads — authenticated account, 240 / minute;
  * avatar upload — authenticated account, 20 / hour;
  * new group creation — authenticated account, 10 / hour;
  * profile, password, key dates, push test and class-store mutations keep their dedicated tighter limits.
  The public secret-token feed `/ics/:token.ics` is additionally capped at 120 / minute per IP. The two routes that accept a 6 MB base64 photo are throttled before the body parser (60 attempts / 15 min per IP), and compressed request bodies are rejected with `415 UNSUPPORTED_ENCODING` instead of being inflated.
  Login always performs one PBKDF2 verification, using a dummy hash for unknown usernames, so response timing does not reveal whether an account exists. Every default is tunable through the `RATE_LIMIT_*` variables (see `.env.example`) without recompiling. Counters are in-memory, bounded to 20 000 keys, and reset on restart; the high-volume guards keep only two adjacent window counts per key (constant memory), while the small credential gates retain exact timestamps. A multi-process deployment needs a shared store or an upstream WAF.
* **Caching & headers**: API responses are `Cache-Control: no-store`; production static files are served with hashed-asset caching, while `server.cjs`, `*.map` and dotfiles are never exposed.

---

## 1. Authentication Endpoints

### Auth Configuration Status
* **Path**: `GET /api/auth/config`
* **Response (200 OK)**:
  ```json
  {
    "smtp_configured": true,
    "registration_mode": "open",
    "registration_requires_invite": false,
    "registration_available": true
  }
  ```
* `registration_mode` is `open`, `invite` or `closed` (`REGISTRATION_MODE`). In `invite` mode the register body must include `invite_code` equal to `REGISTRATION_INVITE_CODE`; if the code is not configured, `registration_available` is `false` and registration returns `403 REGISTRATION_CLOSED`. Unknown values are treated as `closed`.

### Register
* **Path**: `POST /api/auth/register` (alias: `POST /auth/register`)
* **Request Payload**:
  ```json
  {
    "username": "ivan_petrov",
    "password": "SecurePassword123",
    "email": "ivan@example.com",
    "telegram_username": "@ivan_petrov"
  }
  ```
* **Validation**: `username` 3–50 chars (case-insensitive unique), `password` 10–128 chars, optional `email` (case-insensitive unique across both saved and pending addresses), optional `telegram_username` (a leading `@` is stripped; 5–32 Latin letters, digits or `_`, starting with a letter), and `invite_code` only when `REGISTRATION_MODE=invite`. A new password is rejected with `400 PASSWORD_TOO_SHORT`, `400 PASSWORD_TOO_LONG` or `400 PASSWORD_TOO_WEAK` when it is a common password, a sequence/repetition, all digits, or the account's own username/email local part. Unknown fields (for example `role` or `is_admin`) are rejected with `400 UNKNOWN_FIELD`; no role is accepted by registration.
* **Registration modes**: `open` (default), `invite` (wrong/missing code → `400 INVALID_INVITE_CODE`), `closed` (→ `403 REGISTRATION_CLOSED`). Existing users are unaffected.
* **Email confirmation**: when SMTP (or the test hook) can deliver mail, a typed address is **not** trusted at registration. It is stored lower-cased in `users.pending_email` and the account receives a letter with a 6-digit code and a one-click link (`/?verify_email=<token>`, valid 24 hours, single use). Only after the code or the link is used does the address move into `users.email` and become the password-recovery address. Without a mail path there is nothing to confirm, so the address is saved directly and marked verified — it only feeds features that already require SMTP. The response returns `email` (confirmed address, absent while pending), `pending_email`, `email_verified` and `email_verification_sent`.
* **Session on success**: registration also creates a normal HttpOnly `session_id` session. The SPA immediately shows the onboarding/profile screen and then the calendar; a separate login round-trip is not required. The response includes `bio`, `birth_date` and `onboarding_completed: false`.
* **Response (201 Created)**:
  ```json
  {
    "id": "usr_902341ab12cd34ef",
    "username": "ivan_petrov",
    "display_name": "Иван Петров",
    "email": "ivan@example.com",
    "avatar_url": null,
    "last_seen_at": "2026-11-28T10:15:00.000Z",
    "bio": "Люблю математику и походы.",
    "birth_date": "2000-02-29",
    "birthday_visible": true,
    "telegram_username": "ivan_petrov",
    "onboarding_completed": true
  }
  ```
* `last_seen_at` is refreshed (at most once every 30 s) by any authenticated request. `POST /api/auth/heartbeat` returns `{ ok, last_seen_at }` for clients that are not polling chat. Presence is only exposed to people who share a group.

### Login
* **Path**: `POST /api/auth/login` (alias: `POST /auth/login`)
* **Request Payload**:
  ```json
  {
    "username": "ivan_petrov",
    "password": "SecurePassword123"
  }
  ```
* **Response Headers**: Sets `session_id` (`HttpOnly; SameSite=Strict`, plus `Secure` on HTTPS).
* **Response (200 OK)**:
  ```json
  {
    "id": "usr_902341ab12cd34ef",
    "username": "ivan_petrov",
    "display_name": "Иван Петров",
    "email": "ivan@school42.ru",
    "avatar_url": null,
    "last_seen_at": "2026-11-28T10:15:00.000Z"
  }
  ```
* `last_seen_at` is refreshed (at most once every 30 s) by any authenticated request. `POST /api/auth/heartbeat` returns `{ ok, last_seen_at }` for clients that are not polling chat. Presence is only exposed to people who share a group.

### Current User (`Me`)
* **Path**: `GET /api/auth/me` (alias: `GET /auth/me`)
* **Cookies**: `session_id`
* **Response (200 OK)**:
  ```json
  {
    "id": "usr_902341ab12cd34ef",
    "username": "ivan_petrov",
    "display_name": "Иван Петров",
    "email": "ivan@school42.ru",
    "avatar_url": null,
    "last_seen_at": "2026-11-28T10:15:00.000Z"
  }
  ```
* `last_seen_at` is refreshed (at most once every 30 s) by any authenticated request. `POST /api/auth/heartbeat` returns `{ ok, last_seen_at }` for clients that are not polling chat. Presence is only exposed to people who share a group.

### Delete Account
* **Path**: `DELETE /api/auth/me` (alias: `DELETE /auth/me`)
* **Cookies**: `session_id`
* **Request Payload**:
  ```json
  { "password": "CurrentPassword123" }
  ```
* **Behavior**: Self-deletion only: the authenticated account is removed and no other account can be targeted. The current password is verified with the same PBKDF2 routine as sign-in. The `users` row is deleted inside one transaction; every related table uses `ON DELETE CASCADE`, so sessions, memberships, chat/direct messages, reactions, read state, RSVP/reminders, push subscriptions, key dates and boards disappear with it. Groups owned by the account are deleted, which also removes their members, events, store cards and images for everyone. Avatar files and the account's chat/schedule uploads are then unlinked from `data/avatars` and `data/uploads` on a best-effort basis, and the `session_id` cookie is cleared.
* **Response (200 OK)**:
  ```json
  { "success": true, "message": "Аккаунт удалён." }
  ```
* **Errors**: `400 INVALID_CURRENT_PASSWORD` (missing or wrong password; nothing is deleted), `400 UNKNOWN_FIELD`, `401 UNAUTHORIZED`, `429 RATE_LIMITED`.

The UI requires the password in the profile's danger zone and a second confirmation dialog before this call. After success the SPA clears its local session and returns to the sign-in screen; the deleted credentials can no longer sign in.

### Logout
* **Path**: `POST /api/auth/logout` (alias: `POST /auth/logout`)
* **Behavior**: Marks current session `revoked_at` in SQLite and clears the `session_id` cookie.
* **Response (200 OK)**:
  ```json
  {
    "success": true,
    "message": "Выход выполнен успешно."
  }
  ```

### Update Profile (`display_name`, `username`, bio, birthday, Telegram)
* **Path**: `PATCH /api/auth/me`
* **Cookies**: `session_id`
* **Request Payload** (any subset of the profile fields):
  ```json
  {
    "display_name": "Иван Петров",
    "username": "new_login",
    "email": "ivan@school42.ru",
    "current_password": "CurrentPassword123",
    "bio": "Люблю математику и походы.",
    "birth_date": "2000-02-29",
    "birthday_visible": true,
    "telegram_username": "ivan_petrov"
  }
  ```
* **Behavior**: `display_name` is the visible name in groups, chats and events; it is not unique and does not affect login. It can be changed without a password. `username` is the unique login handle: changing it requires the correct `current_password`, is case-insensitively unique, and keeps sessions/memberships because they are linked by `id`. Both name values are trimmed, 3–50 characters; repeated spaces are collapsed in the display name and rejected in the username. `bio` is at most 600 characters and may be cleared with `null` or `""`; `birth_date` is a real `YYYY-MM-DD` date between 1900-01-01 and today, or `null`. `birthday_visible` is a boolean: when `true` (the default), peers in shared groups see only `MM-DD`, never the year; `false` removes the birthday from the roster and calendar. `email` is the password-recovery address shown in the profile: it is trimmed and stored lower-cased, limited to 254 characters, validated against `name@host.tld`, must be unique case-insensitively across accounts — saved and pending alike (`400 EMAIL_TAKEN`), and may be cleared with `null` or `""`. Changing it requires the correct `current_password` exactly like the username, and the new value is only **requested**: it waits in `pending_email`, a letter with a 6-digit code and a link goes to it, and the previously confirmed address keeps receiving recovery codes until the new one is confirmed. Clearing takes effect immediately. The response carries `pending_email` and `email_verification_sent`; the address itself appears in `email` only after confirmation. `telegram_username` is optional and may be cleared with `null` or `""`; when present it must be `@`-prefixed on input (the `@` is stripped before storage) and match 5–32 characters starting with a Latin letter, followed by letters, digits or `_` (`400 INVALID_TELEGRAM_USERNAME`). Sending no actual change returns `400 NO_CHANGES`.
* **Errors**: `400 INVALID_DISPLAY_NAME`, `400 INVALID_USERNAME`, `400 USERNAME_TAKEN`, `400 INVALID_EMAIL`, `400 EMAIL_TAKEN`, `400 INVALID_CURRENT_PASSWORD`, `400 INVALID_BIO`, `400 INVALID_BIRTH_DATE`, `400 INVALID_BIRTHDAY_VISIBILITY`, `400 INVALID_TELEGRAM_USERNAME`, `400 NO_CHANGES`, `400 UNKNOWN_FIELD`.

### Complete Onboarding
* **Path**: `POST /api/auth/me/onboarding`
* **Behavior**: Sets `users.onboarding_completed_at` to now. Idempotent. The registration response starts with `onboarding_completed: false`, so the SPA shows a skippable full-screen form for bio, birthday and key dates. Existing accounts were marked complete by migration v11 and do not see it.
* **Response (200 OK)**: `{ "onboarding_completed": true }`.

### Key Dates (private)
Personal dates of the current account; no other user can list them.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/auth/me/key-dates` | List ordered by month/day |
| `POST` | `/api/auth/me/key-dates` | `{ "title": "Экзамен", "date_at": "2027-06-01", "recurring": true }` |
| `PATCH` | `/api/auth/me/key-dates/:id` | Any subset of the same fields |
| `DELETE` | `/api/auth/me/key-dates/:id` | Remove one date |

Titles are 1–80 characters, `date_at` is a real `YYYY-MM-DD` between 1900 and 2100, `recurring` defaults to `true`, and one account may keep up to 20 dates (`400 KEY_DATE_LIMIT`). Invalid input is `400 INVALID_KEY_DATE`; another user's/unknown id is `404 KEY_DATE_NOT_FOUND`.

### Change Password
* **Path**: `POST /api/auth/change-password`
* **Cookies**: `session_id`
* **Request Payload**:
  ```json
  { "current_password": "OldPassword123", "new_password": "NewPassword123" }
  ```
* **Behavior**: Verifies the current password, hashes the new one, invalidates unused reset codes and revokes all **other** sessions. The current session stays alive.
* **Errors**: `400 INVALID_PASSWORD`, `400 INVALID_CURRENT_PASSWORD`, `400 SAME_PASSWORD`.

### Upload Avatar
* **Path**: `POST /api/auth/me/avatar`
* **Request Payload**:
  ```json
  { "image": "data:image/png;base64,..." }
  ```
* **Behavior**: Accepts PNG/JPEG up to 300 KB decoded and max 1024×1024; the client centre-crops to 256×256. The file is stored in `data/avatars/` and served by `GET /api/auth/avatar/:user_id/:version` only to authenticated users who share a group with the owner. Every upload increments `users.avatar_version`, writes the new revision, and deletes the previous revision from disk. The revision is part of the path (not only a query string), so a proxy that ignores query strings cannot keep serving the old face. A request for an older revision returns `404`; the response is `private, immutable`, safe because each path is unique.

### Email Availability
* **Path**: `GET /api/auth/email-availability?email=ivan@school42.ru`
* **Behavior**: Answers whether the address can still be attached to an account. Every account may hold an address either in `users.email` (confirmed) or in `users.pending_email` (waiting for its code), so both are checked case-insensitively. The address that already belongs to the caller comes back as available. A malformed value returns `400 INVALID_EMAIL`. The answer is a plain boolean, identical for every caller: registration already reveals a taken address, so this endpoint adds no new enumeration surface.
* **Response (200 OK)**: `{ "email": "ivan@school42.ru", "available": true }`.

### Confirm Email With the Link
* **Path**: `POST /api/auth/email/verify-link`
* **Request Payload**: `{ "token": "<64 hex characters from the letter>" }`
* **Cookies**: none — the link works on a phone where nobody is signed in; the token is the proof.
* **Behavior**: Single use; the request expires in 24 hours. On success the address moves from `pending_email` into `email` with `email_verified_at`, every other outstanding request of that account is closed, and password recovery starts working with it. If another account confirmed the same mailbox first, the request is closed and `EMAIL_TAKEN` is returned.
* **Response (200 OK)**: `{ "verified": true, "email": "ivan@school42.ru" }`.
* **Errors**: `400 INVALID_EMAIL_CODE` (unknown, already used or malformed token), `400 EMAIL_CODE_EXPIRED`, `400 EMAIL_CODE_LOCKED`, `400 EMAIL_TAKEN`.

### Confirm Email With the Code
* **Path**: `POST /api/auth/me/email/verify`
* **Request Payload**: `{ "code": "123456" }`
* **Cookies**: `session_id`
* **Behavior**: Compares the code of the newest request against its SHA-256 hash and performs the same transition as the link. Eight wrong entries close the request (`429 EMAIL_CODE_LOCKED`), and a new letter is needed; `400 INVALID_EMAIL_CODE` when nothing is active.
* **Response (200 OK)**: `{ "verified": true, "email": "ivan@school42.ru" }`.

### Resend the Confirmation Letter
* **Path**: `POST /api/auth/me/email/resend`
* **Cookies**: `session_id`
* **Behavior**: Issues a new code and link for `pending_email` and closes the previous ones, so an outdated letter cannot confirm an address the person has since changed. One letter per minute (`429 EMAIL_VERIFICATION_TOO_SOON` with `retry_after`); `400 NO_PENDING_EMAIL` when nothing is waiting; `503 SMTP_NOT_CONFIGURED` when the server cannot send mail.
* **Response (200 OK)**: `{ "pending_email": "ivan@school42.ru", "email_verification_sent": true }`.

### Cancel Email Confirmation
* **Path**: `POST /api/auth/me/email/cancel`
* **Cookies**: `session_id`
* **Behavior**: Drops `pending_email` and closes its codes; the confirmed address is untouched. Idempotent.
* **Response (200 OK)**: `{ "success": true }`.

### Password Reset Request
* **Path**: `POST /api/auth/password-reset/request`
* **Request Payload**:
  ```json
  {
    "email": "ivan@school42.ru",
    "lang": "ru"
  }
  ```
* **Behavior**: Returns `503` (`code: "SMTP_NOT_CONFIGURED"`) in production if SMTP is not configured. Otherwise, always returns a uniform `200 OK` message regardless of whether the email exists (preventing email enumeration). Only a **confirmed** address receives a code: an address that was never verified could belong to a stranger, and a code sent there would hand them the account. `lang` selects the email template (`ru` or `en`; anything else falls back to English).
* **Response (200 OK)**:
  ```json
  {
    "success": true,
    "message": "Если указанный адрес зарегистрирован, на него отправлен 6-значный код восстановления."
  }
  ```

### Password Reset Confirm
* **Path**: `POST /api/auth/password-reset/confirm`
* **Request Payload**:
  ```json
  {
    "email": "ivan@school42.ru",
    "code": "123456",
    "new_password": "NewSecurePassword456"
  }
  ```
* **Behavior**: Verifies 6-digit OTP SHA-256 hash & 15-minute expiry. Locks out the OTP after **5 failed attempts** (`429`, `code: "RESET_CODE_LOCKED"`). The prospective password must satisfy the same 10–128 character/new-password policy as registration (`PASSWORD_TOO_SHORT`, `PASSWORD_TOO_LONG`, `PASSWORD_TOO_WEAK`) before the email is looked up, so a weak-password error cannot be used for email enumeration. On success, updates the PBKDF2 password hash (600,000 iterations), marks the code as used, and atomically revokes all active sessions for the user.
* **Response (200 OK)**:
  ```json
  {
    "success": true,
    "message": "Пароль успешно обновлен. Все активные сессии завершены."
  }
  ```

---

## 2. Group (Classroom) Endpoints

### List My Classrooms
* **Path**: `GET /api/classrooms`
* **Response (200 OK)**:
  ```json
  [
    {
      "id": "cr_a1b2c3d4e5f60718",
      "name": "10 «А» класс",
      "description": "Встречи команды и общие дедлайны",
      "owner_id": "usr_902341ab12cd34ef",
      "owner_username": "ivan_petrov",
      "owner_display_name": "Иван Петров",
      "invite_code": "A7K9P2",
      "user_role": "owner",
      "is_closed": false,
      "max_members": 30,
      "member_count": 12,
      "chat_enabled": true,
      "members_can_create_events": false,
      "created_at": "2026-09-01T08:00:00.000Z"
    }
  ]
  ```

### Create Classroom
* **Path**: `POST /api/classrooms`
* **Request Payload**:
  ```json
  {
    "name": "10 «А» класс",
    "description": "Встречи команды и общие дедлайны"
  }
  ```
* **Response (201 Created)**: Classroom object with `user_role: "owner"`.

### Join Classroom by Invite Code
* **Path**: `POST /api/classrooms/join`
* **Request Payload**:
  ```json
  {
    "invite_code": "A7K9P2"
  }
  ```
* **Response (200 OK)**: Classroom object with `user_role: "member"` (or `403` with `CLASSROOM_CLOSED` / `CLASSROOM_FULL`, `404` with `CLASSROOM_NOT_FOUND`, `429` with `RATE_LIMITED`).

`invite_code` is present only in the payload of an owner or admin. For a plain
member the field is omitted entirely: the code is the key to the group, and a
member must not be able to hand it out (or leak it from a screenshot).

### Get Classroom Details
* **Path**: `GET /api/classrooms/:classroom_id`
* **Response (200 OK)**: Classroom object for enrolled members (`403` if non-member);
  `invite_code` appears only for `owner`/`admin` roles.

### Update Classroom Settings (Owner Only, Supports Partial Updates)
* **Path**: `PATCH /api/classrooms/:classroom_id`
* **Request Payload** (any subset of fields):
  ```json
  {
    "name": "10 «А» класс (профиль)",
    "description": "Обновленное описание группы",
    "is_closed": true,
    "max_members": 28,
    "chat_enabled": false,
    "members_can_create_events": true
  }
  ```
* **Response (200 OK)**: Updated classroom object (`403` if caller is `admin` or `member`).

### Delete Classroom (Owner Only)
* **Path**: `DELETE /api/classrooms/:classroom_id`
* **Response (200 OK)**:
  ```json
  {
    "success": true,
    "message": "Класс и все связанные записи удалены."
  }
  ```
* **Cascade**: every class-scoped row is removed by SQLite foreign keys — memberships, events and all event children (`event_recipients`, `event_rsvps`, `event_reminder_deliveries`, `event_cancellations`), messages and their reactions, `chat_read_state`, `class_chat_mutes` and `class_board_items`. User-scoped data (direct messages, push subscriptions, calendar feed tokens, sessions) survives: deleting a classroom is not account deletion.
* **ICS caveat**: a deleted classroom does not emit `STATUS:CANCELLED` for its events; its cancellation tombstones are deleted with the class. An existing feed URL returns `404` once the user has no remaining classrooms, and calendar clients may keep already-downloaded events until they discard the subscription. Cancel events individually before disbanding a group if subscribers need an explicit cancellation.

---

## 3. Classroom Members Endpoints

### List Members
* **Path**: `GET /api/classrooms/:classroom_id/members`
* **Response (200 OK)**: Array of `{ id, user_id, username, display_name, avatar_url, role, last_seen_at, created_at, bio, birthday }`. `username` is the login handle used by "Add member"; `display_name` is the name the roster shows. `last_seen_at` drives the online dot; clients treat the last 90 seconds as online. `birthday` is `"MM-DD"` when the person allowed it and the profile has a date, otherwise `null`; the birth year and the private `birth_date` are never returned.

### Birthday Occurrences
* **Path**: `GET /api/classrooms/:classroom_id/birthdays?from=YYYY-MM-DD&to=YYYY-MM-DD`
* **Permissions**: any member of the group.
* **Behavior**: returns virtual annual occurrences for visible birthdays, sorted by date and name. The default range is the current UTC month; the maximum span is 370 days. Feb 29 falls back to Feb 28 in non-leap years. Nothing is stored per year.
* **Response (200 OK)**:
  ```json
  [
    {
      "user_id": "usr_902341ab12cd34ef",
      "display_name": "Иван Петров",
      "username": "ivan_petrov",
      "avatar_url": "/api/auth/avatar/usr_902341ab12cd34ef/1",
      "date_at": "2027-02-28",
      "month_day": "02-29"
    }
  ]
  ```
* **Errors**: `400 INVALID_DATE_RANGE`, `400 DATE_RANGE_TOO_LARGE`, `403 NOT_A_MEMBER`.

### Add Member by Username (Owner / Admin)
* **Path**: `POST /api/classrooms/:classroom_id/members`
* **Permissions**: `owner` can add `member` or `admin`; `admin` can only add `member`. Respects `max_members`.
* **Request Payload**:
  ```json
  {
    "username": "maria_sidorova",
    "role": "member"
  }
  ```
* **Response (201 Created)**: Created membership object.

### Update Member Role (Owner Only)
* **Path**: `PATCH /api/classrooms/:classroom_id/members/:member_id`
* **Request Payload**:
  ```json
  {
    "role": "admin"
  }
  ```
* **Response (200 OK)**: Updated membership object.

### Remove Member / Leave Classroom
* **Path**: `DELETE /api/classrooms/:classroom_id/members/:member_id`
* **Permissions**: Non-owner self-leave allowed; `owner` can remove `admin`/`member`; `admin` can remove `member`. `owner` cannot be removed (`400`, `OWNER_IMMUTABLE`).

### Owner Denylist
* **Paths**: `GET /api/classrooms/:classroom_id/bans`, `POST /api/classrooms/:classroom_id/bans`, `DELETE /api/classrooms/:classroom_id/bans/:user_id`.
* **Permissions**: group owner only (`403 FORBIDDEN_OWNER_ONLY` for admins and members).
* **Behavior**: a ban survives the membership row. `POST` accepts `{ "username": "maria_sidorova" }` (a leading `@` is accepted); it removes the current membership and its group-scoped RSVP/read/mute state, or stores the ban in advance for a non-member. Every join path checks the denylist: `POST /api/classrooms/join` and `POST /api/classrooms/:classroom_id/members` both return `403 CLASSROOM_BANNED`. Unbanning restores the invite-code path. The owner cannot ban themselves (`400 OWNER_IMMUTABLE`); unbanning an absent row returns `404 BAN_NOT_FOUND`.
* **Response (200 OK)**: ban objects `{ user_id, username, display_name, avatar_url, created_at }`.

---

## 4. Classroom Chat Endpoints

Chat is tied to one classroom and is available to all of its members. Every request goes through the same classroom membership guard. A disabled chat returns `403 CHAT_DISABLED` for reading and writing; the history stays in SQLite.

| Method | Path | Rights | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/classrooms/:id/chat/messages?before=&after=&limit=50` | member | History/new messages, cursor pagination |
| `POST` | `/api/classrooms/:id/chat/messages` | member | Send `{ "body": "...", "image"?: "data:image/..." }`; text may be empty only with an image |
| `GET` | `/api/classrooms/:id/chat/messages/:message_id/image?download=1` | member | Private PNG/JPEG bytes while the 7-day retention window is open |
| `GET` | `/api/classrooms/:id/chat/summary` | member | Unread count and `chat_enabled` |
| `POST` | `/api/classrooms/:id/chat/read` | member | Mark read (`{ "last_read_at": "..." }` optional) |
| `PATCH` | `/api/classrooms/:id/chat` | owner/admin | `{ "enabled": false }` to disable or enable chat |
| `GET` | `/api/classrooms/:id/chat/mutes` | member | `{ muted_user_ids }` for this user |
| `PATCH` | `/api/classrooms/:id/chat/mutes/:user_id` | member | `{ "muted": true }` — reversible per-sender mute |
| `PUT` | `/api/classrooms/:id/chat/messages/:message_id/reaction` | member | `{ "reaction": "like" }` — set/replace my reaction |
| `DELETE` | `/api/classrooms/:id/chat/messages/:message_id/reaction` | member | Remove my reaction |

`GET .../messages` returns `{ messages, chat_enabled, has_more, next_after, next_before }`. Each message includes `sender_username`, `sender_display_name`, `sender_avatar_url`, `reactions` and `read_by`; render `sender_display_name` (the server already falls back to the handle). Photo messages add `image_url`, `image_width`, `image_height`, `image_expires_at` and `image_expired`.

**Photos**: the optional `image` is a base64 PNG/JPEG data URL (client resizes to at most 1600 px; server accepts up to 2 MB and re-detects magic bytes). `image_expires_at` is exactly seven days after sending. Expired images return `410 IMAGE_EXPIRED`; the hourly cleanup deletes the bytes and the message keeps `image_expired: true` with `image_url: null`. The download query adds `Content-Disposition: attachment`. The upload route alone accepts up to 6 MB of JSON; all other chat calls stay under 256 KB. `after` and `before` are opaque message IDs; only one may be sent at a time.

**Reactions** use exactly six codes: `like`, `heart`, `laugh`, `wow`, `sad`, `party`. One row per user/message: repeating the same code removes it, a different code replaces it. A reaction response is `{ message_id, reactions }`, where each summary is `{ reaction, count, me, users: [{ user_id, display_name, avatar_url }] }` (`users` is capped at 12; `count` is exact). Invalid codes return `400 INVALID_REACTION`; messages from another classroom return `404 MESSAGE_NOT_FOUND`; disabled chat returns `403 CHAT_DISABLED`.

**Read receipts** are attached only to the caller's own messages (`read_by: [{ user_id, display_name, avatar_url, read_at }]`). The sender sees who has read the message; nobody else can enumerate readers. Group receipts are derived from `chat_read_state.last_read_at >= message.created_at` and are bounded by current membership.

---

## 4a. Daily Schedule Photo Endpoints

One optional photo per weekday, shown in the calendar day bubble. Any member reads it; only `owner`/`admin` uploads or deletes. The file is removed at `00:00Z` of the following day.

| Method | Path | Rights | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/classrooms/:id/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD` | member | Unexpired images, ordered by date |
| `POST` | `/api/classrooms/:id/schedule` | owner/admin | `{ "date_at": "YYYY-MM-DD", "image": "data:image/..." }`; replaces that date |
| `GET` | `/api/classrooms/:id/schedule/:schedule_id/image?download=1` | member | Private image bytes, 404 after expiry |
| `DELETE` | `/api/classrooms/:id/schedule/:schedule_id` | owner/admin | Delete the photo and its file |

The image is PNG/JPEG up to 3 MB decoded, stored under `data/uploads/schedule`, and returned with `id`, `date_at`, `image_url`, `expires_at`, `created_at` and uploader display data. Dates in the past return `400 DATE_IN_PAST`; malformed dates return `400 INVALID_DATE`; a non-admin upload returns `403 FORBIDDEN`.

---

## 5. Direct Message Endpoints

Private one-to-one messages between people who share at least one group. Sending requires a shared group; reading also works for history after leaving the group. The sender/recipient pair is enforced in every SQL query, so a third user cannot request somebody else's thread. Message bodies are plain text, 1–2000 characters.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/dm/conversations` | authenticated | Contacts from shared classrooms + existing threads, last message and unread count |
| `GET` | `/api/dm/summary` | authenticated | Total unread direct messages (header badge) |
| `GET` | `/api/dm/:user_id/messages?before=&after=&limit=50` | shared classroom or existing history | Thread history, cursor pagination |
| `POST` | `/api/dm/:user_id/messages` | shared classroom | Send `{ "body": "..." }` (1–2000 chars) |
| `POST` | `/api/dm/:user_id/read` | shared classroom or existing history | Mark read (`{ "last_read_at": "..." }` optional) |
| `PATCH` | `/api/dm/:user_id/preferences` | shared classroom or existing history | `{ "muted"?: boolean, "blocked"?: boolean }` — independent flags; blocking stops sending both ways |
| `PUT` | `/api/dm/:user_id/messages/:message_id/reaction` | shared classroom or existing history | `{ "reaction": "heart" }` |
| `DELETE` | `/api/dm/:user_id/messages/:message_id/reaction` | shared classroom or existing history | Remove my reaction |

`GET .../messages` returns `{ peer, messages, has_more, next_after, next_before }`. `peer` and conversation rows include `username` (login handle) plus `display_name` (visible name) and `last_seen_at`, and messages include `sender_display_name`, `reactions` and `read_by` (a single peer receipt on the caller's own messages). `peer` also includes `muted`, `blocked` and `blocked_by_peer`. `after` and `before` are opaque message IDs; only one may be sent at a time. Attempts to message yourself return `400 SELF_MESSAGE`, strangers return `403 DM_FORBIDDEN`, blocked conversations return `403 DM_BLOCKED`, and unknown users return `404 PEER_NOT_FOUND`. Direct messages use the same per-user chat rate limit as the classroom chat.

---

## 6. Classroom Events Endpoints

### List Events (Sorted Chronologically in SQL by `starts_at`)
* **Path**: `GET /api/classrooms/:classroom_id/events`
* **Optional Query Parameters**:
  * `from`: ISO-8601 UTC timestamp — returns events overlapping `[from, ...]` (`ends_at >= from`).
  * `to`: ISO-8601 UTC timestamp — returns events overlapping `[..., to]` (`starts_at <= to`).
* **Response (200 OK)**: Array of event objects in UTC ISO-8601 format. Events expose `creator_username` (handle) and `creator_display_name` (name to show).

### Create Event (Owner / Admin, or Member when allowed)
* **Path**: `POST /api/classrooms/:classroom_id/events`
* **Request Payload**:
  ```json
  {
    "title": "Планирование спринта",
    "description": "Повторить параграфы 4–7",
    "starts_at": "2026-10-15T03:00:00.000Z",
    "ends_at": "2026-10-15T04:00:00.000Z",
    "color": "blue",
    "event_type": "meeting",
    "audience": "subgroup",
    "recipient_ids": ["usr_..."],
    "reminder_minutes": 60,
    "reminder_channels": ["push", "email"],
    "recurrence": {
      "until": "2026-12-28",
      "weekdays": [1, 3],
      "timezone": "Europe/Tallinn"
    }
  }
  ```
* **Response (201 Created)**: Created event object with `creator_username`, `creator_display_name`, `recipient_ids`, `going_count`, `not_going_count` and `my_rsvp` (`400` if `ends_at <= starts_at` or title `< 2` chars). Members may create events only when the owner sets `members_can_create_events: true`; editing and deleting events always stay owner/admin-only.
* **Color**: optional `color` is one of `zinc`, `blue`, `emerald`, `amber`, `rose`, `violet`; omitted or `null` takes the default colour of the event type. Invalid values return `400 INVALID_EVENT_COLOR`.
* **Type**: `event_type` is `general` (default, `zinc`), `test` (`rose`), `deadline` (`amber`) or `meeting` (`blue`). Invalid values return `400 INVALID_EVENT_TYPE`.
* **Audience**: `audience` is `class` (default) or `subgroup`; a subgroup needs 1–500 `recipient_ids` of current members. Invalid values or unknown members return `400 INVALID_EVENT_RECIPIENTS`. Members only see subgroup events addressed to them; owner/admin see all.
* **Reminders**: `reminder_minutes` is `1…10080`, `null`/`0` disables reminders; `reminder_channels` is a non-empty subset of `push` and `email` while a reminder is enabled. Errors: `400 INVALID_REMINDER`, `400 INVALID_REMINDER_CHANNELS`.
* **Time**: datetimes are stored as UTC ISO-8601 and rendered in the browser's local timezone.
* **Weekly series**: optional `recurrence` materialises one row per selected weekday from the first
  event through `until` (inclusive). `weekdays` uses ISO numbers (1 = Monday … 7 = Sunday) and
  `timezone` is an IANA zone; the wall-clock time stays the same across DST. A series is limited to
  190 days and 200 occurrences (`400 RECURRENCE_TOO_LONG` / `INVALID_RECURRENCE`). The response adds
  `series_id` and `series_count`; each row keeps its own id, RSVP, reminder and ICS UID. Only one
  notification is sent for the whole series. Editing or deleting one occurrence affects only that
  row; `DELETE …?scope=series` cancels the whole series and returns `{ "deleted": N }`.

### Get Event Details
* **Path**: `GET /api/classrooms/:classroom_id/events/:event_id`

### Update Event (Owner / Admin Only, Supports Partial Updates)
* **Path**: `PATCH /api/classrooms/:classroom_id/events/:event_id`

### Delete Event (Owner / Admin Only)
* **Path**: `DELETE /api/classrooms/:classroom_id/events/:event_id[?scope=series]`
* **Behavior**: with `scope=series` every row carrying the same `series_id` is tombstoned and removed
  (one cancellation notification, `{ "deleted": N }`). Otherwise writes a cancellation row (`event_cancellations`, kept 180 days for ICS), notifies members with `kind: "event"` and removes the event. The ICS feed publishes the same UID with `STATUS:CANCELLED`.

### RSVP Event (Any Member Who Can See It)
* **Path**: `PUT /api/classrooms/:classroom_id/events/:event_id/rsvp`
* **Body**: `{"status": "going" | "not_going" | null}` (`null` retracts the answer).
* **Response (200 OK)**: `{ recipient_ids, going_count, not_going_count, my_rsvp }`. Unknown/invalid status → `400 INVALID_RSVP`; invisible subgroup event → `404 EVENT_NOT_FOUND`.

### Calendar Feed (Secret ICS Subscription)
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/calendar/feed` | current token or `{ token: null, path: null, url: null }` |
| `POST` | `/api/calendar/feed` | create a token (201); repeated calls return/keep the current one |
| `POST` | `/api/calendar/feed/rotate` | revoke the old URL and issue a new token |
| `DELETE` | `/api/calendar/feed` | delete the subscription (204) |
| `GET` | `/ics/:token.ics` | public read-only ICS; no cookies, `Cache-Control: no-store` |
| `GET` | `/ics/:token.ics?download=1` | same body with `Content-Disposition: attachment` (one-tap file download) |

The feed contains events from all classrooms the token owner belongs to plus the owner's private events (`UID:personal-<id>@interactive-calendar`, `CATEGORIES:Personal`), using stable `UID:event-<id>@interactive-calendar`, `SEQUENCE` from `events.sequence`, UTC timestamps, and `STATUS:CANCELLED` for recent deletions. Visible co-members' birthdays are added as all-day events (`UID:birthday-<user_id>@interactive-calendar`, `SUMMARY:🎂 Name`) with `RRULE:FREQ=YEARLY`; only day and month are used, and hiding the birthday removes the series. An unknown token, or an owner with neither classrooms nor private events, returns `404`.

`?download=1` (or `?download=true`) keeps the secret token semantics but marks the response as an attachment, so Android/desktop save `interactive-calendar.ics` instead of rendering it; `download` is never cached and the plain URL remains inline for subscription clients. The browser still needs a user gesture (the "Download .ics" button) before a download starts.

The SPA builds the Google Calendar subscription link as `https://calendar.google.com/calendar/render?cid=` + URL-encoded `webcal://…` of the token URL. Google Calendar shows its own confirmation dialog; no file download or manual import is required. Updates are polled by Google, typically within 24 hours. For a single event, the details dialog builds an instant `action=TEMPLATE` URL with UTC `dates=YYYYMMDDTHHMMSSZ/…`, `text` and optional `details`; this needs no subscription and opens the event pre-filled.

---

## 6a. Personal Calendar Endpoints (`/api/my`)

The personal calendar is the landing screen. It is a **projection**, not a copy: events keep their
classroom owner and audience, and each person's own data lives in separate tables. A personal event
is never written into a classroom and never visible to group members.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/my/events?from=&to=` | every visible item in the window: class events addressed to me, my private events and imported occurrences, each with `hidden`, `pinned`, `note`, `my_rsvp` |
| `GET` | `/api/my/items/:item_type/:item_id` | one item for a deep link (`item_type` = `class`, `personal`, `external`) |
| `POST` | `/api/my/events` | create a private event (`title`, `starts_at`, `ends_at`, optional `description`, `location`, `all_day`, `timezone`, `color`, `reminder_minutes`; a reminder is a push, `1…10080` minutes before the start) |
| `PATCH` | `/api/my/events/:id` | partial update of a private event |
| `DELETE` | `/api/my/events/:id` | delete a private event (its overlay row is removed too); `?scope=series` removes every year of a repeated celebration and answers `{ success, deleted }` |
| `PATCH` | `/api/my/state/:item_type/:item_id` | per-user overlay: `{ "hidden"?: boolean, "pinned"?: boolean, "note"?: string \| null }` |
| `GET` | `/api/my/sources` | subscriptions with `event_count`, `last_synced_at`, `last_sync_status`, `last_error` |
| `POST` | `/api/my/sources` | subscribe to a secret `.ics` URL; syncs immediately and auto-refreshes every 30 min |
| `PATCH` | `/api/my/sources/:id` | rename, recolour or disable a subscription |
| `POST` | `/api/my/sources/:id/sync` | force a refresh (6 / minute per account); `502` keeps the previous occurrences and records the error code |
| `DELETE` | `/api/my/sources/:id` | remove the subscription together with its occurrences and overlay rows |

* **Window**: `from`/`to` are ISO-8601. Omitted values default to `now − 7 days … now + 45 days`; the
  span is capped at 400 days (`400 INVALID_DATE_RANGE`).
* **Audience**: a member sees class-wide events plus events where they are a recipient. The author of
  a subgroup event always keeps it. Owner/admin overlays are still personal — hiding an event for
  oneself never changes the audience or another person's view.
* **Privacy**: private events and notes are scoped by `user_id` at the SQL level. A foreign item id
  returns `404 ITEM_NOT_FOUND`, never `403`, so the existence of somebody else's record is not leaked.
* **Import**: only `https://` URLs on port 443 are accepted. Localhost, `.local`, `.internal`, private,
  loopback, link-local, CGNAT and reserved addresses are rejected at validation **and** again at DNS
  resolution time. Redirects are re-validated (max 3), the body is capped at 5 MB and the request
  times out after 12 s. Imported items are read-only (`editable: false`, `can_rsvp: false`) but still
  accept hide/pin/note.
* **Notifications**: reminders are skipped for an event the person hid or answered «не приду»; event
  pushes open `#/my?event=<id>` instead of a classroom screen. Personal events have their own push
  reminder pass and their own `personal_reminder_deliveries` ledger, so a restart cannot double-send and
  a personal id never collides with a classroom event id.

## 6b. Telegram Digest Endpoints (`/api/telegram`)

Telegram is an optional personal convenience, not an official school notification channel. The bot
only mirrors items the linked user can already see; private notes and other people's subgroup events
never leave the database. If `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` or
`TELEGRAM_WEBHOOK_SECRET` is missing, the UI says the bot is not configured and linking returns
`503 TELEGRAM_NOT_CONFIGURED`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/telegram/link` | `configured`, `bot_username`, `linked`, `chat_username`, `digest_mode`, `digest_time`, `timezone` |
| `POST` | `/api/telegram/link-code` | one-time code (10 min) plus `t.me/<bot>?start=<code>` deep link |
| `PATCH` | `/api/telegram/link` | `{ digest_mode: "off" \| "personal" \| "groups", digest_time: "HH:MM", timezone }` |
| `DELETE` | `/api/telegram/link` | unlink this chat immediately |
| `POST` | `/api/telegram/webhook` | Telegram update; requires `X-Telegram-Bot-Api-Secret-Token` |

* **Linking**: the user opens the deep link and presses Start; `/start <code>` consumes the code inside
  one transaction and stores the `chat_id`. A chat belongs to one account: re-linking replaces the old
  binding. `/stop` unlinks from inside Telegram.
* **Digest**: deterministic text for **tomorrow** in the user's timezone; `personal` includes class,
  private and imported items, `groups` groups class events by classroom. The scheduler sends at most
  once per local day (`last_digest_on` is written only after Telegram accepts the message), with at most
  200 chats per pass.
* **Commands**: `/today`, `/tomorrow`, `/day 2026-02-03` (also `03.02.2026`), `/week` (seven local days
  from today), `/classes`, `/class <name>`, `/conflicts` and `/conflicts week` (or a date). `/today`,
  `/tomorrow`, `/day` and `/week` use the link's `digest_mode`; `/conflicts` always covers the whole
  personal calendar, because a private appointment can collide with a class even in `groups` mode.
  `/classes` and `/class` only ever read classrooms where the linked account is a member; invite codes
  and rosters are not included.
* **Privacy**: messages contain title/time/group only — no descriptions, notes, links or other members'
  names. Unlinking deletes the `chat_id` row; account deletion cascades.

---

## 7. Class Store (Shared Board) Endpoints

The store is a per-classroom set of cards, independent from the calendar and the chat. Any member may read it and create cards; a card may be edited, moved, pinned or deleted by its author, the classroom `owner` or an `admin`. `kind` is `note`, `date` or `event`; `date`/`event` require `date_at` in the calendar-date format `YYYY-MM-DD`, while a note stores `null`.

### List Cards
* **Path**: `GET /api/classrooms/:classroom_id/board`
* **Response (200 OK)**: array of cards ordered by `pinned DESC`, then dated cards by `date_at ASC`, then undated cards by `updated_at DESC`. Every card includes `creator_username` and `creator_display_name`.
* **Errors**: `401` unauthenticated; `403 NOT_A_MEMBER`; `404 CLASSROOM_NOT_FOUND`.

### Create Card
* **Path**: `POST /api/classrooms/:classroom_id/board`
* **Request Payload**:
  ```json
  {
    "kind": "date",
    "title": "Зачёт по физике",
    "body": "Аудитория 302, взять калькулятор",
    "date_at": "2026-12-01",
    "color": "amber",
    "pinned": false,
    "x": 40,
    "y": 50,
    "z": 3
  }
  ```
* **Response (201 Created)**: the created card.
* **Limits**: title 2–140 chars; body ≤ 3000; at most 200 cards per classroom (`400 BOARD_FULL`); `x`/`y` are integers 0–5000 and `z` is an integer 1–100000 (`400 INVALID_BOARD_POSITION`). Omitted coordinates receive a free default slot on the board.
* **Validation**: unknown fields → `400 UNKNOWN_FIELD`; invalid kind → `INVALID_BOARD_KIND`; impossible/missing date → `INVALID_BOARD_DATE`; unknown colour → `INVALID_BOARD_COLOR`; bad title/body/pinned → `INVALID_BOARD_ITEM`.
* **Colours**: `zinc`, `blue`, `emerald`, `amber`, `rose`, `violet`; the default follows the kind (`note` → zinc, `date` → amber, `event` → blue).

### Update Card (Partial)
* **Path**: `PATCH /api/classrooms/:classroom_id/board/:item_id`
* **Body**: any subset of `kind`, `title`, `body`, `date_at`, `color`, `pinned`, `x`, `y`, `z`.
* **Behaviour**: omitted fields are preserved; `body: null` clears the description; switching to `note` clears `date_at`; switching to `date`/`event` requires a date. An empty body returns `400 NO_CHANGES`.
* **Permissions**: `403 FORBIDDEN` when a regular member edits someone else's card. Moving a card to a new `x`/`y` is the drag-and-drop persistence path; `z` is still accepted for compatibility, while the SPA uses the layer endpoint below so “bring to front” and up/down moves keep layers unique.
* **Errors**: `404 BOARD_ITEM_NOT_FOUND`; validation codes as above.

### Move Card Layer / Bring to Front
* **Path**: `POST /api/classrooms/:classroom_id/board/:item_id/layer`
* **Body**: `{ "direction": "up" | "down" | "front" }`.
* **Response (200 OK)**: the full card list in display order, with each card's renumbered `z`. The server renumbers every card's `z` to `1…N` in one transaction, so layers stay unique and deterministic no matter how many drags came before. `front` moves the card to the top, `up` swaps it with the card directly above, `down` with the card directly below; a no-op still returns the current list without changing timestamps.
* **Permissions**: same author-or-admin rule; `403 FORBIDDEN`. Invalid direction → `400 INVALID_BOARD_LAYER`; unknown body fields → `UNKNOWN_FIELD`.
* Direct `PATCH` with a raw `z` remains available for API clients, but the SPA always uses this endpoint so card authors never need to renumber other people's rows themselves.

### Delete Card
* **Path**: `DELETE /api/classrooms/:classroom_id/board/:item_id`
* **Response (200 OK)**: `{ "success": true, "message": "Карточка удалена." }`.
* **Permissions**: same author-or-admin rule; `404 BOARD_ITEM_NOT_FOUND` / `403 FORBIDDEN`.

All board mutations are rate-limited to 90 requests per minute per authenticated user. Deleting a classroom cascades to its cards via the SQLite foreign key.

---

## 8. Push Notification Endpoints

Web Push is optional and self-contained: the server stores browser subscriptions in SQLite, signs requests with VAPID, and sends `POST`s only to known push services. It needs HTTPS (or `localhost`) and the service worker at `/sw.js`.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/push/public-key` | authenticated | `{ public_key }` VAPID application server key |
| `POST` | `/api/push/subscribe` | authenticated | `{ endpoint, keys: { p256dh, auth } }` — upsert this browser |
| `DELETE` | `/api/push/subscribe` | authenticated | `{ endpoint }` — remove this browser |
| `POST` | `/api/push/test` | authenticated | Send a test notification to my subscriptions (3/min) |

* `endpoint` must be `https` on a known push host (`fcm.googleapis.com`, `*.push.apple.com`, `*.notify.windows.com`, `*.push.services.mozilla.com`). Anything else returns `400 INVALID_SUBSCRIPTION`; this is an SSRF guard, not a formatting preference.
* A user may keep up to 20 devices; older subscriptions are pruned. `404`/`410` responses from the push service remove dead subscriptions automatically.
* VAPID keys come from `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`. If absent, the server generates them once and stores them in `app_settings`; keep the database or set the env vars to survive a reset.
* Notifications are sent for new group messages (excluding the sender and per-sender mutes) and direct messages (excluding muted/blocked peers). They include a title, body, tag and a `#/classroom/<id>/calendar` URL. The service worker displays them with sound (`silent: false`) and posts the payload to any open tab, which shows the floating notification window.

---

## 9. Health & Error Format

* `GET /api/health` (alias `/health`) -> `{ "status": "healthy", "timestamp": "..." }` (`Cache-Control: no-store`)
* `GET /api/health/db` (alias `/health/db`) -> `{ "status": "healthy", "database": "sqlite", "connection": "ok", "schema_version": 19 }` (used by Docker healthcheck and `install.sh`)
* `GET /security.txt` and `GET /.well-known/security.txt` -> RFC 9116 contact (`text/plain`, `Cache-Control: public, max-age=3600`), never the SPA fallback.
* Malformed JSON returns `400 INVALID_JSON`; bodies above `256kb` return `413 PAYLOAD_TOO_LARGE`; profile/key-date and normal chat routes keep this small limit, while photo uploads (`chat/messages` and `schedule` POST) accept up to `6mb` JSON and Nginx caps bodies at `8M`:
  ```json
  { "code": "PAYLOAD_TOO_LARGE", "detail": "Размер запроса превышает допустимый предел." }
  ```
* Cross-origin API requests return `403 CORS_REJECTED`; cross-origin CSRF fallbacks return `403 CSRF_REJECTED`.
* All `4xx` / `5xx` errors return structured JSON with a machine-readable `code` (translated by the SPA from RU/EN messages; other UI languages fall back to English) and a human-readable `detail`:
  ```json
  {
    "detail": "Достигнут максимальный лимит участников в классе (30).",
    "code": "CLASSROOM_FULL",
    "max_members": 30
  }
  ```
