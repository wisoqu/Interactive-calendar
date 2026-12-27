# Architecture Decisions (ADR) - Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

This document records the key engineering decisions behind the Interactive Calendar application.

---

## ADR-1: Embedded SQLite (`better-sqlite3` in WAL Mode) Instead of External DBMS
* **Decision**: Use embedded SQLite with `WAL` journaling, `PRAGMA foreign_keys = ON` (`ON DELETE CASCADE`), and targeted indexes instead of running a separate PostgreSQL/MySQL container.
* **Context**: School project deployments often run on entry-level VPS instances (512 MB – 1 GB RAM). A standalone relational database container consumes 150–300+ MB of idle RAM.
* **Consequence**: The entire full-stack application runs inside a single `node:24-alpine` container (Node 24 LTS, non-root `node` user) using ~60–90 MB of RAM, with zero network latency for SQL queries, guaranteed referential integrity, and simple single-folder (`./data`) backups.

---

## ADR-2: Strict `HttpOnly` + `SameSite=Strict` Cookies and Same-Origin API Policy
* **Decision**: Store session records in the `sessions` SQLite table with only a SHA-256 digest of the token, and transmit the opaque `session_id` strictly via an `HttpOnly; SameSite=Strict` cookie (`+ Secure` on HTTPS). Never expose session tokens in JSON responses or accept `X-Session-Token` headers. Reject every API request whose `Origin` is not the request scheme + `Host`, emit no CORS allow headers, and fall back to `Referer` verification on state-changing requests that omit `Origin`.
* **Context**: Tokens stored in `localStorage` or returned in JSON are vulnerable to XSS theft; the application is a single-origin SPA, so CORS or `SameSite=None` would only widen the attack surface. Reflecting `Origin` or trusting `X-Forwarded-Host` also enables cross-site request forgery behind a misconfigured proxy.
* **Consequence**: Sessions cannot be read by client-side JavaScript, cross-origin API calls are rejected before JSON parsing, same-site navigation still works because the SPA loads and then calls the API from its own origin, and sessions can be revoked atomically on logout or password reset.

---

## ADR-3: Strict Classroom-Scoped Role Hierarchy (`owner` / `admin` / `member`)
* **Decision**: Scope permissions per classroom, reserve structural settings (`name`, `description`, `is_closed`, `max_members`, role promotion/demotion, deletion) strictly to the `owner`, and prevent removing or demoting the classroom `owner`.
* **Consequence**: Teachers or class presidents (`owner`) can safely delegate schedule maintenance (`events` and regular `member` enrollment) to class assistants (`admin`) without risking accidental closure, capacity tampering, or deletion of the group. The opt-in `members_can_create_events` flag narrows the `member` role further: members may add events, but editing and deleting still require `owner`/`admin`.

---

## ADR-4: Non-Blocking Async PBKDF2 & Modular Backend Decomposition
* **Decision**: Split backend responsibilities across `server/{types,crypto,db,migrations,mailer,middleware}.ts` and `server/routes/{auth,classrooms,directMessages}.ts`, and execute `PBKDF2-SHA256` (600,000 iterations; new passwords 10–128 chars with a common-pattern check) asynchronously via `crypto.pbkdf2` on Node's libuv thread pool. Existing hashes are upgraded in place after a successful login; old passwords are never rejected or changed.
* **Context**: Synchronous `pbkdf2Sync` blocks the single-threaded Express event loop during concurrent logins/registrations and makes large-password DoS trivial.
* **Consequence**: Concurrent authentication requests remain responsive and the backend is cleanly separated into testable, maintainable modules.

---

## ADR-5: Hardened Non-Root Production Container Without Runtime Dev Dependencies
* **Decision**: Load `vite` only via dynamic `await import("vite")` in development mode, prune dev dependencies (`npm prune --omit=dev`) in the multi-stage `Dockerfile`, bind the container process to non-root user `node` via `docker-entrypoint.sh`, and have `install.sh` set `BIND_HOST=127.0.0.1` when the HTTPS profile is configured so the published port is reachable only through Nginx.
* **Consequence**: The production runtime image contains only the 4 runtime dependencies (`better-sqlite3`, `dotenv`, `express`, `nodemailer`), starts cleanly without `vite` installed, reduces container attack surface, and prevents bypassing Nginx TLS when HTTPS is configured.

---

## ADR-6: Explicit Opt-In Proxy Trust and Separate Host/Listen Bind Addresses
* **Decision**: Treat `BIND_HOST` as a Docker Compose-only value for the *published* host interface, and `LISTEN_HOST` as the address the Node process binds to inside the container (always `0.0.0.0` in Docker). Gate `X-Forwarded-*` handling (`Secure` cookies, HSTS and the client IP used by rate limits) behind `TRUST_PROXY`, which is **off by default** and set to `1` by `install.sh` only for the Nginx/HTTPS profile; direct `IP:3000` stays `0`.
* **Context**: Docker forwards published ports to the container's bridge interface, so binding Node to `127.0.0.1` inside the container breaks all traffic. Conversely, always trusting `X-Forwarded-*` on a directly exposed port lets clients spoof their IP (rate-limit bypass) and influence cookie security.
* **Consequence**: The same image works both behind Nginx and directly; HTTPS gets strict HSTS and `Secure` cookies; an accidentally exposed direct port cannot be made to trust a spoofed `X-Forwarded-For` (which would otherwise bypass per-IP limits).

---

## ADR-7: NAT-Aware Rate Limiting Keyed by Account, User and Failure Budget
* **Decision**: Key login attempts by `IP + username` (20/15 min), add a broad per-IP cap for all login attempts (`600/15 min`) and a per-IP **failed-credential** budget (`200/15 min`), key password-reset requests/confirmations by `IP + email` (with broad `100/IP/15 min` and `60/IP/15 min` anti-abuse caps), and invite-code joins by the authenticated account. Unknown logins still run PBKDF2 against a dummy hash. Provide `RATE_LIMIT_*_MAX` environment overrides.
* **Context**: A school class typically shares one public NAT address; a naive per-IP limit of 20 logins per 15 minutes would lock out the class during the first lesson. However, a username-scoped limit alone lets credential stuffing use a fresh username on every request.
* **Consequence**: Individual accounts stay protected against brute force and reset-code spam, username spraying is slowed after the shared failure budget, and a whole school behind one NAT keeps working. The policy is deliberately **soft**: a correct password always passes, even while the failure budget is exhausted; only further wrong passwords return `429` with `Retry-After`. The per-IP total cap still bounds work per network. Counters are in-memory and reset on restart; a distributed botnet still needs an external WAF/captcha.

---

## ADR-8: Executable Deployment Verification Instead of Documentation-Only Claims
* **Decision**: Keep `tests/verify.ts` (application behavior) and `tests/install-sim.sh` (installer behavior with mocked Docker/Nginx/Certbot) as first-class, runnable artifacts, and add a GitHub Actions pipeline that also builds the real Docker image and smoke-tests `/api/health/db` plus the SPA.
* **Consequence**: Installation and runtime regressions are caught before a server is touched, and the README/deployment guide claims are continuously checked against executable behavior.

---

## ADR-9: Seven Client-Side Dictionaries Instead of Runtime Translation Services
* **Decision**: Ship seven static translation dictionaries (`src/i18n/`, 609 keys each) with the SPA and resolve the active language in `ThemeLanguageContext`. Arabic sets `dir="rtl"`; dates and the analog clock use the selected locale. Backend error codes remain language-neutral and are mapped on the client.
* **Context**: The application must work on an isolated VPS without third-party APIs, and switching languages must be instant and work offline. A translation service or server-side rendering would add network dependencies and complicate caching.
* **Consequence**: No runtime translation cost and no external availability risk. The trade-off is an explicit key checklist: every new UI string must be added to all seven dictionaries, which is enforced by the dictionary audit test. Email templates and raw API `detail` strings remain RU/EN; other locales fall back to English by design.

---

## ADR-10: Short Polling with a Bounded Client Window Instead of WebSockets
* **Decision**: Deliver classroom chat and direct messages with short polling (4 s for an open thread, 10 s for the conversation list, 15 s for the unread badge). Keep at most 400 messages in memory, cap pages at 50, deduplicate by ID, and abort in-flight requests with `AbortController` when the thread changes.
* **Context**: A single Node process on a 512 MB–1 GB VPS must serve a small school. WebSockets add connection state, reconnect logic, upgrade handling behind Nginx, and a second memory profile; a chat with a handful of users does not need sub-second delivery.
* **Consequence**: Chat survives restarts and proxies without sticky sessions, and polling stops when the tab is hidden. The trade-off is up to a few seconds of delivery latency and periodic requests; the bounded window and aborts keep RAM flat during long sessions (see `docs/chat.md`).

---

## ADR-11: Custom SVG Analog Clock with a Numeric Fallback
* **Decision**: Implement the event-time picker as a small React/SVG component (`AnalogClockPicker.tsx` + pure geometry in `src/utils/clock.ts`) with pointer events for mouse and touch, hour/minute hand modes and direct numeric input. Russian renders a 24-hour dial (15° per hour, no AM/PM); the other six languages keep the 12-hour dial with an AM/PM switch.
* **Context**: Existing date-picker libraries either ship a large dependency, look out of place in the zinc/Tailwind design system, or do not support dragging both hands on touch devices.
* **Consequence**: The picker matches the product design, works without a new dependency, and its angle-to-time math is unit-tested. The numeric input keeps the form usable with a keyboard and screen readers, where dragging is impractical.

---

## ADR-12: Transactional Schema Migrations and a Single Update Command
* **Decision**: Track schema changes in `server/migrations.ts` with a `schema_migrations` journal, apply each migration in a transaction at startup, expose the current version at `GET /api/health/db`, and make `update.sh` the documented upgrade path (backup → `git pull --ff-only` → rebuild → healthcheck → rollback hints).
* **Context**: Earlier releases used `CREATE TABLE IF NOT EXISTS` plus ad-hoc `ALTER TABLE` in `try/catch`. That worked for additive changes but left no record of what had been applied, and updates relied on rerunning the installer without an automatic backup.
* **Consequence**: Upgrades are idempotent and observable, schema version 11 is verifiable from a single curl, and a failed update leaves both the previous commit and a consistent archive available for rollback. `install.sh --yes` remains only for non-git installations and infrastructure changes.

---

## ADR-13: Six Fixed Reactions, Sender-Only Read Receipts and Throttled Presence
* **Decision**: Support exactly six reactions (`like`, `heart`, `laugh`, `wow`, `sad`, `party`) with one row per user/message; expose read receipts only on the caller's own messages; refresh `users.last_seen_at` from any authenticated request but write at most once per 30 s.
* **Context**: The product must stay simple and predictable, and a full emoji picker or a realtime presence service would add scope. Chat polling already exists; receipts and presence can be derived from the same small tables.
* **Consequence**: No new service or schema churn beyond v9; the class store later adds one isolated v10 table. Reaction attribution is visible to the group; readership is not enumerable by non-senders. Presence writes cannot be amplified by a fast-polling client. Reactions on messages older than the 100-message refresh window appear after that message is reloaded (full refresh runs every fifth 4 s poll, ~20 s).

---

## ADR-14: Web Push Instead of a Realtime Socket, and a Floating Notification Window
* **Decision**: Deliver background notifications with the standard Web Push protocol (`web-push` + VAPID + `/sw.js`), keep subscriptions in SQLite, and mirror pushes into an in-app floating window that can be dragged, resized, minimised and hidden. The service worker shows a system notification with `silent: false` whenever no visible tab can accept the push; a visible tab gets the floating window and a WebAudio chime instead, so one event never produces two alerts.
* **Context**: The user needs alerts when the tab is closed and on mobile, with sound, without running Redis, a socket server or an external SaaS. An open tab should not lose notifications behind a modal; a resizable panel lets a teacher park it away from the timetable.
* **Consequence**: HTTPS is mandatory (except `localhost`), iOS requires an installed Home Screen web app (16.4+), and notification sound ultimately depends on the OS/browser. Push endpoints are host-allowlisted to prevent SSRF. If VAPID keys are not supplied, they are generated once into `app_settings`; rotating them invalidates every subscription.

---

---

## ADR-15: One `class_board_items` Table with Absolute Board Coordinates Instead of Chat Threads or a Relational Board Model
* **Decision**: Model the class store as a flat, classroom-scoped set of cards in one `class_board_items` table. Each card carries its own `x`/`y`/`z`, `pinned` flag and optional calendar date, instead of using chat messages, ordered sections, or a separate table per column. The API caps a classroom at 200 cards and validates all coordinates.
* **Context**: The request was explicitly “not just a chat”: important dates and pinned instructions must be scannable as a list and arrangeable as a board, with drag, delete, pin and stacking controlled by authors and administrators. A section/column model would add joins and migration surface without helping a class of 30; a free-form board gives the same grouping through placement and layers. Storing drag results as absolute integers also makes the client optimistic update trivial.
* **Consequence**: One additive migration (v10), one small router and one table. Cards are independent from calendar events and chat messages, so a card cannot silently alter the schedule, and deleting it cannot delete an event. The trade-off is that the board is not responsive in the same coordinate system — the canvas has a 780 px minimum and scrolls horizontally on phones, while the list view remains the primary mobile reading surface. A future section feature can add a nullable `section_id` without rewriting existing cards.

## ADR-16: A Layer of Independent Limits on Every Route, Not One Global Counter
* **Decision**: Keep a separate limiter map for every route category and add an automatic per-route bucket to every router via `installRouteRateLimits`. The bucket key is `method + matched route pattern + IP`, so `/api/health` and `/api/auth/config` each have their own budget and changing an id in the URL cannot mint a new one. On top of that, count all traffic and all API traffic per IP before JSON parsing, throttle the two 6 MB upload paths even earlier, and add an account-scoped ceiling after authentication. Login/registration/reset/profile/chat/avatar/group-creation keep their dedicated tighter limits. Exhausting any one budget returns `429 RATE_LIMITED` for that request only.
* **Context**: The product owner explicitly liked the behaviour where one API started returning `429` while the rest of the application continued to work normally. A single global counter would do the opposite: one noisy endpoint would make every page unusable, and a per-IP limit alone would either punish a whole school NAT or let a stolen cookie reset its budget by rotating addresses. The upload parser was also a blind spot: `express.json` consumed up to 6 MB before authentication and before the old chat limiter ran.
* **Consequence**: Every endpoint now has a bounded per-IP budget and every authenticated router has a per-account budget that is independent of the source IP. Normal polling (chat every 15 s, heartbeat every 45 s) stays far below the defaults, while the per-route tests prove that a flooded endpoint does not consume its neighbours. The account layer limits a distributed attacker using one session but cannot stop a botnet with thousands of accounts; that still needs Nginx `limit_req`/WAF. Counters remain in memory and reset on restart, and the 20 000-key cap prunes expired buckets before evicting old ones so an attack cannot silently reset a fresh counter. High-volume layers use two adjacent window counters per key instead of timestamp arrays: a 3000/min bucket otherwise stores 3000 numbers for every spoofed address, which a botnet could turn into heap exhaustion.

---

## 2026-11-28 — Profile, key dates and expiring photos (v11)

* **Decision**: Store bio and birthday on `users`, personal dates in `user_key_dates`, daily schedule photos in `class_schedule_images`, and chat attachments as nullable image columns on `messages`. Photos are validated by magic bytes, written with mode `0600` under `data/uploads`, and served only through membership-checked routes.
* **Rationale**: The existing avatar path already accepts a small JSON data URL and re-detects the real format, so it avoids a multipart dependency and cannot be tricked by a renamed file. Storing the expiry timestamp lets every read hide expired content even before the hourly cleanup, while cleanup still removes bytes from disk. Schedule photos use one row per classroom/day and overwrite the previous file; chat photos keep the message shell so the conversation remains understandable after the image disappears.
* **Consequence**: Chat images live exactly seven days; schedule images expire at the start of the following UTC day. Uploads need a larger JSON ceiling only on two routes, and Nginx `client_max_body_size` rises to 8 MB. Bio is visible to shared-class members; at v11 birthday and key dates stayed private (the birthday rule was superseded by the v12 decision below). Registration creates a session immediately, and onboarding is skippable with `onboarding_completed_at`.

## 2026-11-28 — Virtual annual birthdays and a Telegram contact handle (v12–v13)

* **Decision**: Keep the birth date on `users`, expose only `MM-DD` to co-members, default `birthday_visible` to `1`, and compute occurrences on read instead of inserting an event per member per year. Add one `birthday_notifications` ledger keyed by `(birthday_user_id, recipient_id, year, channel)` for push and email idempotency, and send one week before the birthday, at 09:00 in `BIRTHDAY_TIMEZONE` (default `Europe/Tallinn`, hour overridable with `BIRTHDAY_NOTIFY_HOUR`). The ICS feed emits one all-day `VEVENT` per visible co-member with `RRULE:FREQ=YEARLY`. Store an optional `telegram_username` for the future bot.
* **Rationale**: The product wants birthdays to be visible in the group by default and to produce both a notification and a calendar entry, while explicitly avoiding an infinite materialised recurrence. A read-time projection has no yearly write amplification, stays correct when a person edits or hides the date, and lets Feb 29 fall back predictably to Feb 28 in non-leap years. The delivery ledger keeps restarts from double-notifying across both the push and SMTP email channels. A Telegram nickname is useful as a contact but is not a delivery address: bots can only message a `chat_id` obtained after the person presses Start.
* **Consequence**: Schema v12 adds one column and one table; v13 adds one nullable column. Peers never receive the year. Hiding a birthday removes it from the roster, the birthday strip, calendar badges and the ICS feed, but does not erase `birth_date`. The scheduler reminds every recipient a week before the birthday: a push, and, when SMTP is configured, an email to those with an address; each channel is recorded separately, so enabling SMTP later the same day still delivers the letter. The web UI attaches a photo with Ctrl+V/⌘V or a double-click, and the profile is a translucent modal that prompts before discarding unsaved edits.

## 2026-11-28 — Avatar revisions in the URL path, not only a query string

* **Decision**: Serve avatars at `/api/auth/avatar/:user_id/:version` and require the path revision to equal `users.avatar_version`. Upload writes the next revision file, updates the counter, and deletes every earlier file for that account (including legacy `<id>.jpg` / `<id>.png` names).
* **Rationale**: The previous route ignored the `?v=` query and served whichever file matched the current database counter, while responding with `Cache-Control: immutable`. Any proxy or browser cache that keyed only on the path could keep an old face for a year; deleting files alone did not invalidate those entries. Putting the revision in the path gives every upload a genuinely new cache key, and rejecting stale revisions prevents an old URL from being silently rebound to the new photo.
* **Consequence**: The old no-version URL is gone, so an already-open tab falls back to initials until it reloads and receives the new URL. Every list response (`/me`, roster, birthdays, chat, direct messages, reactions) uses the same helper, so all surfaces move together.

## 2026-11-28 — Owner denylist stored separately from membership (v14)

* **Decision**: Add `classroom_bans(classroom_id, user_id, banned_by, created_at)` with a composite primary key, and check it before every join/add path. Banning a current member also removes the membership and its classroom-scoped RSVP, reminder, read-cursor and mute rows. Only the owner can read or mutate the list.
* **Rationale**: “Remove member” already revokes access, but it is not durable: an old invite code lets the same account return. Keeping the ban separate from `members` makes the two intentions explicit — leaving/removal changes membership, while a ban is a lasting policy. Reusing the existing membership cleanup keeps counters and unread state from being resurrected.
* **Consequence**: One additive migration (v14) and one table; unbanning restores the normal invite-code path without recreating any historical state. A ban also wins over a leftover membership row from an older database. The owner cannot ban themselves, so the group always keeps exactly one acting owner.

## 2026-11-28 — Password-gated hard deletion instead of a soft-delete flag

* **Decision**: Implement account deletion as `DELETE /api/auth/me` with the current password in the JSON body. Delete the `users` row in one transaction and let the existing `ON DELETE CASCADE` graph remove dependent rows; groups owned by the account are deleted too. Remove avatar revisions and the account's uploaded chat/schedule files from disk after the commit, best effort, then clear the session cookie.
* **Rationale**: “Delete account” must mean that the credentials stop working and the personal data is gone, not that the profile is hidden behind a flag. The schema already declares cascades for every user-scoped table, so a hard delete is the shortest path that cannot leave orphaned sessions, memberships or messages behind. Requiring the password prevents a borrowed browser session from destroying the account, and the confirm dialog prevents an accidental click. A soft-delete flag would keep usernames and emails reserved forever, complicate every auth query, and still leave the data on disk.
* **Consequence**: Deletion is irreversible and affects other people when the account owns a group: the group and its content disappear for all members. The UI states this before confirming, and the typed password plus second confirmation make the blast radius explicit. Usernames and emails become reusable, so a later registration is a genuinely new account with no history. Uploads and avatars need explicit unlinking because they live on disk and are not part of SQLite; a failed unlink may leave orphaned bytes but cannot resurrect the account.

## 2026-11-28 — Personal calendar as a projection with a per-user overlay (v15)

* **Decision**: Keep classroom events owned by the classroom and add four tables: `personal_events` for a person's own events, `calendar_item_state` for per-user hide/pin/note, `calendar_sources` for external `.ics` subscriptions and `external_events` for their materialised occurrences. The landing screen (`#/my`) merges class events addressed to the person, their private events and imported occurrences; group screens remain the authoring surface for class events.
* **Rationale**: The earlier concept put events on the class, which cannot represent a person's own appointment or a private "не приду" note without leaking it to everyone. Copying a private event into the class was explicitly rejected by the product owner. A projection keeps a single source of truth for class events, makes the person's calendar the default view, and lets each person form their own relationship to an event (going, comment, hide, important) without mutating shared data.
* **Consequence**: `calendar_item_state.item_id` cannot be a foreign key because three tables feed it, so every delete path must call `forgetItemState` in the same transaction; the tests cover event deletion, classroom deletion and a re-sync that changes occurrence ids. Reminders and pushes skip items the person hid or answered «не приду», and event notifications deep-link to `#/my?event=`. External import is read-only and HTTPS-only with private-address blocking at validation and at resolution time; two-way Google sync (OAuth, webhooks, merge) is out of scope for v1. The migration is additive, so rolling back the code leaves the old application reading the v15 schema untouched.

## 2026-12-04 — Materialised weekly series instead of an RRULE engine (v16)

* **Context**: a school timetable is weekly, but lessons are regularly moved or cancelled one at a time. Expanding `RRULE` in every read path (grid, reminders, RSVP, ICS, push) would touch all of them and make single-lesson overrides hard.
* **Decision**: `POST /events` accepts an optional `recurrence` and writes one ordinary `events` row per selected weekday, all sharing `series_id`. The local wall-clock time is preserved with the creator's IANA zone; bounds are 190 days / 200 occurrences.
* **Consequence**: reads, reminders and ICS stay unchanged, and a moved lesson is just an edit. The cost is storage and an explicit horizon; a series edit UI is not offered. Deleting with `?scope=series` tombstones every occurrence and sends one notification. Tests pin the DST behaviour (09:00 stays 09:00 in Europe/Tallinn).

## 2026-12-04 — Telegram as an optional personal edge, not an official channel (v17)

* **Context**: teachers asked for a Telegram digest, but Russian school notifications must go through official channels (MAX/Сферум under 41-ФЗ). A bot is also a new public endpoint and a place where private data could leak.
* **Decision**: the bot mirrors only `listCalendarItems` for the linked user, sends a deterministic title/time digest for tomorrow, and is disabled unless token, username and webhook secret are configured. Linking uses a 10-minute one-time code; `/stop` and the UI unlink immediately.
* **Consequence**: no LLM and no descriptions/notes in messages; the webhook is guarded by the secret header and mounted outside the browser rate limiter. Digest idempotency is a `last_digest_on` marker written after Telegram accepts the message. Uploading a schedule file and LLM summaries remain out of scope until a preview/audit flow exists.

## 2026-12-12 — A whole-day reminder rings at 09:00 in the event's own zone (v22)

* **Context**: an all-day item is stored as UTC midnight, so `reminder_minutes = 1440` used to fire at midnight UTC — in the evening before, or two days early, for anyone living east of Greenwich.
* **Decision**: add a nullable IANA `timezone` to `events` and `personal_events`. The reminder anchor of a whole-day item is 09:00 in that zone (`reminderAnchorMs`, `normalizeEventTimezone`); without a zone it stays 09:00 UTC. Timed events ignore the field, and an unknown zone is rejected with `400 INVALID_TIMEZONE`. The browser sends its own zone when a whole-day item is saved.
* **Consequence**: the SQL lookback window grows by a day, because the anchor may sit in the neighbouring UTC day; the delivery ledger still guarantees one push per person. Fixing the same zone helper uncovered a DST bug: a wall clock on the day the clocks move was converted with the offset from the wrong side of the change, so `America/Los_Angeles` 09:00 on a spring-forward Sunday came out an hour late. `zonedTimeToUtc` now re-reads the offset at the guessed instant.

## 2026-12-12 — A yearly personal series is deleted in one request (v22)

* **Context**: a repeated celebration is materialised as one row per year, which made “delete this birthday” a year-by-year chore and left the per-user overlay rows behind.
* **Decision**: materialised personal occurrences share `personal_events.series_id`, exposed as `series_id` in the calendar item. `DELETE /api/my/events/:id?scope=series` removes every occurrence of that id and their `calendar_item_state` rows inside one transaction and answers `{ success, deleted }`; the card offers the action only for an item that has a series.
* **Consequence**: the single-occurrence delete is unchanged, a stranger still receives `404`, and a one-off event answers the series request with exactly one deleted row. The series id is generated on create and is not editable, so moving one year to another date keeps it inside the same series.

## 2026-12-27 — A planned dependency refresh, and the host Nginx kept out of the release train

* **Context**: the runtime had drifted two Node LTS lines behind and the npm tree still carried TypeScript 5, Express 4 and Vite 6. Separately, the reverse proxy is installed by `install.sh` from the distribution repository, and Ubuntu 22.04 still ships Nginx 1.18 from 2020: functional and patched, but missing four years of hardening, HTTP/2 fixes and TLS improvements.
* **Decision**: move the whole tree to the current majors in one reviewed change (Node 26 LTS in the image, Node 24.15 as the floor, Express 5, TypeScript 7, Vite 8, better-sqlite3 13, web-push 4, nodemailer 11, jsdom 31, lucide 1). Pin the resulting versions in `package-lock.json` and check them with `npm ci`, not `npm install`. The host Nginx gets a dedicated, opt-in script — `scripts/nginx-upgrade.sh` — that switches to the vendor repository behind a backup, a `nginx -t` gate and an automatic rollback, and is reachable as `update.sh --upgrade-nginx` or `install.sh --nginx-stable`.
* **Rationale**: one big reviewable update is cheaper than a chain of half-tested minors, and the test suite (92 API, 41 DOM, 161 installer checks, a Docker build and a health smoke test in CI) is what makes it safe. The proxy is deliberately *not* part of the container image: keeping it on the host preserves Let's Encrypt renewal, firewall rules and the operator's ability to choose. Mixing an apt-driven package swap into every `update.sh` run would make a routine code update able to take the site offline.
* **Consequence**: the app image is reproducible (Node 26 + lock file), while the proxy upgrade stays an explicit operator action with a printed backup path. A server that never runs it keeps working on 1.18/1.22; a server that does run it ends up on the stable vendor branch, and `apt upgrade` cannot silently pull it back because of the pin. TypeScript 7 is stricter, so side-effect CSS imports now need `src/vite-env.d.ts` and Express 5 route typing needs `Request<Record<string, string>>`; both are documented in `docs/dependencies.md`, which is the single place to read before the next refresh.
