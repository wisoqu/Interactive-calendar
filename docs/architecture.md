# System Architecture - Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

This document describes the architecture of the Interactive Calendar full-stack web application.

## 1. Unified Full-Stack Architecture

The project is built around a lightweight, single-runtime modular TypeScript stack designed to run reliably on low-cost VPS instances (512 MB – 1 GB RAM) without external database servers:

```
┌─────────────────────────────────────────────────────────────┐
│                Browser (React 19 SPA, strict TS)            │
│  AuthPage · HomePage · CalendarPage · StorePage · Members ·  │
│  Settings · board cards/list/board (class shared store)      │
│  calendar/* Views · AuthContext · ThemeLanguageContext      │
│  LanguagePicker (7 languages, RTL) · ChatPanel · ClockPicker│
│  URL Hash Routing (#/home, #/classroom/:id/:tab)            │
└──────────────────────────────┬──────────────────────────────┘
                               │ JSON over HTTP(S) + HttpOnly SameSite=Strict Cookie
                               ▼
┌─────────────────────────────────────────────────────────────┐
│           Node.js 24+ + Express 5 (server.ts + server/)       │
│  • Security Headers incl. HSTS + same-origin API policy     │
│  • Account/IP Sliding-Window Limits + Failed-Login Lockout  │
│  • HttpOnly Cookie Sessions + Hourly Expired-Record Cleanup │
│  • Async PBKDF2-SHA256 Password Hashing (server/crypto.ts)  │
│  • Classroom-Scoped RBAC (Owner / Admin / Member)           │
│  • Nodemailer SMTP Service with Timeouts (server/mailer.ts) │
│  • Static Asset Serving (dist/) / Dynamic Vite in Dev Only  │
└──────────────────────────────┬──────────────────────────────┘
                               │ Synchronous Prepared SQL (WAL + FK CASCADE)
                               ▼
┌─────────────────────────────────────────────────────────────┐
│            Embedded SQLite Database (better-sqlite3)        │
│  users · classrooms · members · events · sessions · codes   │
│  messages · chat_read_state · direct_messages · DM read     │
│  state · DM preferences · class_chat_mutes · class_board_   │
│  items · event_reminders · ICS tokens · push subscriptions  │
│  key dates · expiring photos · birthday_notifications       │
│                    schema_migrations (v19)                   │
│        Persisted in ./data/calendar_db.sqlite + avatars/    │
└─────────────────────────────────────────────────────────────┘
```

In production the application container listens on `PORT` (3000 by default) and is published on `BIND_HOST:PUBLIC_PORT` (`127.0.0.1:3000` by default) and exposed to the internet by **Nginx** on ports 80/443. In direct-HTTP mode `BIND_HOST=0.0.0.0` and `PUBLIC_PORT` can be 80 or any custom port; Docker maps it to the non-root container port. Nginx terminates TLS and forwards `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`; the Node process trusts those headers only when `TRUST_PROXY=1` (set by `install.sh` for the HTTPS profile, `0` for direct `IP:PUBLIC_PORT` access).

## 2. Module Responsibilities

1. **Presentation Layer (`/src`)**
   * `src/api/client.ts`: Strictly typed `fetch` wrapper with `credentials: "include"`, `AbortSignal` support, and structured `ApiError` (`status`, `code`, `meta`).
   * `src/utils/errorMessages.ts`: Maps backend error `code` values, HTTP status codes, and offline errors into clean Russian and English messages.
   * `src/utils/calendarDate.ts`: Pure date/time helpers for multi-day event overlap detection, dynamic week grid hour expansion, month/week grid generation, and conflict detection.
   * `src/utils/eventColors.ts`: Static six-colour palette (graphite, blue, green, amber, rose, violet) shared by the editor, month/week grids, list, event card and store cards. Colour is presentation-only and validated again by the API.
   * `src/utils/board.ts`: Pure store logic — pinned/dated sort order, kind filters, `YYYY-MM-DD` formatting without timezone drift, date tone (today/past/future), drag bounds (`clampBoardPosition`) and card-size constants.
   * `src/components/board/BoardItemEditor.tsx`: modal editor for store cards (kind, title, body, date, colour, pin); `src/pages/StorePage.tsx` renders the filterable list and the dotted drag-and-drop board with stacked layers, author/admin controls and a 200-card ceiling.
   * `src/components/calendar/*`: Modular calendar subcomponents (`MonthGridView`, `WeekGridView`, `EventListView`, `EventEditorModal`, `EventViewModal`, `AnalogClockPicker`) plus shared `ConfirmModal` and `NoticeModal`. `AnalogClockPicker` provides draggable hour/minute hands, hour/minute modes and a numeric fallback; Russian uses a 24-hour dial without AM/PM, while the other six languages use a 12-hour dial with an AM/PM switch. Its geometry (including `angleToHour24` / `hourToAngle24`) lives in `src/utils/clock.ts`.
   * `src/i18n/*`: Seven dictionaries (Russian, English, Korean, Japanese, Chinese, French, Arabic), 609 keys each, the language catalogue in `languages.ts`, and `resolveLanguage()` for safe fallback. Arabic switches the document to `dir="rtl"`.
   * `src/store/AuthContext.tsx`: Restores active user session via `GET /api/auth/me`, deduplicates concurrent classroom refreshes, and preserves sessions on transient network blips.
   * `src/store/ThemeLanguageContext.tsx`: Manages the selected language (`<html lang>`, `<html dir>`, date formatting), Light/Dark theme state, and persistence in `localStorage`. All seven languages are first-class; there is no RU↔EN toggle.
   * `src/components/LanguagePicker.tsx`: Accessible popup listing all seven languages — changing the language opens a dialog rather than flipping a binary switch.
   * `src/App.tsx`: Synchronizes application views with URL hash navigation (`#/my` for the personal calendar, `#/groups`, `#/classroom/:id/:tab`, tabs `calendar|store|members|settings`) for Back/Forward and reload support; hosts the account modal and chat drawer. The primary strip keeps «Мой календарь» and «Группы» visible above classroom tabs, and the classroom tabs render only on classroom screens.
   * `src/pages/MyCalendarPage.tsx`, `src/components/calendar/{DayTimeline,WeekTimeline,CalendarItemSheet,PersonalEventEditor,CalendarSourcesCard}.tsx`: the personal calendar. Day view is an hour grid with side-by-side lanes for overlaps, a live «now» line, a floating add button on touch screens and tap-to-create only for a fine pointer. Week view keeps seven 132 px columns that snap-scroll on a phone and fold extras into «+N». The sheet exposes RSVP, pin/hide, a private note and a reminder selector; the sources card adds a secret `.ics` link, sync state and the expandable Google/Yandex/Outlook instructions.
   * `src/utils/myCalendar.ts`: pure local-time helpers for the personal screen — `localDayKey`, day/week arithmetic, `itemOverlapsDay` (UTC date parts for all-day items), `hourRangeForDay` (07:00–22:00 by default), source filters, `sortForDay` (pinned first), `findConflicts`, `formatTimeRange`, `nextItem`. `src/utils/weekLayout.ts` is generic over the item type so class events and personal items share the same lane geometry.
   * `src/components/AccountModal.tsx`, `AvatarCropModal.tsx`, `ChatPanel.tsx`, `Avatar.tsx`: profile editing with an in-browser crop/zoom dialog, group chat plus private messages with polling, per-sender mutes and reversible DM block/mute, and avatar rendering with an initials fallback. `ChatPanel` keeps a bounded message window (400) and aborts in-flight requests when the thread changes.
   * `src/components/{PresenceDot,NotificationWindow}.tsx` and `src/components/chat/*`: online/last-seen labels, the drag/resize/minimise/hide notification panel, the six-reaction picker and sender-only read receipts. `src/utils/{weekLayout,reactions,presence,push}.ts` hold the pure geometry, optimistic reaction merge, presence windows and service-worker/VAPID client logic.
   * `public/sw.js` + `public/manifest.webmanifest`: dependency-free service worker for Web Push, system notifications only when no tab is visible, and a standalone installable manifest with 192/512 px icons.

2. **Application & API Layer (`/server.ts` + `/server/*`)**
   * `server.ts`: Slim composition root exposing `createServerApp()`, dynamically loading Vite only in development mode, handling JSON 404/413/400 for API routes, running hourly cleanup of expired sessions/OTPs, executing graceful `SIGTERM`/`SIGINT` shutdown, and honoring `PORT`, `LISTEN_HOST` and `TRUST_PROXY`.
   * `server/crypto.ts`: Async `crypto.pbkdf2` hashing/verification with `timingSafeEqual`, SHA-256 OTP hashing, and cryptographically random ID/token generators.
   * `server/db.ts`: SQLite initialization (`WAL`, `busy_timeout`, `foreign_keys = ON`, `ON DELETE CASCADE`, `CHECK` role constraint on new databases, case-insensitive unique indexes), versioned migrations via `server/migrations.ts`, and expired record cleanup.
   * `server/migrations.ts`: ordered, transactional schema migrations recorded in `schema_migrations`; current version is exposed by `GET /api/health/db`.
   * `server/validation.ts`: explicit request-field allowlists; unknown fields return `400 UNKNOWN_FIELD`.
   * `server/registration.ts`: `open` / `invite` / `closed` registration policy; unknown mode or missing invite code fails closed.
   * `server/avatar.ts`: PNG/JPEG magic-byte and dimension validation for uploaded avatars.
   * `server/middleware.ts`: Security headers (HSTS on HTTPS, production CSP, COOP/CORP), same-origin `Origin`/`Referer` policy for all API routes, proxy-aware secure-cookie detection, sliding-window IP/counter-key rate limiters, per-IP failed-login gate, cookie session management, production static-path guard (`server.cjs` / `*.map` / dotfiles), and `createAuthenticateUser` / `createLoadClassroomMember` / `requireClassroomRole` guards.
     Layered rate limiting: all-traffic/all-API IP ceilings before JSON parsing, independent per-route read/write buckets, and an account-scoped ceiling after authentication.
   * `server/mailer.ts`: Nodemailer SMTP wrapper with explicit socket timeouts, connection cleanup, and localized RU/EN email templates.
   * `server/presence.ts`, `server/reactions.ts`, `server/push.ts` & `server/notifications.ts`: throttled presence writes, reaction/read-receipt aggregation, VAPID key management with a push-host allowlist, and fire-and-forget notifications that respect per-sender mutes and DM blocks.
   * `server/events.ts`, `server/reminders.ts`, `server/eventNotifications.ts` & `server/routes/calendar.ts`: event-type/audience/reminder validation, subgroup and RSVP aggregation, the idempotent 60-second reminder scheduler with separate ledgers for classroom and private events, «было → стало» push notifications, and secret ICS feeds with rotation and `STATUS:CANCELLED`. The feed now also publishes the owner's private events as `UID:personal-…` with `CATEGORIES:Personal`.
   * `server/ics.ts`: dependency-free ICS parser and recurrence engine (line folding, escaped text, `VALUE=DATE`, `TZID` wall time via `Intl`, `DURATION`, `RRULE` `DAILY`/`WEEKLY` with `COUNT`/`UNTIL`/`INTERVAL`/`BYDAY`, `EXDATE`, `STATUS:CANCELLED`), URL validation with `INVALID_URL`/`URL_TOO_LONG`/`INSECURE_URL`/`BLOCKED_HOST`, private/reserved IPv4+IPv6 detection and a fetch wrapper with a pinned DNS lookup, 5 MB body cap, 12 s timeout and re-validated redirects.
   * `server/personalCalendar.ts`: the read projection behind `/api/my` (visible class events, private events, imported occurrences), per-user overlay (`calendar_item_state`), source CRUD state, transactional sync that replaces occurrences and prunes orphaned overlays, the 30-minute refresh scheduler, and reminder suppression for hidden or «не приду» items.
   * `server/routes/myCalendar.ts`: `/api/my` endpoints with `rejectUnknownFields`, per-route limits, a 6/minute sync limiter, 400-day window cap, 10 sources per account and strict ownership checks that return `404` instead of `403`.
   * `server/board.ts` & `server/routes/board.ts`: class-store validation (kind, title/body length, real calendar dates, colour, x/y/z bounds, 200-card cap), default placement, creator-or-admin permission checks, list ordering, partial `PATCH`/drag persistence and transactional up/down/front layer renumbering under `/api/classrooms/:id/board`. Mutations share a 90/min per-user limiter.
   * `server/routes/auth.ts`, `server/routes/classrooms.ts`, `server/routes/board.ts`, `server/routes/directMessages.ts` & `server/routes/push.ts`: REST route handlers with strict payload validation, partial `PATCH` updates, SQL-sorted and date-range-filtered event listing, classroom chat with reactions, direct-message threads, read cursors, per-sender mutes, reversible `muted`/`blocked` preferences, presence heartbeat and push subscriptions. Session tokens are stored as SHA-256 digests and legacy plaintext rows upgrade on use. All responses use structured error codes.

3. **Persistence Layer (`better-sqlite3`)**
   * Runs inside the Node.js process with `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA foreign_keys = ON`, and indexed foreign keys, eliminating network round-trips and external DBMS overhead.

### Recurring schedules and Telegram

Weekly class schedules are expanded **at write time** (`server/recurrence.ts`): each selected weekday
becomes an ordinary `events` row sharing a `series_id`, with the local wall-clock time preserved across
DST. The read paths (day/week grid, reminders, RSVP, ICS) stay unaware of recurrence, and a teacher can
move or cancel one lesson. The trade-off is explicit bounds (190 days / 200 occurrences) checked before
the transaction; the whole series is inserted in one transaction and sends one notification.

`server/telegram.ts` is a separate optional edge: a secret-header webhook feeds `/start`, `/stop`,
`/today`, `/tomorrow`, `/day`, `/week`, `/classes`, `/class` and `/conflicts`, and a once-a-minute
scheduler sends at most one deterministic digest per local day. It reuses `listCalendarItems`, so the
bot can never show more than the linked user sees. The webhook is mounted before the browser rate limiter
(Telegram retries), and all other Telegram routes sit behind the normal account budgets. No LLM is
involved; the digest is titles and times only.

## 3. Request Security Pipeline

1. `securityHeadersMiddleware` adds `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, a focused production CSP (`script-src 'self'`, `frame-ancestors`, `base-uri`, `object-src`, `form-action`), `Cache-Control: no-store` for API responses, and `Strict-Transport-Security` (only over HTTPS).
2. `originPolicyMiddleware` rejects cross-origin API reads and preflights with `403 CORS_REJECTED`, returns `204` for same-origin `OPTIONS`, and validates `Referer` on state-changing requests that omit `Origin`. It matches the Origin `Host` (accepting an HTTPS Origin when a front proxy terminates TLS and Node receives HTTP, but never the reverse), uses `X-Forwarded-Host` only under `TRUST_PROXY=1`, and supports exact `ALLOWED_ORIGINS` entries for proxies that rewrite Host. No `Access-Control-Allow-*` header is ever emitted. It runs before JSON parsing so rejected cross-origin bodies cost no CPU.
3. `express.json({ limit: "256kb", strict: true })` rejects oversized payloads with `413 PAYLOAD_TOO_LARGE`; the generated Nginx config caps bodies at `8M`.
4. `cookieParserMiddleware` parses the `session_id` cookie without external session middleware.
5. Three pre-parser IP guards (all HTTP, API-like, large uploads) stop floods before JSON parsing, then every route gets its own read/write budget keyed by method + route pattern + IP; authenticated routers add a per-account budget that survives IP rotation. Credential-specific keys stay scoped to username/email so a shared school NAT does not lock out a whole class, and failed-credential login gates stop username spraying. Login uses a dummy PBKDF2 hash for unknown accounts to avoid timing enumeration.
6. `createAuthenticateUser` resolves the server-side session and rejects revoked/expired sessions.
7. `createLoadClassroomMember` loads the classroom, repairs the owner membership if necessary, and resolves the caller's role; `requireClassroomRole` enforces RBAC.
8. In production, `express.static` is preceded by `isSensitiveStaticPath()` so `server.cjs`, source maps, dotfiles and traversal variants return `404`; the Node bundle is built without source maps.

## 4. Verification & CI

* `tests/verify.ts` – 92 integration/unit checks (crypto, calendar math, auth, same-origin/CORS, RBAC, events, membership-removal cleanup, shared-store CRUD/ordering/permissions/capacity, deleted-message cursors, password reset, WAL/cascade, independent per-route and per-account rate limits, global pre-parser flood budgets, compressed-body rejection, proxy trust, HSTS, payload limits, schema v22, birthday visibility/notifications, Telegram handle, email-confirmation lifecycle and reset-to-confirmed-address-only, registration hardening/modes, avatars, account settings, password-gated account deletion, group chat, reactions, read receipts, presence, push hardening, direct messages, mute/block preferences, the owner denylist, avatar revisions, seven-language dictionaries, analog-clock geometry, avatar-crop geometry, old-DB migration, personal-calendar privacy/overlay state, conflict detection, weekly series expansion across DST, CSV timetable parsing, Telegram linking/digest idempotency, ICS parsing/recurrence expansion and subscription SSRF guardrails).
* `tests/frontend.tsx` – 41 jsdom DOM/guard checks for presence labels, the six-reaction picker, read receipts, the floating notification window, proportional week/month event heights, birthdays, store ordering/filter/bounds/date helpers, store card actions and the card editor, expiring schedule photos, Google links, the translucent profile modal with unsaved changes, Ctrl+V/double-click photo attachment, the @-prefixed Telegram field, the account-deletion danger zone, the neutral calendar/denylist wiring, the personal day timeline (lanes, conflict ring, all-day strip), the hour-grid week view that scrolls sideways on a phone, the high-contrast dark event surfaces, the one-tap ICS download, the phone bottom navigation, the white-surface dark-mode regression and the event sheet (RSVP, note save, hide, whole-series delete, the whole-day band).
* `tests/install-sim.sh` – 168 network-free checks of `install.sh` and `backup.sh`: a temporary local git mirror, mocked `docker`, `apt-get`, `nginx`, `certbot`, `curl` and `getent`, and interactive Q&A runs through a real pty (including the optional Telegram wizard, which must never block a non-interactive update).
* `.github/workflows/ci.yml` – runs TypeScript 7, tests and installer simulation on Node 24 and 26, then builds the production Docker image and smoke-tests `/api/health/db` plus the SPA.
