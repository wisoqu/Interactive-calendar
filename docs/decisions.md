# Architecture Decisions (ADR) - Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

This document records the key engineering decisions behind the Interactive Calendar application.

---

## ADR-1: Embedded SQLite (`better-sqlite3` in WAL Mode) Instead of External DBMS
* **Decision**: Use embedded SQLite with `WAL` journaling, `PRAGMA foreign_keys = ON` (`ON DELETE CASCADE`), and targeted indexes instead of running a separate PostgreSQL/MySQL container.
* **Context**: School project deployments often run on entry-level VPS instances (512 MB – 1 GB RAM). A standalone relational database container consumes 150–300+ MB of idle RAM.
* **Consequence**: The entire full-stack application runs inside a single `node:24-alpine` container (Node 24 LTS, non-root `node` user) using ~60–90 MB of RAM, with zero network latency for SQL queries, guaranteed referential integrity, and simple single-folder (`./data`) backups.

---

## ADR-2: Strict `HttpOnly` + `SameSite=Lax` Cookies and CSRF Verification
* **Decision**: Store session records in the `sessions` SQLite table and transmit the opaque `session_id` strictly via an `HttpOnly; SameSite=Lax` cookie (`+ Secure` on HTTPS). Never expose session tokens in JSON responses or accept `X-Session-Token` headers. Enforce `Origin`/`Referer` verification on state-changing requests and apply sliding-window rate limits on authentication and invite-code endpoints.
* **Context**: Tokens stored in `localStorage` or returned in JSON are vulnerable to XSS theft; `SameSite=None` weakens CSRF protection unnecessarily for a same-origin SPA.
* **Consequence**: Sessions cannot be read by client-side JavaScript, are protected against cross-site request forgery, work cleanly both over local HTTP and behind HTTPS reverse proxies, and can be revoked atomically on logout or password reset.

---

## ADR-3: Strict Classroom-Scoped Role Hierarchy (`owner` / `admin` / `member`)
* **Decision**: Scope permissions per classroom, reserve structural settings (`name`, `description`, `is_closed`, `max_members`, role promotion/demotion, deletion) strictly to the `owner`, and prevent removing or demoting the classroom `owner`.
* **Consequence**: Teachers or class presidents (`owner`) can safely delegate schedule maintenance (`events` and regular `member` enrollment) to class assistants (`admin`) without risking accidental closure, capacity tampering, or deletion of the group.

---

## ADR-4: Non-Blocking Async PBKDF2 & Modular Backend Decomposition
* **Decision**: Split backend responsibilities across `server/{types,crypto,db,migrations,mailer,middleware}.ts` and `server/routes/{auth,classrooms,directMessages}.ts`, and execute `PBKDF2-SHA256` (100,000 iterations, password length bounded to 6–128 chars) asynchronously via `crypto.pbkdf2` on Node's libuv thread pool.
* **Context**: Synchronous `pbkdf2Sync` blocks the single-threaded Express event loop during concurrent logins/registrations and makes large-password DoS trivial.
* **Consequence**: Concurrent authentication requests remain responsive and the backend is cleanly separated into testable, maintainable modules.

---

## ADR-5: Hardened Non-Root Production Container Without Runtime Dev Dependencies
* **Decision**: Load `vite` only via dynamic `await import("vite")` in development mode, prune dev dependencies (`npm prune --omit=dev`) in the multi-stage `Dockerfile`, bind the container process to non-root user `node` via `docker-entrypoint.sh`, and have `install.sh` set `BIND_HOST=127.0.0.1` when the HTTPS profile is configured so the published port is reachable only through Nginx.
* **Consequence**: The production runtime image contains only the 4 runtime dependencies (`better-sqlite3`, `dotenv`, `express`, `nodemailer`), starts cleanly without `vite` installed, reduces container attack surface, and prevents bypassing Nginx TLS when HTTPS is configured.

---

## ADR-6: Explicit Proxy Trust and Separate Host/Listen Bind Addresses
* **Decision**: Treat `BIND_HOST` as a Docker Compose-only value for the *published* host interface, and `LISTEN_HOST` as the address the Node process binds to inside the container (always `0.0.0.0` in Docker). Gate `X-Forwarded-Proto` handling (`Secure` cookies and HSTS) behind `TRUST_PROXY`, which `install.sh` sets to `1` for the Nginx/HTTPS profile and `0` for direct `IP:3000` access.
* **Context**: Docker forwards published ports to the container's bridge interface, so binding Node to `127.0.0.1` inside the container breaks all traffic. Conversely, always trusting `X-Forwarded-*` on a directly exposed port lets clients spoof their IP (rate-limit bypass) and influence cookie security.
* **Consequence**: The same image works both behind Nginx and directly; HTTPS gets strict HSTS and `Secure` cookies; direct HTTP never emits HSTS or trusts spoofable headers.

---

## ADR-7: NAT-Aware Rate Limiting Keyed by Account and User
* **Decision**: Key login attempts by `IP + username`, password-reset requests/confirmations by `IP + email` (with a broad `100/IP/15 min` anti-abuse cap on requests), and invite-code joins by `IP + authenticated user`. Provide `RATE_LIMIT_*_MAX` environment overrides.
* **Context**: A school class typically shares one public NAT address; a naive per-IP limit of 20 logins per 15 minutes would lock out the class during the first lesson.
* **Consequence**: Individual accounts stay protected against brute force and reset-code spam, while 30 users behind one NAT can authenticate and join independently.

---

## ADR-8: Executable Deployment Verification Instead of Documentation-Only Claims
* **Decision**: Keep `tests/verify.ts` (application behavior) and `tests/install-sim.sh` (installer behavior with mocked Docker/Nginx/Certbot) as first-class, runnable artifacts, and add a GitHub Actions pipeline that also builds the real Docker image and smoke-tests `/api/health/db` plus the SPA.
* **Consequence**: Installation and runtime regressions are caught before a server is touched, and the README/deployment guide claims are continuously checked against executable behavior.

---

## ADR-9: Seven Client-Side Dictionaries Instead of Runtime Translation Services
* **Decision**: Ship seven static translation dictionaries (`src/i18n/`, 290 keys each) with the SPA and resolve the active language in `ThemeLanguageContext`. Arabic sets `dir="rtl"`; dates and the analog clock use the selected locale. Backend error codes remain language-neutral and are mapped on the client.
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
* **Consequence**: Upgrades are idempotent and observable, schema version 7 is verifiable from a single curl, and a failed update leaves both the previous commit and a consistent archive available for rollback. `install.sh --yes` remains only for non-git installations and infrastructure changes.
