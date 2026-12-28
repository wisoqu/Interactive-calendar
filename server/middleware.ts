import path from "node:path";
import type {
  CookieOptions,
  NextFunction,
  Request,
  RequestHandler,
  Response,
  Router,
} from "express";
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
  // A single IP may open a page and load its assets many times; this ceiling
  // only stops machine-gun floods, including requests for static files.
  trafficTotal: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_TRAFFIC_MAX", 3000),
  },
  // Enforced before express.json, so a flood cannot spend CPU on parsing.
  apiTotal: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_API_TOTAL_MAX", 1800),
  },
  // The two photo routes accept up to 6 MB. Sixty upload attempts per IP per
  // 15 minutes is far above normal use but caps parsing bandwidth hard.
  apiUpload: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_UPLOAD_MAX", 60),
  },
  // Each route has its own bucket inside these maps, so exhausting one endpoint
  // (for example the public health check) never consumes another endpoint's
  // budget. A shared school NAT is expected: hundreds of normal requests per 15
  // minutes stay well below these ceilings.
  apiRouteRead: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_ROUTE_READ_MAX", 600),
  },
  apiRouteWrite: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_ROUTE_WRITE_MAX", 120),
  },
  // A stolen session must not become an unlimited API budget just because the
  // attacker rotates IP addresses. Applied per account after authentication.
  apiAccount: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_ACCOUNT_MAX", 600),
  },
  avatarRead: {
    windowMs: 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_AVATAR_READ_MAX", 240),
  },
  createClassroom: {
    windowMs: 60 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_CREATE_GROUP_MAX", 10),
  },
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
  resetConfirmIp: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_RESET_CONFIRM_IP_MAX", 60),
  },
  // Confirming an address is rare, but the availability check runs while a
  // person types. The per-account budget guards against guessing a 6-digit code;
  // the per-IP budgets keep one host from probing hundreds of addresses.
  emailCheck: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_EMAIL_CHECK_MAX", 60),
  },
  emailVerify: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_EMAIL_VERIFY_MAX", 20),
  },
  emailVerifyIp: {
    windowMs: 15 * 60 * 1000,
    max: envPositiveInt("RATE_LIMIT_EMAIL_VERIFY_IP_MAX", 60),
  },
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
  return ["/api", "/auth", "/classrooms", "/dm", "/push", "/health"].some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

/** API-like surfaces protected by the global API budget. `/ics` is public and
 * deliberately not in `isApiPath` (calendar clients send no Origin), but it is
 * still expensive and must be counted by the API flood guard. */
export function isRateLimitedApiPath(requestPath: string): boolean {
  if (isApiPath(requestPath)) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return true;
  }
  const normalized = decoded.replace(/\\/g, "/").toLowerCase();
  return normalized === "/ics" || normalized.startsWith("/ics/");
}

/**
 * The only two routes that accept a 6 MB base64 photo. This helper is shared by
 * the pre-parser limiter and the JSON parser selector so they can never drift
 * apart. Matching mirrors Express: case-insensitive, optional trailing slash and
 * legacy non-`/api` mount.
 */
export function isLargeJsonUploadPath(requestPath: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return false;
  }
  const normalized = decoded.replace(/\\/g, "/").toLowerCase();
  if (/^\/api\/my\/import\/ics\/?$/.test(normalized)) return true;
  return /^\/(?:api\/)?classrooms\/[^/]+\/(?:chat\/messages|schedule|files)\/?$/.test(normalized);
}

function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

interface ParsedOrigin {
  origin: string;
  host: string;
  protocol: "http:" | "https:";
}

function firstHeaderValue(value: string | string[] | null | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string") return null;
  const first = raw.split(",")[0]?.trim();
  return first || null;
}

/** Parses a Host / X-Forwarded-Host value without accepting paths or credentials. */
function normalizedHost(value: string | string[] | null | undefined): string | null {
  const raw = firstHeaderValue(value);
  if (!raw) return null;
  try {
    const parsed = new URL(`http://${raw}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

function parseOrigin(value: string): ParsedOrigin | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return {
      origin: parsed.origin.toLowerCase(),
      host: parsed.host.toLowerCase(),
      protocol: parsed.protocol,
    };
  } catch {
    return null;
  }
}

/**
 * Canonical origin for this request. A trusted proxy may expose the original
 * public host in X-Forwarded-Host when it rewrites Host for the upstream, while
 * the scheme comes from X-Forwarded-Proto (via isSecureRequest).
 */
function requestOrigin(req: Request): ParsedOrigin | null {
  let host = normalizedHost(req.get("host"));
  if (req.app?.get?.("trust proxy")) {
    host = normalizedHost(req.headers["x-forwarded-host"]) ?? host;
  }
  if (!host) return null;
  const protocol = isSecureRequest(req) ? "https:" : "http:";
  return parseOrigin(`${protocol}//${host}`);
}

/**
 * Reverse proxies commonly terminate TLS and forward plain HTTP to the app, so
 * the request looks like `http://calendar.example` while the browser correctly
 * sends `Origin: https://calendar.example`. Both are the same public host; only
 * the hop between the proxy and Node is unencrypted. Accept that one-way
 * (HTTPS Origin on an HTTP upstream) upgrade, but never the reverse: an HTTP
 * page on the same host must not be able to call an HTTPS API.
 *
 * For proxies that rewrite Host as well, ALLOWED_ORIGINS is an explicit,
 * comma-separated allowlist of exact public origins (no wildcards).
 */
function configuredOrigins(): Set<string> {
  const raw = process.env.ALLOWED_ORIGINS?.trim();
  if (!raw) return new Set();
  const allowed = new Set<string>();
  for (const value of raw.split(",")) {
    const parsed = parseOrigin(value.trim());
    if (parsed) allowed.add(parsed.origin);
  }
  return allowed;
}

function isAllowedOrigin(req: Request, value: string): boolean {
  const actual = parseOrigin(value.trim());
  if (!actual) return false;
  if (configuredOrigins().has(actual.origin)) return true;

  const expected = requestOrigin(req);
  if (!expected) return false;
  if (actual.origin === expected.origin) return true;
  return (
    actual.host === expected.host &&
    actual.protocol === "https:" &&
    expected.protocol === "http:"
  );
}

/**
 * Same-origin policy for the JSON API. The project is a single-origin SPA and
 * does not need CORS at all, so cross-origin reads/writes and preflights are
 * rejected instead of being reflected in `Access-Control-Allow-Origin`.
 *
 * This also replaces the old CSRF-only check: `Origin` is validated on every
 * API request (including GET/OPTIONS), while `Referer` remains a fallback for
 * state-changing requests from older browsers. Scheme upgrades through a
 * TLS-terminating proxy are accepted; host mismatches still require an explicit
 * ALLOWED_ORIGINS entry.
 */
export const originPolicyMiddleware: RequestHandler = (req, res, next) => {
  if (!isApiPath(req.path)) {
    next();
    return;
  }

  res.append("Vary", "Origin");
  const originHeader = req.headers.origin;

  if (typeof originHeader === "string" && originHeader.trim()) {
    if (!isAllowedOrigin(req, originHeader)) {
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
      !isAllowedOrigin(req, refererHeader)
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
  if (
    typeof protoHeader === "string" &&
    protoHeader.split(",")[0].trim().toLowerCase() === "https"
  ) {
    return true;
  }
  // Some tunnels and provider-level proxies terminate TLS and forward plain
  // HTTP without X-Forwarded-Proto. An installation that declares an HTTPS
  // public origin is still served to the browser over TLS, so cookies must be
  // Secure and HSTS may be advertised: otherwise the edge certificate would
  // protect the transport while the cookie travelled without the flag.
  return /^https:\/\//i.test((process.env.PUBLIC_ORIGIN || "").trim());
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

interface CompactWindow {
  windowStart: number;
  count: number;
  previous: number;
}

function rateLimitSubject(
  req: Request,
  keyFn: ((req: Request) => string) | undefined,
  keyOnly: boolean
): string {
  const ip = clientIp(req);
  if (!keyFn) return ip;
  return keyOnly ? keyFn(req) : `${ip}:${keyFn(req)}`;
}

function evictCompactBuckets(
  buckets: Map<string, CompactWindow>,
  now: number,
  windowMs: number,
  keep?: string
): void {
  for (const [key, bucket] of buckets.entries()) {
    if (key !== keep && bucket.windowStart + 2 * windowMs < now) {
      buckets.delete(key);
    }
  }
  while (buckets.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
    const candidate = [...buckets.keys()].find((key) => key !== keep);
    if (candidate === undefined) break;
    buckets.delete(candidate);
  }
}

export interface RateLimiterOptions {
  /**
   * When true, the key function result is used as-is instead of being prefixed
   * with the client IP. Authenticated routes use this so a distributed client
   * cannot reset its account budget by rotating addresses.
   */
  keyOnly?: boolean;
}

export function createRateLimiter(
  rule: RateLimitRule,
  enabled: boolean,
  keyFn?: (req: Request) => string,
  options?: RateLimiterOptions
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
    const key = keyFn
      ? options?.keyOnly
        ? keyFn(req)
        : `${clientIp}:${keyFn(req)}`
      : clientIp;
    const prev = hits.get(key) || [];
    const recent = prev.filter((t) => t > cutoff);

    if (recent.length >= rule.max) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + rule.windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("Cache-Control", "no-store");
      res.status(429).json({
        code: "RATE_LIMITED",
        detail: "Слишком много попыток. Повторите запрос позже.",
      });
      return;
    }

    recent.push(now);
    hits.set(key, recent);
    if (hits.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      // Drop expired buckets first; this is cheaper and fairer than evicting an
      // arbitrary still-active key, which used to reset someone else's budget.
      for (const [candidate, timestamps] of hits.entries()) {
        if (candidate !== key && timestamps.every((timestamp) => timestamp <= cutoff)) {
          hits.delete(candidate);
        }
      }
      while (hits.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
        // Skip the caller's own bucket instead of stopping at it: the current
        // key is often the oldest one, and breaking there left the map above
        // the cap for good.
        const victim = [...hits.keys()].find((candidate) => candidate !== key);
        if (victim === undefined) break;
        hits.delete(victim);
      }
    }
    next();
  };
}

/**
 * Memory-flat sliding-window limiter for high-volume guards. A timestamp array
 * for a 3000/min bucket costs thousands of numbers per IP; an attacker cycling
 * addresses could turn that into a heap-exhaustion vector. Two adjacent window
 * counters give the same practical protection in O(1) memory per key.
 *
 * The estimate is `previous * remaining_fraction + current`; it is an
 * approximation, but it preserves both the burst ceiling and gradual refill
 * without ever storing more than three numbers per key.
 */
export function createSlidingWindowLimiter(
  rule: RateLimitRule,
  enabled: boolean,
  keyFn?: (req: Request) => string,
  options?: RateLimiterOptions
): RequestHandler {
  if (!enabled) {
    return (_req, _res, next) => next();
  }

  const buckets = new Map<string, CompactWindow>();
  let lastPrune = Date.now();

  return (req, res, next) => {
    const now = Date.now();
    if (now - lastPrune > Math.max(60_000, rule.windowMs)) {
      evictCompactBuckets(buckets, now, rule.windowMs);
      lastPrune = now;
    }

    const key = rateLimitSubject(req, keyFn, options?.keyOnly === true);
    const windowStart = Math.floor(now / rule.windowMs) * rule.windowMs;
    let bucket = buckets.get(key);
    if (!bucket || bucket.windowStart !== windowStart) {
      const previous =
        bucket && bucket.windowStart === windowStart - rule.windowMs ? bucket.count : 0;
      bucket = { windowStart, count: 0, previous };
    }

    const elapsed = now - windowStart;
    const previousWeight = Math.max(0, 1 - elapsed / rule.windowMs);
    const estimated = bucket.previous * previousWeight + bucket.count;
    if (estimated >= rule.max) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((windowStart + rule.windowMs - now) / 1000)
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("Cache-Control", "no-store");
      res.status(429).json({
        code: "RATE_LIMITED",
        detail: "Слишком много запросов. Повторите позже.",
      });
      return;
    }

    bucket.count += 1;
    buckets.set(key, bucket);
    if (buckets.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      evictCompactBuckets(buckets, now, rule.windowMs, key);
    }
    next();
  };
}

/**
 * Account-scoped budget. Callers place it after `authenticateUser`, so the key
 * is the account id and not the client IP. This is the layer that survives a
 * stolen cookie used from a rotating pool of addresses.
 */
export function createAccountRateLimiter(
  rule: RateLimitRule,
  enabled: boolean
): RequestHandler {
  return createSlidingWindowLimiter(
    rule,
    enabled,
    (req) => `account:${(req as AppRequest).user?.id || "anonymous"}`,
    { keyOnly: true }
  );
}

/**
 * Key for the automatic per-route budget. `req.route.path` is the matched route
 * pattern (`/:classroom_id/events`), not the concrete URL, so changing an id
 * cannot mint a fresh bucket. The IP is part of the key because this middleware
 * runs before authentication.
 */
function routeRateLimitKey(req: Request): string {
  const matched = req.route?.path;
  const pattern =
    typeof matched === "string"
      ? matched
      : `${req.baseUrl}${req.path.replace(
          /\/(?:usr|cr|mem|ev|msg|dm|bi|sch|sid|sess)_[A-Za-z0-9]+/g,
          "/:id"
        )}`;
  return `${req.method}:${pattern}:${clientIp(req)}`;
}

/** Independent per-endpoint bucket for one read or write route category. */
export function createRouteRateLimiter(
  rule: RateLimitRule,
  enabled: boolean
): RequestHandler {
  return createSlidingWindowLimiter(rule, enabled, routeRateLimitKey, { keyOnly: true });
}

type RouteRegistrar = (path: string, ...handlers: RequestHandler[]) => Router;
const ROUTE_METHODS = ["get", "post", "put", "patch", "delete"] as const;

/**
 * Wraps every route registered afterwards with a per-IP budget. GET/HEAD use
 * `read`; mutations use `write`. One shared map per category still keeps every
 * route in its own bucket because the key contains `req.route.path`. This means
 * exhausting `/api/health` cannot consume the budget of `/api/auth/config`.
 */
export function installRouteRateLimits(
  router: Router,
  options: { enabled: boolean; read: RateLimitRule; write: RateLimitRule }
): void {
  if (!options.enabled) return;
  const readLimiter = createRouteRateLimiter(options.read, true);
  const writeLimiter = createRouteRateLimiter(options.write, true);
  for (const method of ROUTE_METHODS) {
    const original = (router[method] as unknown as RouteRegistrar).bind(router) as RouteRegistrar;
    (router as unknown as Record<string, RouteRegistrar>)[method] = (
      path: string,
      ...handlers: RequestHandler[]
    ) => original(path, method === "get" ? readLimiter : writeLimiter, ...handlers);
  }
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
    while (failures.size > MAX_TRACKED_RATE_LIMIT_KEYS) {
      const oldestKey = failures.keys().next().value;
      if (typeof oldestKey !== "string") break;
      failures.delete(oldestKey);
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
      res.setHeader("Cache-Control", "no-store");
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

export function createAuthenticateUser(
  db: Database.Database,
  accountLimiter?: RequestHandler
): RequestHandler {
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

    // A malformed timestamp must never mean "valid forever": legacy rows
    // migrated from calendar_db.json could carry a non-ISO date, and a plain
    // `Date < Date.now()` comparison silently accepts them because NaN < n is
    // false. Treat an unparsable expiry as expired.
    const expiresAtMs = Date.parse(session.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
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
      allow_group_add: Number(user.allow_group_add ?? 1) === 1,
      onboarding_completed: Boolean(user.onboarding_completed_at),
    };
    if (accountLimiter) {
      accountLimiter(req, res, next);
      return;
    }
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
