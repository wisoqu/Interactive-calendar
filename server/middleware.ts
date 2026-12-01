import path from "node:path";
import type { CookieOptions, NextFunction, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { avatarUrlFor, ensureOwnerMembership, getClassroomWithMeta } from "./db.ts";
import { hashSessionToken } from "./crypto.ts";
import { touchPresence } from "./presence.ts";
import type {
  AppRequest,
  MemberRecord,
  MemberRole,
  RateLimitConfig,
  RateLimitRule,
  SessionRecord,
  UserRecord,
} from "./types.ts";

export const SESSION_COOKIE_NAME = "session_id";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function envPositiveInt(name: string, fallback: number): number {
  const parsed = parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Sliding-window limits. Keying strategy matters for shared networks: dozens
 * of users often share one NAT/public IP, so account-scoped routes are keyed by
 * the submitted username/email and invite-code joins by the authenticated user.
 * Optional RATE_LIMIT_*_MAX env variables let administrators tune the limits.
 */
export const DEFAULT_RATE_LIMITS: RateLimitConfig = {
  login: { windowMs: 15 * 60 * 1000, max: envPositiveInt("RATE_LIMIT_LOGIN_MAX", 20) },
  // A username-scoped limit alone can be bypassed with credential stuffing
  // (one password, thousands of different logins). These two caps are per IP:
  // one counts every attempt, the other only failed credentials.
  // NAT-friendly ceilings: a school normally has hundreds of legitimate
  // attempts per 15 minutes. Targeted per-account protection stays at 20.
  loginIp: { windowMs: 15 * 60 * 1000, max: envPositiveInt("RATE_LIMIT_LOGIN_IP_MAX", 600) },
  loginFailure: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_LOGIN_FAIL_MAX", 200),
  },
  register: { windowMs: 60 * 60 * 1000, max: envPositiveInt("RATE_LIMIT_REGISTER_MAX", 50) },
  resetRequest: { windowMs: 15 * 60 * 1000, max: envPositiveInt("RATE_LIMIT_RESET_REQUEST_MAX", 5) },
  resetConfirm: { windowMs: 15 * 60 * 1000, max: envPositiveInt("RATE_LIMIT_RESET_CONFIRM_MAX", 15) },
  joinClassroom: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_JOIN_MAX", 25),
  },
  chatMessage: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_CHAT_MAX", 30),
  },
};

/** Normalizes an arbitrary request body field (username/email) for use as a limiter key. */
export function bodyFieldKey(field: string): (req: Request) => string {
  return (req) => {
    const raw = (req.body as Record<string, unknown> | undefined)?.[field];
    return typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 254) : "";
  };
}

/** API namespaces (including legacy root aliases) that are same-origin only. */
export function isApiPath(requestPath: string): boolean {
  // Express routing is case-insensitive by default, so the guard must be too;
  // otherwise `/API/auth/login` would bypass the origin policy. Decode percent
  // escapes and treat malformed escapes as API (fail closed).
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\\/g, "/").toLowerCase();
  return ["/api", "/auth", "/classrooms", "/dm", "/health"].some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

/** Canonical `scheme://host[:port]` for the request, including a trusted proxy's scheme. */
function requestOrigin(req: Request): string | null {
  const host = req.get("host");
  if (!host) return null;
  try {
    return new URL(`${isSecureRequest(req) ? "https:" : "http:"}//${host}`).origin.toLowerCase();
  } catch {
    return null;
  }
}

function normalizedOrigin(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Same-origin policy for the JSON API. The project is a single-origin SPA and
 * does not need CORS at all, so cross-origin reads/writes and preflights are
 * rejected instead of being reflected in `Access-Control-Allow-Origin`.
 *
 * This also replaces the old CSRF-only check: `Origin` is validated on every
 * API request (including GET/OPTIONS), while `Referer` remains a fallback for
 * state-changing requests from older browsers.
 */
export const originPolicyMiddleware: RequestHandler = (req, res, next) => {
  if (!isApiPath(req.path)) {
    next();
    return;
  }

  res.append("Vary", "Origin");
  const expected = requestOrigin(req);
  const originHeader = req.headers.origin;

  if (typeof originHeader === "string" && originHeader.trim()) {
    if (!expected || normalizedOrigin(originHeader) !== expected) {
      res.status(403).json({
        code: "CORS_REJECTED",
        detail: "Запросы к API разрешены только с этого же источника.",
      });
      return;
    }
  }

  if (req.method === "OPTIONS") {
    // Same-origin preflights are harmless; cross-origin requests were rejected
    // above. Never emit Access-Control-Allow-* headers.
    res.setHeader("Allow", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    res.status(204).end();
    return;
  }

  const method = req.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    const refererHeader = req.headers.referer;
    if (
      !originHeader &&
      typeof refererHeader === "string" &&
      refererHeader.trim() &&
      (!expected || normalizedOrigin(refererHeader) !== expected)
    ) {
      res.status(403).json({
        code: "CSRF_REJECTED",
        detail: "Запрос отклонен политикой безопасности источника (CSRF).",
      });
      return;
    }
  }

  next();
};

/**
 * Production static files must never expose the Node bundle or source maps.
 * Normalisation catches `/assets/../server.cjs` and percent-encoded variants.
 */
export function isSensitiveStaticPath(requestPath: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return true;
  }
  const normalized = path.posix.normalize(decoded.replace(/\\/g, "/"));
  const normalizedLower = normalized.toLowerCase();
  if (
    normalizedLower === "/server.cjs" ||
    normalizedLower.startsWith("/server.cjs/") ||
    /\.map$/i.test(normalizedLower)
  ) {
    return true;
  }
  const basename = path.posix.basename(normalizedLower);
  if (
    [
      "config.json",
      "package.json",
      "package-lock.json",
      "dockerfile",
      "docker-compose.yml",
      "docker-compose.yaml",
    ].includes(basename)
  ) {
    return true;
  }
  return normalized.split("/").some((segment) => segment.startsWith("."));
}

/**
 * Returns true when the request reached Express over HTTPS, either directly
 * (TLS-terminated by Node) or through a trusted reverse proxy that sent
 * `X-Forwarded-Proto: https` (Nginx in the official install script).
 */
export function isSecureRequest(req: Request): boolean {
  if (req.secure) {
    return true;
  }
  // Only honor X-Forwarded-Proto when proxy trust is explicitly enabled.
  // With TRUST_PROXY=0 (app published directly on IP:3000) a client-supplied
  // header must not influence cookie security or HSTS decisions.
  const trustProxy = req.app?.get?.("trust proxy");
  if (!trustProxy) {
    return false;
  }
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protoHeader = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  return (
    typeof protoHeader === "string" &&
    protoHeader.split(",")[0].trim().toLowerCase() === "https"
  );
}

export const securityHeadersMiddleware: RequestHandler = (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  // Keep the script policy strict in production: Vite emits one external module
  // and index.html has no inline handlers. Development keeps 'unsafe-inline'
  // for Vite's React-refresh preamble. Styles/fonts stay open so the optional
  // Google Fonts sheet does not need a second policy.
  const csp = [
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    ...(process.env.NODE_ENV === "production" ? ["script-src 'self'"] : []),
  ].join("; ");
  res.setHeader("Content-Security-Policy", csp);
  if (isApiPath(req.path)) {
    res.setHeader("Cache-Control", "no-store, max-age=0");
  }
  // Only advertise HSTS over an actual HTTPS connection (never over plain HTTP,
  // where browsers would otherwise cache the upgrade and lock users out).
  if (isSecureRequest(req)) {
    res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
  next();
};

export const cookieParserMiddleware: RequestHandler = (req, _res, next) => {
  const list: Record<string, string> = {};
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    cookieHeader.split(";").forEach((cookie) => {
      const eqIdx = cookie.indexOf("=");
      if (eqIdx === -1) return;
      const key = cookie.slice(0, eqIdx).trim();
      const rawVal = cookie.slice(eqIdx + 1).trim();
      if (!key) return;
      try {
        list[key] = decodeURIComponent(rawVal);
      } catch {
        list[key] = rawVal;
      }
    });
  }
  (req as AppRequest).cookies = list;
  next();
};

export function getCookieOptions(req: Request, includeMaxAge = true): CookieOptions {
  const options: CookieOptions = {
    httpOnly: true,
    sameSite: "strict",
    secure: isSecureRequest(req),
    path: "/",
  };

  if (includeMaxAge) {
    options.maxAge = SESSION_TTL_MS;
  }

  return options;
}


const MAX_TRACKED_RATE_LIMIT_KEYS = 20_000;

export function createRateLimiter(
  rule: RateLimitRule,
  enabled: boolean,
  keyFn?: (req: Request) => string
): RequestHandler {
  if (!enabled) {
    return (_req, _res, next) => next();
  }

  const hits = new Map<string, number[]>();
  let lastPrune = Date.now();

  return (req, res, next) => {
    const now = Date.now();
    const cutoff = now - rule.windowMs;

    if (now - lastPrune > Math.max(60_000, rule.windowMs)) {
      for (const [key, timestamps] of hits.entries()) {
        const fresh = timestamps.filter((t) => t > cutoff);
        if (fresh.length === 0) {
          hits.delete(key);
        } else {
          hits.set(key, fresh);
        }
      }
      lastPrune = now;
    }

    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const key = keyFn ? `${clientIp}:${keyFn(req)}` : clientIp;
    const prev = hits.get(key) || [];
    const recent = prev.filter((t) => t > cutoff);

    if (recent.length >= rule.max) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + rule.windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        code: "RATE_LIMITED",
        detail: "Слишком много попыток. Повторите запрос позже.",
      });
      return;
    }

    recent.push(now);
    hits.set(key, recent);
    if (hits.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      const oldestKey = hits.keys().next().value;
      if (typeof oldestKey === "string" && oldestKey !== key) hits.delete(oldestKey);
    }
    next();
  };
}

/**
 * Per-IP guard for failed credentials. Unlike `createRateLimiter`, it records
 * only actual password failures, so a class behind one NAT can still log in
 * successfully after a few typing mistakes. Once the failure budget is spent,
 * all login attempts from that IP get 429 with `Retry-After` until the oldest
 * failure leaves the sliding window.
 */
export interface LoginFailureGate {
  middleware: RequestHandler;
  /** Seconds until the failure budget frees up, or 0 when not blocked. */
  retryAfterSeconds(req: Request): number;
  recordFailure(req: Request): void;
}

export function createLoginFailureGate(
  rule: RateLimitRule,
  enabled: boolean
): LoginFailureGate {
  const failures = new Map<string, number[]>();
  let lastPrune = Date.now();

  const prune = (now: number) => {
    const cutoff = now - rule.windowMs;
    for (const [key, timestamps] of failures.entries()) {
      const fresh = timestamps.filter((timestamp) => timestamp > cutoff);
      if (fresh.length === 0) failures.delete(key);
      else failures.set(key, fresh);
    }
    if (failures.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      const oldestKey = failures.keys().next().value;
      if (typeof oldestKey === "string") failures.delete(oldestKey);
    }
  };

  const middleware: RequestHandler = (req, res, next) => {
    if (!enabled) {
      next();
      return;
    }
    const now = Date.now();
    if (now - lastPrune > 60_000) {
      prune(now);
      lastPrune = now;
    }
    const key = clientIp(req);
    const recent = (failures.get(key) || []).filter((timestamp) => timestamp > now - rule.windowMs);
    if (recent.length >= rule.max) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((recent[0] + rule.windowMs - now) / 1000)
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        code: "RATE_LIMITED",
        detail: "Слишком много неудачных попыток входа. Повторите позже.",
      });
      return;
    }
    next();
  };

  return {
    middleware,
    retryAfterSeconds(req: Request): number {
      if (!enabled) return 0;
      const now = Date.now();
      const recent = (failures.get(clientIp(req)) || []).filter(
        (timestamp) => timestamp > now - rule.windowMs
      );
      if (recent.length < rule.max) return 0;
      return Math.max(1, Math.ceil((recent[0] + rule.windowMs - now) / 1000));
    },
    recordFailure(req: Request) {
      if (!enabled) return;
      const now = Date.now();
      const cutoff = now - rule.windowMs;
      const key = clientIp(req);
      const recent = (failures.get(key) || []).filter((timestamp) => timestamp > cutoff);
      recent.push(now);
      failures.set(key, recent);
      if (failures.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
        prune(now);
        lastPrune = now;
      }
    },
  };
}

export function extractSessionCookie(req: AppRequest): string | undefined {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === "string" && cookieToken.trim()) {
    return cookieToken.trim();
  }
  return undefined;
}

export function createAuthenticateUser(db: Database.Database): RequestHandler {
  return (rawReq: Request, res: Response, next: NextFunction) => {
    const req = rawReq as AppRequest;
    const sessionId = extractSessionCookie(req);

    if (!sessionId) {
      res.status(401).json({
        code: "UNAUTHORIZED",
        detail: "Требуется авторизация (отсутствует сессия).",
      });
      return;
    }

    const tokenHash = hashSessionToken(sessionId);
    let session = db
      .prepare("SELECT * FROM sessions WHERE session_id = ? AND revoked_at IS NULL")
      .get(tokenHash) as SessionRecord | undefined;

    // Backward compatibility: sessions created before token hashing are
    // upgraded transparently on their next request.
    if (!session) {
      const legacy = db
        .prepare("SELECT * FROM sessions WHERE session_id = ? AND revoked_at IS NULL")
        .get(sessionId) as SessionRecord | undefined;
      if (legacy) {
        db.prepare("UPDATE sessions SET session_id = ? WHERE id = ?").run(tokenHash, legacy.id);
        legacy.session_id = tokenHash;
        session = legacy;
      }
    }

    if (!session) {
      res.status(401).json({
        code: "UNAUTHORIZED",
        detail: "Сессия недействительна или завершена.",
      });
      return;
    }

    if (new Date(session.expires_at).getTime() < Date.now()) {
      res.status(401).json({
        code: "SESSION_EXPIRED",
        detail: "Срок действия сессии истек. Войдите снова.",
      });
      return;
    }

    const user = db.prepare("SELECT * FROM users WHERE id = ?").get(session.user_id) as
      | UserRecord
      | undefined;

    if (!user) {
      res.status(401).json({
        code: "UNAUTHORIZED",
        detail: "Пользователь сессии не найден.",
      });
      return;
    }

    const presence = touchPresence(db, user.id);
    req.sessionId = session.session_id;
    req.user = {
      id: user.id,
      username: user.username,
      display_name: user.display_name || user.username,
      email: user.email || undefined,
      avatar_url: avatarUrlFor(user.id, user.avatar_version),
      last_seen_at: presence || user.last_seen_at || null,
      bio: user.bio || null,
      birth_date: user.birth_date || null,
      birthday_visible: Number(user.birthday_visible ?? 1) === 1,
      telegram_username: user.telegram_username || null,
      onboarding_completed: Boolean(user.onboarding_completed_at),
    };
    next();
  };
}

export function createLoadClassroomMember(db: Database.Database): RequestHandler {
  return (rawReq: Request, res: Response, next: NextFunction) => {
    const req = rawReq as AppRequest;
    const classroomId = req.params.classroom_id;
    const classroom = getClassroomWithMeta(db, classroomId);

    if (!classroom) {
      res.status(404).json({
        code: "CLASSROOM_NOT_FOUND",
        detail: "Класс не найден.",
      });
      return;
    }

    const userId = req.user!.id;
    if (classroom.owner_id === userId) {
      ensureOwnerMembership(db, classroom);
    }

    const membership = db
      .prepare("SELECT * FROM members WHERE user_id = ? AND classroom_id = ?")
      .get(userId, classroom.id) as MemberRecord | undefined;

    if (!membership) {
      res.status(403).json({
        code: "NOT_A_MEMBER",
        detail: "Вы не состоите в этой группе.",
      });
      return;
    }

    req.classroom = classroom;
    req.callerMembership = membership;
    req.callerRole = classroom.owner_id === userId ? "owner" : membership.role;
    next();
  };
}

export function requireClassroomRole(allowedRoles: MemberRole[], ownerOnlyDetail?: string): RequestHandler {
  const isOwnerOnly = allowedRoles.length === 1 && allowedRoles[0] === "owner";
  return (rawReq: Request, res: Response, next: NextFunction) => {
    const req = rawReq as AppRequest;
    if (!req.callerRole || !allowedRoles.includes(req.callerRole)) {
      res.status(403).json({
        code: isOwnerOnly ? "FORBIDDEN_OWNER_ONLY" : "FORBIDDEN",
        detail:
          ownerOnlyDetail ||
          (isOwnerOnly
            ? "Это действие доступно только владельцу группы."
            : "Недостаточно прав для выполнения этого действия."),
      });
      return;
    }
    next();
  };
}
