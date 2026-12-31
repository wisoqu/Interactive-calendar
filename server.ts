import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import fs from "fs";
import net from "net";
import path from "path";
import { cleanupExpiredAuthRecords, initDatabase } from "./server/db.ts";
import { getSchemaVersion } from "./server/migrations.ts";
import { hashPassword, verifyPassword } from "./server/crypto.ts";
import {
  cookieParserMiddleware,
  createRateLimiter,
  createRouteRateLimiter,
  createSlidingWindowLimiter,
  DEFAULT_RATE_LIMITS,
  isLargeJsonUploadPath,
  isRateLimitedApiPath,
  isSensitiveStaticPath,
  originPolicyMiddleware,
  securityHeadersMiddleware,
} from "./server/middleware.ts";
import { createAuthRouter } from "./server/routes/auth.ts";
import { createClassroomRouter } from "./server/routes/classrooms.ts";
import { createDirectMessageRouter } from "./server/routes/directMessages.ts";
import { createPushRouter } from "./server/routes/push.ts";
import { createCalendarFeedRouter, createIcsRouter } from "./server/routes/calendar.ts";
import { createBoardRouter } from "./server/routes/board.ts";
import { createStoreFilesRouter } from "./server/routes/storeFiles.ts";
import { createMyCalendarRouter } from "./server/routes/myCalendar.ts";
import { createTelegramRouter } from "./server/routes/telegram.ts";
import { startReminderScheduler } from "./server/reminders.ts";
import { startBirthdayScheduler } from "./server/birthdays.ts";
import { startCalendarSyncScheduler } from "./server/personalCalendar.ts";
import { startTelegramScheduler } from "./server/telegram.ts";
import { cleanupExpiredImages } from "./server/images.ts";
import { cleanupExpiredStoreFiles } from "./server/storeFiles.ts";
import type { RateLimitConfig, ServerOptions } from "./server/types.ts";

export { initDatabase, hashPassword, verifyPassword };
export type {
  ClassroomRecord,
  EventRecord,
  MemberRecord,
  ResetCodeRecord,
  ServerOptions,
  SessionRecord,
  UserRecord,
} from "./server/types.ts";

const DEFAULT_PORT = (() => {
  const parsed = parseInt(process.env.PORT || "3000", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535 ? parsed : 3000;
})();

// Address the Node process listens on *inside* its environment. Keep 0.0.0.0 in
// Docker: the container must accept traffic from the Docker bridge even when the
// published host port is bound to 127.0.0.1 (BIND_HOST is a Compose-only value).
const LISTEN_HOST = process.env.LISTEN_HOST?.trim() || "0.0.0.0";

const DEFAULT_SQLITE_DB_FILE = process.env.SQLITE_DB_PATH
  ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH)
  : path.join(process.cwd(), "data", "calendar_db.sqlite");

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Express-style trust values that are meaningful without a subnet: the proxy is
 * the machine itself, the local link, or a private network.
 */
const TRUST_PROXY_KEYWORDS = new Set(["loopback", "linklocal", "uniquelocal"]);

/** Validates one `a.b.c.d/n` (IPv4) or `x::y/n` (IPv6) entry. */
function isValidSubnet(entry: string): boolean {
  const slash = entry.lastIndexOf("/");
  if (slash <= 0) return false;
  const address = entry.slice(0, slash);
  const prefixText = entry.slice(slash + 1);
  if (!/^\d{1,3}$/.test(prefixText)) return false;
  const family = net.isIP(address);
  if (family === 0) return false;
  const prefix = Number(prefixText);
  return family === 4 ? prefix <= 32 : prefix <= 128;
}

/**
 * Resolves Express "trust proxy" from TRUST_PROXY.
 * - Missing/"0"/"false" (default) disables proxy trust, so a directly exposed
 *   port cannot be influenced by spoofed X-Forwarded-* headers (rate-limit or
 *   cookie abuse).
 * - "1"/"true" trusts one reverse proxy hop (Nginx; set by install.sh).
 * - A plain hop count N trusts N proxies.
 * - "loopback"/"linklocal"/"uniquelocal" or a comma-separated subnet list is
 *   accepted for proxies with a known address range.
 *
 * Anything else stops the process with an explanation. A silently ignored typo
 * would leave every IP-based rate limit keyed by the proxy address (or, worse,
 * trust a client-supplied X-Forwarded-For), so an unusable value must not boot.
 */
export function resolveTrustProxy(rawValue: string | undefined = process.env.TRUST_PROXY) {
  const raw = rawValue?.trim();
  if (!raw) {
    return false;
  }
  if (/^(false|0|no|off)$/i.test(raw)) {
    return false;
  }
  if (/^(true|1|yes|on)$/i.test(raw)) {
    return 1;
  }
  if (/^\d+$/.test(raw)) {
    const hops = Number(raw);
    if (Number.isSafeInteger(hops)) {
      return hops;
    }
  }
  const entries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const usable =
    entries.length > 0 &&
    entries.every((entry) => TRUST_PROXY_KEYWORDS.has(entry.toLowerCase()) || isValidSubnet(entry));
  if (!usable) {
    // A typo must not reach Express: "2 proxies" is not a hop count, and a
    // silently ignored value would key every rate limit by the proxy address.
    throw new Error(invalidTrustProxyMessage(raw));
  }
  for (const entry of entries) {
    if (TRUST_PROXY_KEYWORDS.has(entry.toLowerCase())) continue;
    // Trusting everything is the same as trusting a spoofed header from any
    // client; one hop ("1") is what a single proxy actually needs.
    const prefix = Number(entry.slice(entry.lastIndexOf("/") + 1));
    if (prefix === 0) {
      throw new Error(
        `TRUST_PROXY="${raw}": подсеть /0 доверяет любому клиенту и разрешает подделку X-Forwarded-For. ` +
          `Для одного прокси укажите TRUST_PROXY=1 или конкретную подсеть прокси.`
      );
    }
  }
  return entries.join(",");
}

function invalidTrustProxyMessage(raw: string): string {
  return (
    `TRUST_PROXY="${raw}" не распознан. Допустимо: 0 (прямой доступ), 1 (один прокси), ` +
    `число переходов, loopback, linklocal, uniquelocal или подсети через запятую ` +
    `(например 172.16.0.0/12). Исправьте .env и перезапустите контейнер.`
  );
}

export async function createServerApp(options: ServerOptions = {}) {
  const dbPath = options.dbPath || DEFAULT_SQLITE_DB_FILE;
  const attachFrontend = options.attachFrontend !== false;
  const enableRateLimit = options.enableRateLimit !== false;
  const rateLimits: RateLimitConfig = {
    ...DEFAULT_RATE_LIMITS,
    ...options.rateLimitOverrides,
  };

  const sqliteDb = initDatabase(dbPath, !options.dbPath);
  const uploadDir = path.join(path.dirname(dbPath), "uploads");

  // Remove photos whose retention window has passed even if nobody opens chat.
  try {
    cleanupExpiredImages(sqliteDb, uploadDir);
    cleanupExpiredStoreFiles(sqliteDb, uploadDir);
  } catch (err) {
    console.error("[Images] Ошибка стартовой очистки фотографий:", err);
  }

  // Periodically remove expired/revoked sessions, used/expired OTP records and
  // expired chat/schedule images.
  const cleanupTimer = setInterval(() => {
    try {
      cleanupExpiredAuthRecords(sqliteDb);
      cleanupExpiredImages(sqliteDb, uploadDir);
      cleanupExpiredStoreFiles(sqliteDb, uploadDir);
    } catch (err) {
      console.error("[SQLite] Ошибка фоновой очистки записей:", err);
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", resolveTrustProxy());

  app.use(securityHeadersMiddleware);
  // Three flood layers run before any JSON parsing or SQLite work:
  // 1) all HTTP requests per IP (static files included),
  // 2) all API-like requests per IP (including the public ICS feed),
  // 3) the two 6 MB photo routes per IP.
  // Every layer has its own map, so exhausting one does not stop the others.
  const trafficLimiter = createSlidingWindowLimiter(
    rateLimits.trafficTotal,
    enableRateLimit
  );
  const apiTotalLimiter = createSlidingWindowLimiter(
    rateLimits.apiTotal,
    enableRateLimit
  );
  const uploadBodyLimiter = createSlidingWindowLimiter(
    rateLimits.apiUpload,
    enableRateLimit
  );
  app.use(trafficLimiter);
  app.use((req, res, next) => {
    if (!isRateLimitedApiPath(req.path)) {
      next();
      return;
    }
    apiTotalLimiter(req, res, next);
  });
  app.use((req, res, next) => {
    if (req.method !== "POST" || !isLargeJsonUploadPath(req.path)) {
      next();
      return;
    }
    uploadBodyLimiter(req, res, next);
  });
  // Reject cross-origin API traffic before spending CPU on JSON parsing.
  app.use(originPolicyMiddleware);
  // Photos travel as base64 JSON like avatars. Only the two upload routes get a
  // larger body ceiling; every other endpoint keeps the small 256 KB limit.
  // `inflate: false` keeps compressed bodies (and gzip bombs) out of the API:
  // the SPA always sends plain JSON, and unauthenticated decompression would be
  // a cheap CPU amplification vector even with the byte limit.
  const smallJson = express.json({ limit: "256kb", strict: true, inflate: false });
  const largeJson = express.json({ limit: "6mb", strict: true, inflate: false });
  app.use((req, res, next) => {
    const isImageUpload = req.method === "POST" && isLargeJsonUploadPath(req.path);
    return (isImageUpload ? largeJson : smallJson)(req, res, next);
  });
  app.use(cookieParserMiddleware);

  // Public security contact, as recommended by RFC 9116. Keeping it as an
  // explicit route prevents the SPA fallback from returning index.html for
  // /.well-known/security.txt (and the static dotfile guard would block it).
  const SECURITY_TXT = [
    "Contact: https://github.com/wisoqu/Interactive-calendar/security/advisories/new",
    "Expires: 2027-11-28T23:59:59.000Z",
    "Preferred-Languages: ru, en",
    "",
  ].join("\n");
  const handleSecurityTxt = (_req: Request, res: Response) => {
    res.type("text/plain").setHeader("Cache-Control", "public, max-age=3600");
    res.send(SECURITY_TXT);
  };

  // Healthcheck Endpoints
  const handleHealth = (_req: Request, res: Response) => {
    res.json({ status: "healthy", timestamp: new Date().toISOString() });
  };

  const handleDbHealth = (_req: Request, res: Response) => {
    try {
      sqliteDb.prepare("SELECT 1 as ok").get();
      res.json({
        status: "healthy",
        database: "sqlite",
        connection: "ok",
        schema_version: getSchemaVersion(sqliteDb),
      });
    } catch {
      res.status(500).json({ status: "unhealthy", database: "sqlite", connection: "failed" });
    }
  };

  // `req.route.path` is part of the bucket key, so these four checks have
  // independent budgets even though they share one limiter map.
  const healthReadLimiter = createRouteRateLimiter(rateLimits.apiRouteRead, enableRateLimit);
  app.get("/health", healthReadLimiter, handleHealth);
  app.get("/api/health", healthReadLimiter, handleHealth);
  app.get("/health/db", healthReadLimiter, handleDbHealth);
  app.get("/api/health/db", healthReadLimiter, handleDbHealth);
  app.get("/security.txt", healthReadLimiter, handleSecurityTxt);
  app.get("/.well-known/security.txt", healthReadLimiter, handleSecurityTxt);

  // Domain Routers
  const authRouter = createAuthRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
    avatarDir: path.join(path.dirname(dbPath), "avatars"),
    uploadDir,
    onResetCodeGenerated: options.onResetCodeGenerated,
    onEmailVerificationCode: options.onEmailVerificationCode,
  });

  const classroomRouter = createClassroomRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
    uploadDir,
  });
  const boardRouter = createBoardRouter({ db: sqliteDb, enableRateLimit, rateLimits });
  const storeFilesRouter = createStoreFilesRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
    uploadDir,
  });

  app.use("/auth", authRouter);
  app.use("/api/auth", authRouter);
  const directMessageRouter = createDirectMessageRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
  });

  const pushRouter = createPushRouter({ db: sqliteDb, enableRateLimit, rateLimits });
  app.use("/push", pushRouter);
  app.use("/api/push", pushRouter);

  const calendarFeedRouter = createCalendarFeedRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
  });
  app.use("/api/calendar", calendarFeedRouter);
  const icsRouter = createIcsRouter({ db: sqliteDb, enableRateLimit, rateLimits });
  app.use("/ics", icsRouter);

  const stopReminderScheduler =
    options.enableReminderScheduler === false
      ? () => undefined
      : startReminderScheduler(sqliteDb);
  const stopBirthdayScheduler =
    options.enableReminderScheduler === false
      ? () => undefined
      : startBirthdayScheduler(sqliteDb);
  // ICS subscriptions are refreshed in the background so a person never has to
  // press "sync" after adding a Google/Outlook/Yandex address.
  const stopCalendarSyncScheduler =
    options.enableReminderScheduler === false
      ? () => undefined
      : startCalendarSyncScheduler(sqliteDb);
  const stopTelegramScheduler =
    options.enableReminderScheduler === false
      ? () => undefined
      : startTelegramScheduler(sqliteDb);

  app.use("/classrooms", classroomRouter);
  app.use("/api/classrooms", classroomRouter);
  app.use("/classrooms", boardRouter);
  app.use("/api/classrooms", boardRouter);
  app.use("/classrooms", storeFilesRouter);
  app.use("/api/classrooms", storeFilesRouter);
  app.use("/dm", directMessageRouter);
  app.use("/api/dm", directMessageRouter);

  const myCalendarRouter = createMyCalendarRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
  });
  app.use("/api/my", myCalendarRouter);

  const telegramRouter = createTelegramRouter({
    db: sqliteDb,
    enableRateLimit,
    rateLimits,
    ...(options.telegramFetcher ? { fetcher: options.telegramFetcher } : {}),
  });
  app.use("/api/telegram", telegramRouter);

  // Unknown API routes return clean JSON 404 instead of SPA index.html
  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({
      code: "NOT_FOUND",
      detail: "Запрашиваемый API-маршрут не найден.",
    });
  });

  // Global JSON error handler
  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status = typeof err?.status === "number" ? err.status : 500;
    if (status >= 500) {
      console.error("[API ERROR]", err);
    } else {
      console.warn(`[API REJECTED ${status}] ${err?.type || err?.name || "BadRequest"}: ${err?.message || ""}`);
    }
    if (status === 400) {
      res.status(400).json({
        code: "INVALID_JSON",
        detail: "Некорректный формат данных запроса.",
      });
      return;
    }
    if (status === 413) {
      res.status(413).json({
        code: "PAYLOAD_TOO_LARGE",
        detail: "Размер запроса превышает допустимый предел.",
      });
      return;
    }
    if (status === 415) {
      res.status(415).json({
        code: "UNSUPPORTED_ENCODING",
        detail: "Сжатые тела запросов не поддерживаются. Отправьте обычный JSON.",
      });
      return;
    }
    res.status(status).json({
      code: "SERVER_ERROR",
      detail: "Внутренняя ошибка сервера при обработке запроса.",
    });
  });

  // Attach Vite middleware in development (dynamic import so production does NOT need Vite)
  // or serve prebuilt static dist in production
  if (attachFrontend) {
    if (process.env.NODE_ENV !== "production") {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: "spa",
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.join(process.cwd(), "dist");
      const indexPath = path.join(distPath, "index.html");

      // Never serve the Node bundle, source maps or dotfiles from the static
      // root, even through path traversal / percent-encoded variants.
      app.use((req, res, next) => {
        if (isSensitiveStaticPath(req.path)) {
          res.setHeader("Cache-Control", "no-store");
          res.status(404).type("text/plain").send("Not found");
          return;
        }
        next();
      });

      app.use(
        express.static(distPath, {
          dotfiles: "deny",
          index: ["index.html"],
          setHeaders: (res, filePath) => {
            if (path.basename(filePath) === "index.html") {
              res.setHeader("Cache-Control", "no-cache");
            } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            } else {
              res.setHeader("Cache-Control", "public, max-age=86400");
            }
          },
        })
      );
      // Express 5 dropped the bare "*" path; "{*splat}" matches every route,
      // including "/", and hands the client-side router its deep link.
      app.get("/{*splat}", (_req, res) => {
        if (!fs.existsSync(indexPath)) {
          res.status(503).send("Frontend build (dist/index.html) not found. Run `npm run build`.");
          return;
        }
        res.setHeader("Cache-Control", "no-cache");
        res.sendFile(indexPath);
      });
    }
  }

  return {
    app,
    sqliteDb,
    close: () => {
      clearInterval(cleanupTimer);
      stopReminderScheduler();
      stopBirthdayScheduler();
      stopCalendarSyncScheduler();
      stopTelegramScheduler();
      try {
        sqliteDb.close();
      } catch {
        // Already closed
      }
    },
  };
}

async function startServer() {
  // An unusable TRUST_PROXY must stop the boot with the variable named, not
  // surface later as strange client IPs in the rate limiter.
  try {
    resolveTrustProxy();
  } catch (err) {
    console.error(`[Config] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  const instance = await createServerApp();
  const server = instance.app.listen(DEFAULT_PORT, LISTEN_HOST, () => {
    console.log(`Workspace server running on http://${LISTEN_HOST}:${DEFAULT_PORT}`);
  });
  // Slowloris / oversized-header protection even when the app is published
  // directly on IP:3000 without the Nginx profile.
  server.headersTimeout = 15_000;
  server.requestTimeout = 60_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 100;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Получен сигнал ${signal}, завершаем работу...`);
    server.close(() => {
      instance.close();
      process.exit(0);
    });
    // Force exit if connections hang longer than 5s
    setTimeout(() => {
      instance.close();
      process.exit(1);
    }, 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  // Node 15+ terminates the process on an unhandled rejection. A self-hosted
  // school instance must not go offline because one background promise failed
  // (a push provider hiccup, a SQLite busy error inside a fire-and-forget
  // notification): log it and keep serving. An uncaught exception can leave
  // the process in an unknown state, so that one still shuts down cleanly and
  // lets the container restart policy bring it back.
  process.on("unhandledRejection", (reason) => {
    console.error("[Server] Необработанный отказ промиса, сервер продолжает работу:", reason);
  });
  process.on("uncaughtException", (error) => {
    console.error("[Server] Необработанное исключение, перезапуск:", error);
    shutdown("uncaughtException");
  });
}

if (process.env.DISABLE_AUTO_LISTEN !== "1") {
  startServer().catch((err) => {
    console.error("Failed to start Workspace server:", err);
    process.exit(1);
  });
}
