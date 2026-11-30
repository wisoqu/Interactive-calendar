import crypto from "crypto";
import fs from "fs";
import path from "path";
import express from "express";
import type Database from "better-sqlite3";
import {
  hashPassword,
  hashResetCode,
  hashSessionToken,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  verifyPassword,
  verifyResetCodeHash,
} from "../crypto.ts";
import { isSmtpConfigured, sendResetEmail } from "../mailer.ts";
import { avatarUrlFor } from "../db.ts";
import { detectAvatarImage, isAcceptableAvatarDimensions } from "../avatar.ts";
import { rejectUnknownFields } from "../validation.ts";
import {
  getRegistrationStatus,
  isRegistrationInviteCodeValid,
} from "../registration.ts";
import {
  bodyFieldKey,
  createAuthenticateUser,
  createLoginFailureGate,
  createRateLimiter,
  extractSessionCookie,
  getCookieOptions,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from "../middleware.ts";
import type { AppRequest, RateLimitConfig, ResetCodeRecord, UserRecord } from "../types.ts";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_CHARS_REGEX = /[\x00-\x1F\x7F]/;
const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_LENGTH = 50;
const MIN_DISPLAY_NAME_LENGTH = 3;
const MAX_DISPLAY_NAME_LENGTH = 50;
const MAX_RESET_ATTEMPTS = 5;
const RESET_CODE_TTL_MS = 15 * 60 * 1000;

// A valid but intentionally unusable PBKDF2 record. Unknown logins still pay
// the same KDF cost as existing accounts, so response time cannot be used to
// enumerate usernames. The plaintext is random and is not stored anywhere.
const DUMMY_PASSWORD_HASH =
  "pbkdf2_sha256$100000$73ff59a989f24ae0ebbddf508a06e3a5$" +
  "174f30aa96efc9b6236ccf32cbbe26174b4ea71f480a4e5817cd8f6d25a66584b9dfdbcede44cbe8484d038ea4105cfd893f83614da627afdc10b9488ea0c95f";

interface AuthRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
  avatarDir: string;
  onResetCodeGenerated?: (email: string, code: string) => void;
}

function formatUser(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name || user.username,
    email: user.email || undefined,
    avatar_url: avatarUrlFor(user.id, user.avatar_version),
    last_seen_at: user.last_seen_at || null,
  };
}

function normalizeDisplayName(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
}

function isValidDisplayName(value: string): boolean {
  return (
    value.length >= MIN_DISPLAY_NAME_LENGTH &&
    value.length <= MAX_DISPLAY_NAME_LENGTH &&
    !CONTROL_CHARS_REGEX.test(value)
  );
}

function isValidUsername(value: string): boolean {
  return (
    value.length >= MIN_USERNAME_LENGTH &&
    value.length <= MAX_USERNAME_LENGTH &&
    !CONTROL_CHARS_REGEX.test(value) &&
    !/\s{2,}/.test(value)
  );
}

export function createAuthRouter({
  db,
  enableRateLimit,
  rateLimits,
  avatarDir,
  onResetCodeGenerated,
}: AuthRouterDeps) {
  const router = express.Router();
  const authenticateUser = createAuthenticateUser(db);

  /** Avatars are visible to the owner and to people in a shared classroom. */
  const canViewAvatar = (viewerId: string, targetId: string): boolean => {
    if (viewerId === targetId) return true;
    const shared = db
      .prepare(
        `SELECT 1 AS found
         FROM members target
         JOIN classrooms c ON c.id = target.classroom_id
         WHERE target.user_id = ?
           AND (
             c.owner_id = ?
             OR EXISTS (
               SELECT 1 FROM members viewer
               WHERE viewer.classroom_id = c.id AND viewer.user_id = ?
             )
           )
         LIMIT 1`
      )
      .get(targetId, viewerId, viewerId) as { found: number } | undefined;
    return Boolean(shared);
  };

  const loginLimiter = createRateLimiter(
    rateLimits.login,
    enableRateLimit,
    bodyFieldKey("username")
  );
  // The username-scoped limit above is bypassable with credential stuffing;
  // these per-IP layers count all attempts and failed credentials respectively.
  const loginIpLimiter = createRateLimiter(rateLimits.loginIp, enableRateLimit);
  const loginFailureGate = createLoginFailureGate(rateLimits.loginFailure, enableRateLimit);
  const registerLimiter = createRateLimiter(rateLimits.register, enableRateLimit);
  // Per-account limit (5 requests / 15 min) plus a broader per-IP anti-abuse cap so
  // one host cannot mass-mail reset codes for hundreds of accounts.
  const resetRequestLimiter = createRateLimiter(
    rateLimits.resetRequest,
    enableRateLimit,
    bodyFieldKey("email")
  );
  const resetRequestIpLimiter = createRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 100 },
    enableRateLimit
  );
  const resetConfirmLimiter = createRateLimiter(
    rateLimits.resetConfirm,
    enableRateLimit,
    bodyFieldKey("email")
  );

  router.get("/config", (_req, res) => {
    const registration = getRegistrationStatus();
    res.json({
      smtp_configured: isSmtpConfigured() || Boolean(onResetCodeGenerated),
      registration_mode: registration.mode,
      registration_requires_invite: registration.requires_invite,
      registration_available: registration.available,
    });
  });

  router.post("/register", registerLimiter, async (req, res, next) => {
    try {
      if (!rejectUnknownFields(req, res, ["username", "password", "email", "invite_code"])) {
        return;
      }
      const registration = getRegistrationStatus();
      if (!registration.available) {
        res.status(403).json({
          code: "REGISTRATION_CLOSED",
          detail:
            registration.mode === "invite"
              ? "Регистрация по приглашению не настроена на этом сервере."
              : "Регистрация новых пользователей закрыта.",
        });
        return;
      }
      if (
        registration.requires_invite &&
        !isRegistrationInviteCodeValid((req.body as Record<string, unknown> | undefined)?.invite_code)
      ) {
        res.status(400).json({
          code: "INVALID_INVITE_CODE",
          detail: "Неверный или отсутствующий код приглашения.",
        });
        return;
      }

      const { username, password, email } = req.body || {};
      const cleanUsername = typeof username === "string" ? username.trim() : "";
      const cleanEmail = typeof email === "string" && email.trim() ? email.trim() : null;

      if (!isValidUsername(cleanUsername)) {
        res.status(400).json({
          code: "INVALID_USERNAME",
          detail: "Имя пользователя должно содержать от 3 до 50 допустимых символов.",
        });
        return;
      }

      if (
        typeof password !== "string" ||
        password.length < MIN_PASSWORD_LENGTH ||
        password.length > MAX_PASSWORD_LENGTH
      ) {
        res.status(400).json({
          code: "INVALID_PASSWORD",
          detail: `Пароль должен содержать от ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов.`,
        });
        return;
      }

      if (cleanEmail && (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail))) {
        res.status(400).json({
          code: "INVALID_EMAIL",
          detail: "Указан некорректный адрес электронной почты.",
        });
        return;
      }

      const existingUsername = db
        .prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
        .get(cleanUsername);
      if (existingUsername) {
        res.status(400).json({
          code: "USERNAME_TAKEN",
          detail: "Это имя пользователя уже занято.",
        });
        return;
      }

      if (cleanEmail) {
        const existingEmail = db
          .prepare("SELECT id FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)")
          .get(cleanEmail);
        if (existingEmail) {
          res.status(400).json({
            code: "EMAIL_TAKEN",
            detail: "Этот адрес электронной почты уже зарегистрирован.",
          });
          return;
        }
      }

      const userId = "usr_" + crypto.randomBytes(8).toString("hex");
      const createdAt = new Date().toISOString();
      const passwordHash = await hashPassword(password);

      try {
        db.prepare(
          "INSERT INTO users (id, username, display_name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(userId, cleanUsername, cleanUsername, cleanEmail, passwordHash, createdAt);
      } catch (err: any) {
        if (err?.code === "SQLITE_CONSTRAINT_UNIQUE") {
          const msg = String(err?.message || "").toLowerCase();
          if (msg.includes("email")) {
            res.status(400).json({
              code: "EMAIL_TAKEN",
              detail: "Этот адрес электронной почты уже зарегистрирован.",
            });
            return;
          }
          res.status(400).json({
            code: "USERNAME_TAKEN",
            detail: "Это имя пользователя уже занято.",
          });
          return;
        }
        throw err;
      }

      res.status(201).json({
        id: userId,
        username: cleanUsername,
        display_name: cleanUsername,
        email: cleanEmail || undefined,
        avatar_url: null,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/login",
    loginIpLimiter,
    loginLimiter,
    async (req, res, next) => {
      try {
        if (!rejectUnknownFields(req, res, ["username", "password"])) return;
        const { username, password } = req.body || {};
        const cleanUsername = typeof username === "string" ? username.trim() : "";

        if (
          !cleanUsername ||
          typeof password !== "string" ||
          password.length === 0 ||
          password.length > MAX_PASSWORD_LENGTH
        ) {
          res.status(401).json({
            code: "INVALID_CREDENTIALS",
            detail: "Неверное имя пользователя или пароль.",
          });
          return;
        }

        const user = db
          .prepare("SELECT * FROM users WHERE LOWER(username) = LOWER(?)")
          .get(cleanUsername) as UserRecord | undefined;

        // Verify against a dummy hash for unknown usernames to equalize timing.
        const passwordMatches = await verifyPassword(
          password,
          user?.password_hash || DUMMY_PASSWORD_HASH
        );
        if (!user || !passwordMatches) {
          // Do not punish a shared NAT for other people's typos: a correct
          // password is already accepted above. Only wrong credentials consume
          // and are blocked by the per-IP failure budget.
          const retryAfter = loginFailureGate.retryAfterSeconds(req);
          if (retryAfter > 0) {
            res.setHeader("Retry-After", String(retryAfter));
            res.status(429).json({
              code: "RATE_LIMITED",
              detail: "Слишком много неудачных попыток входа. Повторите позже.",
            });
            return;
          }
          loginFailureGate.recordFailure(req);
          res.status(401).json({
            code: "INVALID_CREDENTIALS",
            detail: "Неверное имя пользователя или пароль.",
          });
          return;
        }

        const id = "sid_" + crypto.randomBytes(8).toString("hex");
        const sessionId = "sess_" + crypto.randomBytes(32).toString("hex");
        const nowIso = new Date().toISOString();
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

        // Keep only a one-way digest at rest; the raw token exists solely in
        // the HttpOnly cookie. A read-only database leak cannot be replayed.
        db.prepare(
          "INSERT INTO sessions (id, session_id, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)"
        ).run(id, hashSessionToken(sessionId), user.id, nowIso, expiresAt);

        res.cookie(SESSION_COOKIE_NAME, sessionId, getCookieOptions(req, true));

        res.json(formatUser(user));
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/me", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    res.json({
      id: req.user!.id,
      username: req.user!.username,
      display_name: req.user!.display_name,
      email: req.user!.email,
      avatar_url: req.user!.avatar_url || null,
      last_seen_at: req.user!.last_seen_at || null,
    });
  });

  // Lightweight presence heartbeat for clients that have no chat open.
  router.post("/heartbeat", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    res.json({ ok: true, last_seen_at: req.user!.last_seen_at || new Date().toISOString() });
  });

  const changePasswordLimiter = createRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 10 },
    enableRateLimit,
    (req) => (req as AppRequest).user?.id || "anonymous"
  );
  const profileLimiter = createRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 20 },
    enableRateLimit,
    (req) => (req as AppRequest).user?.id || "anonymous"
  );
  const avatarLimiter = createRateLimiter(
    { windowMs: 60 * 60 * 1000, max: 20 },
    enableRateLimit,
    (req) => (req as AppRequest).user?.id || "anonymous"
  );

  /**
   * Avatar upload is intentionally a small JSON data URL rather than multipart:
   * the client centre-crops and resizes to 256x256 JPEG before sending, so the
   * request stays small, and the server validates the decoded bytes itself.
   */
  router.post("/me/avatar", authenticateUser, avatarLimiter, (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["image"])) return;

      const rawImage = req.body?.image;
      if (typeof rawImage !== "string" || rawImage.length > 500_000) {
        res.status(400).json({
          code: "INVALID_IMAGE",
          detail: "Загрузите изображение PNG или JPEG размером до 300 КБ.",
        });
        return;
      }

      const match = rawImage.match(/^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/=\s]+)$/);
      if (!match) {
        res.status(400).json({
          code: "INVALID_IMAGE",
          detail: "Поддерживаются только изображения PNG или JPEG.",
        });
        return;
      }

      const buffer = Buffer.from(match[1].replace(/\s/g, ""), "base64");
      if (buffer.length < 32 || buffer.length > 300 * 1024) {
        res.status(400).json({
          code: "INVALID_IMAGE",
          detail: "Размер изображения должен быть не больше 300 КБ.",
        });
        return;
      }

      const detected = detectAvatarImage(buffer);
      if (!detected || !isAcceptableAvatarDimensions(detected.width, detected.height)) {
        res.status(400).json({
          code: "INVALID_IMAGE",
          detail: "Файл повреждён или разрешение изображения больше 1024×1024.",
        });
        return;
      }

      const current = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user!.id) as
        | UserRecord
        | undefined;
      if (!current) {
        res.status(401).json({ code: "UNAUTHORIZED", detail: "Пользователь не найден." });
        return;
      }

      const nextVersion = Number(current.avatar_version || 0) + 1;
      const filename = `${current.id}-${nextVersion}.${detected.extension}`;

      fs.mkdirSync(avatarDir, { recursive: true });
      const target = path.join(avatarDir, filename);
      const temp = path.join(avatarDir, `.${filename}.tmp`);
      fs.writeFileSync(temp, buffer, { mode: 0o600 });
      fs.renameSync(temp, target);

      db.prepare("UPDATE users SET avatar_version = ? WHERE id = ?").run(nextVersion, current.id);

      // Best-effort cleanup of the previous avatar file. The DB version is the
      // source of truth, so an orphaned file can never be served.
      try {
        for (const entry of fs.readdirSync(avatarDir)) {
          if (entry.startsWith(`${current.id}-`) && entry !== filename) {
            fs.rmSync(path.join(avatarDir, entry), { force: true });
          }
        }
      } catch {
        // Ignore cleanup errors: the new avatar is already stored.
      }

      res.json({ avatar_url: avatarUrlFor(current.id, nextVersion) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/avatar/:user_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const userId = String(req.params.user_id || "");

    // Do not turn avatars into an authenticated-user directory: hide both the
    // image and the account's existence unless there is a shared classroom.
    if (!canViewAvatar(req.user!.id, userId)) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const user = db
      .prepare("SELECT id, avatar_version FROM users WHERE id = ?")
      .get(userId) as { id: string; avatar_version: number } | undefined;

    if (!user || Number(user.avatar_version || 0) <= 0) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const version = Number(user.avatar_version || 0);
    const base = `${user.id}-${version}`;
    const candidates = [`${base}.jpg`, `${base}.png`];
    const filename = candidates.find((entry) => fs.existsSync(path.join(avatarDir, entry)));

    if (!filename) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const extension = filename.endsWith(".png") ? "png" : "jpeg";
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.type(extension);
    res.send(fs.readFileSync(path.join(avatarDir, filename)));
  });

  router.patch("/me", authenticateUser, profileLimiter, async (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["username", "display_name", "current_password"])) return;

      const body = (req.body || {}) as Record<string, unknown>;
      const usernameProvided = Object.prototype.hasOwnProperty.call(body, "username");
      const displayProvided = Object.prototype.hasOwnProperty.call(body, "display_name");

      if (!usernameProvided && !displayProvided) {
        res.status(400).json({
          code: "NO_CHANGES",
          detail: "Укажите новое отображаемое имя или имя пользователя.",
        });
        return;
      }

      const current = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user!.id) as
        | UserRecord
        | undefined;
      if (!current) {
        res.status(401).json({ code: "UNAUTHORIZED", detail: "Пользователь не найден." });
        return;
      }

      let nextUsername = current.username;
      if (usernameProvided) {
        if (typeof body.username !== "string") {
          res.status(400).json({
            code: "INVALID_USERNAME",
            detail: `Имя пользователя должно содержать от ${MIN_USERNAME_LENGTH} до ${MAX_USERNAME_LENGTH} символов.`,
          });
          return;
        }
        nextUsername = body.username.trim();
        if (!isValidUsername(nextUsername)) {
          res.status(400).json({
            code: "INVALID_USERNAME",
            detail: `Имя пользователя должно содержать от ${MIN_USERNAME_LENGTH} до ${MAX_USERNAME_LENGTH} допустимых символов.`,
          });
          return;
        }
      }

      const usernameChanged = usernameProvided && nextUsername !== current.username;

      let nextDisplayName = current.display_name || current.username;
      if (displayProvided) {
        if (typeof body.display_name !== "string") {
          res.status(400).json({
            code: "INVALID_DISPLAY_NAME",
            detail: `Отображаемое имя должно содержать от ${MIN_DISPLAY_NAME_LENGTH} до ${MAX_DISPLAY_NAME_LENGTH} символов.`,
          });
          return;
        }
        nextDisplayName = normalizeDisplayName(body.display_name);
        if (!isValidDisplayName(nextDisplayName)) {
          res.status(400).json({
            code: "INVALID_DISPLAY_NAME",
            detail: `Отображаемое имя должно содержать от ${MIN_DISPLAY_NAME_LENGTH} до ${MAX_DISPLAY_NAME_LENGTH} допустимых символов.`,
          });
          return;
        }
      } else if (usernameChanged && nextDisplayName === current.username) {
        // Old clients only send `username`. For accounts that never had a
        // separate visible name, keep the display name in sync instead of
        // leaving the previous login handle on screen.
        nextDisplayName = nextUsername;
      }

      if (!usernameChanged && nextDisplayName === (current.display_name || current.username)) {
        res.status(400).json({
          code: "NO_CHANGES",
          detail: "Имя пользователя и отображаемое имя не изменились.",
        });
        return;
      }

      if (usernameChanged) {
        const currentPassword = body.current_password;
        if (
          typeof currentPassword !== "string" ||
          !(await verifyPassword(currentPassword, current.password_hash))
        ) {
          res.status(400).json({
            code: "INVALID_CURRENT_PASSWORD",
            detail: "Для изменения имени пользователя введите текущий пароль.",
          });
          return;
        }

        const existing = db
          .prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id <> ?")
          .get(nextUsername, current.id) as { id: string } | undefined;
        if (existing) {
          res.status(400).json({
            code: "USERNAME_TAKEN",
            detail: "Это имя пользователя уже занято.",
          });
          return;
        }
      }

      try {
        db.prepare("UPDATE users SET username = ?, display_name = ? WHERE id = ?").run(
          nextUsername,
          nextDisplayName,
          current.id
        );
      } catch (err: any) {
        if (err?.code === "SQLITE_CONSTRAINT_UNIQUE") {
          res.status(400).json({
            code: "USERNAME_TAKEN",
            detail: "Это имя пользователя уже занято.",
          });
          return;
        }
        throw err;
      }

      const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(current.id) as UserRecord;
      res.json(formatUser(fresh));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/change-password",
    authenticateUser,
    changePasswordLimiter,
    async (rawReq, res, next) => {
      try {
        const req = rawReq as AppRequest;
        if (!rejectUnknownFields(req, res, ["current_password", "new_password"])) return;

        const { current_password, new_password } = req.body || {};
        if (
          typeof current_password !== "string" ||
          typeof new_password !== "string" ||
          new_password.length < MIN_PASSWORD_LENGTH ||
          new_password.length > MAX_PASSWORD_LENGTH
        ) {
          res.status(400).json({
            code: "INVALID_PASSWORD",
            detail: `Пароль должен содержать от ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов.`,
          });
          return;
        }

        const current = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user!.id) as
          | UserRecord
          | undefined;
        if (!current) {
          res.status(401).json({ code: "UNAUTHORIZED", detail: "Пользователь не найден." });
          return;
        }

        if (!(await verifyPassword(current_password, current.password_hash))) {
          res.status(400).json({
            code: "INVALID_CURRENT_PASSWORD",
            detail: "Неверный текущий пароль.",
          });
          return;
        }

        if (new_password === current_password) {
          res.status(400).json({
            code: "SAME_PASSWORD",
            detail: "Новый пароль должен отличаться от текущего.",
          });
          return;
        }

        const newHash = await hashPassword(new_password);
        const nowIso = new Date().toISOString();
        const currentSession = req.sessionId || "";

        db.transaction(() => {
          db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(newHash, current.id);
          db.prepare(
            "UPDATE reset_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
          ).run(nowIso, current.id);
          db.prepare(
            "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND session_id <> ? AND revoked_at IS NULL"
          ).run(nowIso, current.id, currentSession);
        })();

        res.json({
          success: true,
          message: "Пароль обновлён. Остальные сессии завершены.",
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post("/logout", (rawReq, res) => {
    const req = rawReq as AppRequest;
    const sessionId = extractSessionCookie(req);
    if (sessionId) {
      db.prepare(
        "UPDATE sessions SET revoked_at = ? WHERE session_id IN (?, ?) AND revoked_at IS NULL"
      ).run(new Date().toISOString(), hashSessionToken(sessionId), sessionId);
    }
    res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, false));
    res.json({ success: true, message: "Выход выполнен успешно." });
  });

  router.post(
    "/password-reset/request",
    resetRequestIpLimiter,
    resetRequestLimiter,
    (req, res) => {
      if (!rejectUnknownFields(req, res, ["email", "lang"])) return;
      const { email, lang } = req.body || {};
      const cleanEmail = typeof email === "string" ? email.trim() : "";
      const emailLang: "ru" | "en" = lang === "ru" ? "ru" : "en";

      if (!cleanEmail || cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
        res.status(400).json({
          code: "INVALID_EMAIL",
          detail: "Укажите корректный адрес электронной почты.",
        });
        return;
      }

      if (!isSmtpConfigured() && !onResetCodeGenerated && process.env.NODE_ENV === "production") {
        res.status(503).json({
          code: "SMTP_NOT_CONFIGURED",
          detail: "Отправка писем (SMTP) не настроена на этом сервере. Обратитесь к администратору.",
        });
        return;
      }

      const user = db
        .prepare("SELECT * FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)")
        .get(cleanEmail) as UserRecord | undefined;

      if (user) {
        const code = crypto.randomInt(100000, 1000000).toString();
        const codeHash = hashResetCode(code);
        const resetId = "rst_" + crypto.randomBytes(8).toString("hex");
        const nowIso = new Date().toISOString();
        const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS).toISOString();

        db.transaction(() => {
          // Invalidate previous unused codes for this user
          db.prepare("UPDATE reset_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(
            nowIso,
            user.id
          );
          db.prepare(
            "INSERT INTO reset_codes (id, user_id, code_hash, expires_at, used_at, attempts, created_at) VALUES (?, ?, ?, ?, NULL, 0, ?)"
          ).run(resetId, user.id, codeHash, expiresAt, nowIso);
        })();

        onResetCodeGenerated?.(cleanEmail, code);

        sendResetEmail(cleanEmail, user.display_name || user.username, code, emailLang)
          .then((sent) => {
            if (!sent && process.env.NODE_ENV !== "production") {
              console.log(`[DEV OTP] Пользователь: ${user.username} (${cleanEmail}) | Код: ${code}`);
            } else if (!sent) {
              console.warn(
                `[SMTP NOT CONFIGURED] Запрошен сброс пароля для ${cleanEmail}, но отправка не удалась.`
              );
            }
          })
          .catch((err) => {
            console.error("[SMTP ERROR] Ошибка отправки кода восстановления:", err);
          });
      }

      res.json({
        success: true,
        message:
          "Если указанный адрес зарегистрирован, на него отправлен 6-значный код восстановления.",
      });
  });

  router.post("/password-reset/confirm", resetConfirmLimiter, async (req, res, next) => {
    try {
      if (!rejectUnknownFields(req, res, ["email", "code", "new_password"])) return;
      const { email, code, new_password } = req.body || {};
      const cleanEmail = typeof email === "string" ? email.trim() : "";
      const cleanCode = typeof code === "string" ? code.trim() : "";

      if (
        !cleanEmail ||
        !EMAIL_REGEX.test(cleanEmail) ||
        !/^\d{6}$/.test(cleanCode) ||
        typeof new_password !== "string" ||
        new_password.length < MIN_PASSWORD_LENGTH ||
        new_password.length > MAX_PASSWORD_LENGTH
      ) {
        res.status(400).json({
          code: "INVALID_RESET_INPUT",
          detail: `Укажите почту, 6-значный код и новый пароль (от ${MIN_PASSWORD_LENGTH} до ${MAX_PASSWORD_LENGTH} символов).`,
        });
        return;
      }

      const user = db
        .prepare("SELECT * FROM users WHERE email IS NOT NULL AND LOWER(email) = LOWER(?)")
        .get(cleanEmail) as UserRecord | undefined;

      // Never reveal whether an email exists in the database (prevents email enumeration)
      if (!user) {
        res.status(400).json({
          code: "INVALID_RESET_CODE",
          detail: "Неверный или недействительный код подтверждения.",
        });
        return;
      }

      const latest = db
        .prepare(
          "SELECT * FROM reset_codes WHERE user_id = ? AND used_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1"
        )
        .get(user.id) as ResetCodeRecord | undefined;

      if (!latest) {
        res.status(400).json({
          code: "INVALID_RESET_CODE",
          detail: "Неверный или недействительный код подтверждения.",
        });
        return;
      }

      const nowIso = new Date().toISOString();

      if (new Date(latest.expires_at).getTime() < Date.now()) {
        db.prepare("UPDATE reset_codes SET used_at = ? WHERE id = ?").run(nowIso, latest.id);
        res.status(400).json({
          code: "RESET_CODE_EXPIRED",
          detail: "Срок действия кода истек. Запросите новый код.",
        });
        return;
      }

      if (latest.attempts >= MAX_RESET_ATTEMPTS) {
        db.prepare("UPDATE reset_codes SET used_at = ? WHERE id = ?").run(nowIso, latest.id);
        res.status(429).json({
          code: "RESET_CODE_LOCKED",
          detail: "Превышено число попыток ввода кода. Запросите новый код.",
        });
        return;
      }

      if (!verifyResetCodeHash(cleanCode, latest.code_hash)) {
        const nextAttempts = latest.attempts + 1;
        if (nextAttempts >= MAX_RESET_ATTEMPTS) {
          db.prepare("UPDATE reset_codes SET attempts = ?, used_at = ? WHERE id = ?").run(
            nextAttempts,
            nowIso,
            latest.id
          );
          res.status(429).json({
            code: "RESET_CODE_LOCKED",
            detail: "Превышено число попыток ввода кода. Запросите новый код.",
          });
          return;
        }
        db.prepare("UPDATE reset_codes SET attempts = ? WHERE id = ?").run(nextAttempts, latest.id);
        res.status(400).json({
          code: "INVALID_RESET_CODE",
          detail: "Неверный или недействительный код подтверждения.",
        });
        return;
      }

      const newPasswordHash = await hashPassword(new_password);

      db.transaction(() => {
        db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
          newPasswordHash,
          user.id
        );
        db.prepare("UPDATE reset_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL").run(
          nowIso,
          user.id
        );
        // Security invariant: revoke all active sessions upon password reset
        db.prepare("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(
          nowIso,
          user.id
        );
      })();

      res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, false));
      res.json({
        success: true,
        message: "Пароль успешно обновлен. Все активные сессии завершены.",
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
