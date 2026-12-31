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
  passwordHashNeedsRehash,
  validateNewPassword,
  verifyPassword,
  verifyResetCodeHash,
} from "../crypto.ts";
import { isSmtpConfigured, sendEmailVerificationEmail, sendResetEmail } from "../mailer.ts";
import { publicOrigin } from "../publicOrigin.ts";
import { avatarUrlFor } from "../db.ts";
import { detectAvatarImage, isAcceptableAvatarDimensions } from "../avatar.ts";
import { removeStoredImage } from "../images.ts";
import { rejectUnknownFields } from "../validation.ts";
import {
  getRegistrationStatus,
  isRegistrationInviteCodeValid,
} from "../registration.ts";
import {
  bodyFieldKey,
  createAccountRateLimiter,
  createAuthenticateUser,
  createLoginFailureGate,
  createRateLimiter,
  createSlidingWindowLimiter,
  installRouteRateLimits,
  extractSessionCookie,
  getCookieOptions,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from "../middleware.ts";
import type {
  AppRequest,
  EmailVerificationRecord,
  RateLimitConfig,
  ResetCodeRecord,
  UserRecord,
} from "../types.ts";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_CHARS_REGEX = /[\x00-\x1F\x7F]/;
const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_LENGTH = 50;
const MIN_DISPLAY_NAME_LENGTH = 3;
const MAX_DISPLAY_NAME_LENGTH = 50;
const MAX_RESET_ATTEMPTS = 5;
const RESET_CODE_TTL_MS = 15 * 60 * 1000;
// A confirmation letter can wait a day: people open it on a phone, from work,
// or after the weekend. One request per minute keeps the resend button honest.
const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL_VERIFICATION_RESEND_MS = 60 * 1000;
const MAX_EMAIL_VERIFICATION_ATTEMPTS = 8;
const MAX_BIO_LENGTH = 600;
const MAX_KEY_DATE_TITLE_LENGTH = 80;
const MAX_KEY_DATES_PER_USER = 20;

// A valid but intentionally unusable PBKDF2 record. Unknown logins still pay
// the same KDF cost as existing accounts, so response time cannot be used to
// enumerate usernames. The plaintext is random and is not stored anywhere.
const DUMMY_PASSWORD_HASH =
  "pbkdf2_sha256$600000$0c782f22b9876dba22c27ea450a99edd$" +
  "b092c74839abdd4e06536c2f0354109bac9d50abfd0467cc7741d85ca70fcc3e0b3a8808c859fcc3e3e505a50366a22e1200b2ed9c8f0e419da3d9db57169abd";

interface AuthRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
  avatarDir: string;
  uploadDir: string;
  onResetCodeGenerated?: (email: string, code: string) => void;
  onEmailVerificationCode?: (email: string, code: string, link: string) => void;
}

function formatUser(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name || user.username,
    email: user.email || undefined,
    // The UI distinguishes "saved address that receives recovery codes" from
    // "address we are still waiting to confirm".
    email_verified: Boolean(user.email_verified_at),
    pending_email: user.pending_email || undefined,
    avatar_url: avatarUrlFor(user.id, user.avatar_version),
    last_seen_at: user.last_seen_at || null,
    bio: user.bio || null,
    birth_date: user.birth_date || null,
    birthday_visible: Number(user.birthday_visible ?? 1) === 1,
    telegram_username: user.telegram_username || null,
    allow_group_add: Number(user.allow_group_add ?? 1) === 1,
    onboarding_completed: Boolean(user.onboarding_completed_at),
  };
}

/**
 * Replaces a pre-600k PBKDF2 record after the password has just been verified.
 * The conditional UPDATE protects a password that was changed concurrently:
 * if another request already wrote a new hash, the old password must not open a
 * fresh session. A successful concurrent login that rehashed the same password
 * is harmless, so the latest hash is verified once more before rejecting.
 */
async function upgradePasswordHashIfNeeded(
  db: Database.Database,
  user: UserRecord,
  password: string
): Promise<boolean> {
  if (!passwordHashNeedsRehash(user.password_hash)) return true;

  try {
    const upgraded = await hashPassword(password);
    const result = db
      .prepare("UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?")
      .run(upgraded, user.id, user.password_hash);
    if (result.changes > 0) {
      user.password_hash = upgraded;
      return true;
    }

    const latest = db
      .prepare("SELECT password_hash FROM users WHERE id = ?")
      .get(user.id) as { password_hash: string } | undefined;
    return Boolean(latest && (await verifyPassword(password, latest.password_hash)));
  } catch (error) {
    // The original hash is still valid. A failed upgrade must not turn a
    // correct sign-in into a 500; the next successful login will retry it.
    console.error("[auth] password hash upgrade failed:", error);
    return true;
  }
}

function normalizeBio(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return undefined as unknown as null;
  const value = raw.replace(/\r\n/g, "\n").trim();
  if (value.length > MAX_BIO_LENGTH) return undefined as unknown as null;
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) return undefined as unknown as null;
  return value || null;
}

function normalizeTelegramUsername(raw: unknown): string | null | undefined {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().replace(/^@/, "");
  if (!value) return null;
  if (!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value)) return undefined;
  return value;
}

function isValidBirthDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  if (parsed.toISOString().slice(0, 10) !== value) return false;
  if (value < "1900-01-01") return false;
  return value <= new Date().toISOString().slice(0, 10);
}

function formatKeyDate(row: {
  id: string;
  title: string;
  date_at: string;
  recurring: number;
  created_at: string;
  updated_at: string;
}) {
  return {
    id: row.id,
    title: row.title,
    date_at: row.date_at,
    recurring: Number(row.recurring) === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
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
  uploadDir,
  onResetCodeGenerated,
  onEmailVerificationCode,
}: AuthRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);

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
  const loginIpLimiter = createSlidingWindowLimiter(rateLimits.loginIp, enableRateLimit);
  const loginFailureGate = createLoginFailureGate(rateLimits.loginFailure, enableRateLimit);
  const registerLimiter = createRateLimiter(rateLimits.register, enableRateLimit);
  // Per-account limit (5 requests / 15 min) plus a broader per-IP anti-abuse cap so
  // one host cannot mass-mail reset codes for hundreds of accounts.
  const resetRequestLimiter = createRateLimiter(
    rateLimits.resetRequest,
    enableRateLimit,
    bodyFieldKey("email")
  );
  const resetRequestIpLimiter = createSlidingWindowLimiter(
    { windowMs: 15 * 60 * 1000, max: 100 },
    enableRateLimit
  );
  const resetConfirmLimiter = createRateLimiter(
    rateLimits.resetConfirm,
    enableRateLimit,
    bodyFieldKey("email")
  );
  const resetConfirmIpLimiter = createRateLimiter(
    rateLimits.resetConfirmIp,
    enableRateLimit
  );

  // ---------------------------------------------------------------------
  // Email confirmation
  //
  // An address is never trusted just because someone typed it: the account may
  // be mistyped, or it may belong to a different person. Until the owner opens
  // the link or enters the code the address stays in `users.pending_email`,
  // while `users.email` keeps the previously confirmed value working.
  // ---------------------------------------------------------------------
  const emailCheckLimiter = createSlidingWindowLimiter(rateLimits.emailCheck, enableRateLimit);
  const emailVerifyIpLimiter = createSlidingWindowLimiter(
    rateLimits.emailVerifyIp,
    enableRateLimit
  );
  const emailVerifyLimiter = createAccountRateLimiter(rateLimits.emailVerify, enableRateLimit);

  /** A code (and the link) can be delivered only when a mail path exists. */
  const emailDeliveryAvailable = isSmtpConfigured() || Boolean(onEmailVerificationCode);

  /**
   * Id of the account that already owns an address, in either column, so the
   * same mailbox can never be attached to two profiles. `excludeId` lets the
   * owner re-submit their own value without a false "already taken".
   */
  const emailOwnerId = (email: string, excludeId = ""): string | undefined => {
    const row = db
      .prepare(
        `SELECT id FROM users
         WHERE LOWER(email) = LOWER(?) OR LOWER(pending_email) = LOWER(?)
         LIMIT 1`
      )
      .get(email, email) as { id: string } | undefined;
    if (!row) return undefined;
    return row.id === excludeId ? undefined : row.id;
  };

  /**
   * A pending address holds its unique slot only while a code for it is alive.
   * After the last code expires the slot is released, so a typo or an abandoned
   * registration cannot keep the real owner of that mailbox out forever.
   */
  const releaseExpiredPendingEmails = (nowIso: string): void => {
    db.prepare(
      `UPDATE users SET pending_email = NULL
       WHERE pending_email IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM email_verifications v
           WHERE v.user_id = users.id
             AND v.used_at IS NULL
             AND v.expires_at > ?
             AND LOWER(v.email) = LOWER(users.pending_email)
         )`
    ).run(nowIso);
  };

  interface IssuedVerification {
    code: string;
    token: string;
    expiresAt: string;
  }

  /**
   * Creates a fresh code and link for an address and makes it the pending value.
   * Older requests for the same account are closed, so an outdated letter can
   * never confirm an address the person has since changed.
   */
  const issueEmailVerification = (userId: string, email: string): IssuedVerification => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const code = String(crypto.randomInt(100000, 1000000));
    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(now + EMAIL_VERIFICATION_TTL_MS).toISOString();

    db.transaction(() => {
      db.prepare(
        "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      ).run(nowIso, userId);
      db.prepare(
        `INSERT INTO email_verifications
           (id, user_id, email, code_hash, token_hash, attempts, created_at, expires_at, used_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
      ).run(
        "emv_" + crypto.randomBytes(8).toString("hex"),
        userId,
        email,
        hashResetCode(code),
        hashResetCode(token),
        nowIso,
        expiresAt
      );
      db.prepare("UPDATE users SET pending_email = ? WHERE id = ?").run(email, userId);
    })();

    return { code, token, expiresAt };
  };

  /**
   * Sends the letter without holding the HTTP response: a slow or dead SMTP
   * server must not delay registration or a profile save. The hook runs
   * synchronously so tests (and development logs) see the code immediately.
   */
  const deliverEmailVerification = (
    req: express.Request,
    user: { username: string; display_name?: string | null },
    email: string,
    issued: IssuedVerification,
    lang: "ru" | "en"
  ): boolean => {
    const link = `${publicOrigin(req)}/?verify_email=${issued.token}`;
    const capturedByHook = Boolean(onEmailVerificationCode);
    onEmailVerificationCode?.(email, issued.code, link);
    if (!isSmtpConfigured()) {
      if (process.env.NODE_ENV === "development") {
        console.log(`[DEV EMAIL] ${email} | Код: ${issued.code} | ${link}`);
      }
      // The hook stands in for the mail server, so the letter "went out".
      return capturedByHook;
    }
    sendEmailVerificationEmail(
      email,
      user.display_name || user.username,
      issued.code,
      link,
      lang,
      Math.round(EMAIL_VERIFICATION_TTL_MS / (60 * 60 * 1000))
    )
      .then((sent) => {
        if (!sent) console.warn("[SMTP] Письмо подтверждения адреса не отправлено.");
      })
      .catch((err) => console.error("[SMTP ERROR] Подтверждение адреса:", err));
    return true;
  };

  const mailLangOf = (body: unknown): "ru" | "en" =>
    (body as { lang?: unknown } | undefined)?.lang === "en" ? "en" : "ru";

  type ConfirmOutcome =
    | { ok: true; email: string }
    | {
        ok: false;
        code: "INVALID_EMAIL_CODE" | "EMAIL_CODE_EXPIRED" | "EMAIL_CODE_LOCKED" | "EMAIL_TAKEN";
      };

  /** Shared tail of both confirmation paths (code typed in the app, link). */
  const finalizeEmailVerification = (verification: EmailVerificationRecord): ConfirmOutcome => {
    const nowIso = new Date().toISOString();
    if (verification.used_at) return { ok: false, code: "INVALID_EMAIL_CODE" };
    if (verification.attempts >= MAX_EMAIL_VERIFICATION_ATTEMPTS) {
      return { ok: false, code: "EMAIL_CODE_LOCKED" };
    }
    const expiresAtMs = Date.parse(verification.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      db.prepare("UPDATE email_verifications SET used_at = ? WHERE id = ?").run(
        nowIso,
        verification.id
      );
      return { ok: false, code: "EMAIL_CODE_EXPIRED" };
    }

    const owner = emailOwnerId(verification.email, verification.user_id);
    if (owner) {
      // Somebody else confirmed this mailbox first (or a stale request lost the
      // race). Closing the request explains the failure instead of looping on an
      // address that can never be attached.
      db.prepare("UPDATE email_verifications SET used_at = ? WHERE id = ?").run(
        nowIso,
        verification.id
      );
      return { ok: false, code: "EMAIL_TAKEN" };
    }

    try {
      db.transaction(() => {
        db.prepare(
          "UPDATE users SET email = ?, email_verified_at = ?, pending_email = NULL WHERE id = ?"
        ).run(verification.email, nowIso, verification.user_id);
        db.prepare(
          "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
        ).run(nowIso, verification.user_id);
      })();
    } catch (err: any) {
      if (err?.code === "SQLITE_CONSTRAINT_UNIQUE" || err?.code?.startsWith?.("SQLITE_CONSTRAINT")) {
        return { ok: false, code: "EMAIL_TAKEN" };
      }
      throw err;
    }
    return { ok: true, email: verification.email };
  };

  /** Session lookup without failing the request: used for "is this mine?". */
  const optionalUserId = (req: express.Request): string | null => {
    const token = extractSessionCookie(req as AppRequest);
    if (!token) return null;
    const session = db
      .prepare("SELECT user_id, expires_at FROM sessions WHERE session_id = ? AND revoked_at IS NULL")
      .get(hashSessionToken(token)) as { user_id: string; expires_at: string } | undefined;
    if (!session) return null;
    const expiresAtMs = Date.parse(session.expires_at);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null;
    return session.user_id;
  };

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
      if (
        !rejectUnknownFields(req, res, [
          "username",
          "password",
          "email",
          "invite_code",
          "telegram_username",
          "lang",
        ])
      ) {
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
      // Canonical form on storage: the unique index, the reset lookup and the
      // profile editor all compare case-insensitively, so keep one spelling.
      const cleanEmail =
        typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
      const telegramUsername = normalizeTelegramUsername(
        (req.body as Record<string, unknown> | undefined)?.telegram_username
      );
      if (telegramUsername === undefined) {
        res.status(400).json({
          code: "INVALID_TELEGRAM_USERNAME",
          detail: "Укажите ник Telegram через @, например @username (5–32 символа: латинские буквы, цифры и _).",
        });
        return;
      }

      if (!isValidUsername(cleanUsername)) {
        res.status(400).json({
          code: "INVALID_USERNAME",
          detail: "Имя пользователя должно содержать от 3 до 50 допустимых символов.",
        });
        return;
      }

      if (typeof password !== "string") {
        res.status(400).json({
          code: "INVALID_PASSWORD",
          detail: "Укажите пароль.",
        });
        return;
      }
      const passwordPolicyError = validateNewPassword(password, {
        username: cleanUsername,
      });
      if (passwordPolicyError) {
        res.status(400).json(passwordPolicyError);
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
        // Free expired reservations first: a pending address keeps its slot only
        // while its letter can still be confirmed.
        releaseExpiredPendingEmails(new Date().toISOString());
        if (emailOwnerId(cleanEmail)) {
          res.status(400).json({
            code: "EMAIL_TAKEN",
            detail: "Этот адрес электронной почты уже зарегистрирован.",
          });
          return;
        }
      }

      // A new address is only written into `users.email` once its owner proves
      // it. Without a working mail path there is nothing to prove: the address
      // then feeds only features that already require SMTP.
      const emailVerificationRequired = Boolean(cleanEmail) && emailDeliveryAvailable;

      const userId = "usr_" + crypto.randomBytes(8).toString("hex");
      const createdAt = new Date().toISOString();
      const passwordHash = await hashPassword(password);

      try {
        db.prepare(
          `INSERT INTO users
             (id, username, display_name, email, email_verified_at, pending_email, password_hash, telegram_username, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          userId,
          cleanUsername,
          cleanUsername,
          emailVerificationRequired ? null : cleanEmail,
          cleanEmail && !emailVerificationRequired ? createdAt : null,
          emailVerificationRequired ? cleanEmail : null,
          passwordHash,
          telegramUsername,
          createdAt
        );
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

      let emailVerificationSent = false;
      if (emailVerificationRequired && cleanEmail) {
        try {
          const issued = issueEmailVerification(userId, cleanEmail);
          emailVerificationSent = deliverEmailVerification(
            req,
            { username: cleanUsername, display_name: cleanUsername },
            cleanEmail,
            issued,
            mailLangOf(req.body)
          );
        } catch (err) {
          // The account exists and is signed in; a failed letter must not turn
          // registration into an error. The profile has a "resend" button.
          console.error("[auth] email verification could not be created:", err);
        }
      }

      // Registration signs the person in immediately. The product flow opens
      // the calendar right after onboarding, so a separate login round-trip
      // would only add friction and another password check.
      const sessionId = "sid_" + crypto.randomBytes(8).toString("hex");
      const sessionToken = "sess_" + crypto.randomBytes(32).toString("hex");
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      db.prepare(
        "INSERT INTO sessions (id, session_id, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)"
      ).run(sessionId, hashSessionToken(sessionToken), userId, nowIso, expiresAt);
      res.cookie(SESSION_COOKIE_NAME, sessionToken, getCookieOptions(req, true));

      res.status(201).json({
        id: userId,
        username: cleanUsername,
        display_name: cleanUsername,
        email: emailVerificationRequired ? undefined : cleanEmail || undefined,
        email_verified: Boolean(cleanEmail) && !emailVerificationRequired,
        pending_email: emailVerificationRequired ? cleanEmail : undefined,
        email_verification_sent: emailVerificationSent,
        avatar_url: null,
        last_seen_at: null,
        bio: null,
        birth_date: null,
        birthday_visible: true,
        telegram_username: telegramUsername,
        allow_group_add: true,
        onboarding_completed: false,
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

        // Upgrade the stored hash before issuing a session. The password is
        // unchanged; only the KDF parameters move to the current defaults.
        if (!(await upgradePasswordHashIfNeeded(db, user, password))) {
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
    const state = db
      .prepare("SELECT email_verified_at, pending_email FROM users WHERE id = ?")
      .get(req.user!.id) as
      | { email_verified_at: string | null; pending_email: string | null }
      | undefined;
    res.json({
      id: req.user!.id,
      username: req.user!.username,
      display_name: req.user!.display_name,
      email: req.user!.email,
      email_verified: Boolean(state?.email_verified_at),
      pending_email: state?.pending_email || undefined,
      avatar_url: req.user!.avatar_url || null,
      last_seen_at: req.user!.last_seen_at || null,
      bio: req.user!.bio || null,
      birth_date: req.user!.birth_date || null,
      birthday_visible: req.user!.birthday_visible !== false,
      telegram_username: req.user!.telegram_username || null,
      allow_group_add: req.user!.allow_group_add !== false,
      onboarding_completed: Boolean(req.user!.onboarding_completed),
    });
  });

  // Lightweight presence heartbeat for clients that have no chat open.
  router.post("/heartbeat", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    res.json({ ok: true, last_seen_at: req.user!.last_seen_at || new Date().toISOString() });
  });

  const changePasswordLimiter = createAccountRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 10 },
    enableRateLimit
  );
  const profileLimiter = createAccountRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 20 },
    enableRateLimit
  );
  const accountDeleteLimiter = createAccountRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 5 },
    enableRateLimit
  );
  const avatarLimiter = createAccountRateLimiter(
    { windowMs: 60 * 60 * 1000, max: 20 },
    enableRateLimit
  );
  const avatarReadLimiter = createAccountRateLimiter(rateLimits.avatarRead, enableRateLimit);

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

      // Best-effort cleanup of earlier revisions, including files written by
      // releases that used `<id>.jpg` without a version. The DB revision is the
      // source of truth, but disk space and accidental disclosure both require
      // deleting the old bytes rather than merely ignoring them.
      try {
        const versionPrefix = `${current.id}-`;
        const legacyNames = new Set([`${current.id}.jpg`, `${current.id}.png`]);
        for (const entry of fs.readdirSync(avatarDir)) {
          const isSameUser = entry.startsWith(versionPrefix) || legacyNames.has(entry);
          if (isSameUser && entry !== filename) {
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

  router.get("/avatar/:user_id/:version", authenticateUser, avatarReadLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const userId = String(req.params.user_id || "");
    const requestedVersion = String(req.params.version || "");

    // Do not turn avatars into an authenticated-user directory: hide both the
    // image and the account's existence unless there is a shared classroom.
    if (!canViewAvatar(req.user!.id, userId)) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    if (!/^[1-9]\d{0,8}$/.test(requestedVersion)) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const user = db
      .prepare("SELECT id, avatar_version FROM users WHERE id = ?")
      .get(userId) as { id: string; avatar_version: number } | undefined;

    const version = Number(user?.avatar_version || 0);
    // A URL carrying an older revision must not silently return the current
    // photo: that is exactly how a stale, long-lived cache entry survives an
    // avatar change. Only the current path is valid.
    if (!user || version <= 0 || String(version) !== requestedVersion) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const base = `${user.id}-${version}`;
    const candidates = [`${base}.jpg`, `${base}.png`];
    const filename = candidates.find((entry) => fs.existsSync(path.join(avatarDir, entry)));

    if (!filename) {
      res.status(404).json({ code: "AVATAR_NOT_FOUND", detail: "Аватар не найден." });
      return;
    }

    const extension = filename.endsWith(".png") ? "png" : "jpeg";
    // The revision is part of the path, so this response is genuinely immutable.
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.type(extension);
    res.send(fs.readFileSync(path.join(avatarDir, filename)));
  });

  router.patch("/me", authenticateUser, profileLimiter, async (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      if (
        !rejectUnknownFields(req, res, [
          "username",
          "display_name",
          "email",
          "current_password",
          "bio",
          "birth_date",
          "birthday_visible",
          "telegram_username",
          "allow_group_add",
          "lang",
        ])
      )
        return;

      const body = (req.body || {}) as Record<string, unknown>;
      const usernameProvided = Object.prototype.hasOwnProperty.call(body, "username");
      const displayProvided = Object.prototype.hasOwnProperty.call(body, "display_name");
      const emailProvided = Object.prototype.hasOwnProperty.call(body, "email");
      const bioProvided = Object.prototype.hasOwnProperty.call(body, "bio");
      const birthProvided = Object.prototype.hasOwnProperty.call(body, "birth_date");
      const birthdayVisibilityProvided = Object.prototype.hasOwnProperty.call(
        body,
        "birthday_visible"
      );
      const telegramProvided = Object.prototype.hasOwnProperty.call(body, "telegram_username");
      const allowGroupAddProvided = Object.prototype.hasOwnProperty.call(body, "allow_group_add");

      if (
        !usernameProvided &&
        !displayProvided &&
        !emailProvided &&
        !bioProvided &&
        !birthProvided &&
        !birthdayVisibilityProvided &&
        !telegramProvided &&
        !allowGroupAddProvided
      ) {
        res.status(400).json({
          code: "NO_CHANGES",
          detail: "Укажите, что нужно изменить в профиле.",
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
        nextDisplayName = nextUsername;
      }

      let nextBio = current.bio || null;
      if (bioProvided) {
        const normalized = normalizeBio(body.bio);
        if (normalized === undefined) {
          res.status(400).json({
            code: "INVALID_BIO",
            detail: `Описание должно быть не длиннее ${MAX_BIO_LENGTH} символов.`,
          });
          return;
        }
        nextBio = normalized;
      }

      // Email is used by the password-reset flow, so it is treated as a
      // security-relevant field: changing it requires the current password (see
      // the profileChanged block below), and a new value is stored lower-cased
      // and only after its owner confirms a code sent to that mailbox.
      const currentEmail = current.email ? current.email.toLowerCase() : null;
      let emailIntent:
        | { kind: "none" }
        | { kind: "clear" }
        | { kind: "verify"; email: string }
        | { kind: "duplicate"; email: string }
        | { kind: "direct"; email: string } = { kind: "none" };

      if (emailProvided) {
        let requestedEmail: string | null = null;
        if (body.email === null || body.email === "") {
          requestedEmail = null;
        } else if (typeof body.email === "string") {
          const cleanEmail = body.email.trim().toLowerCase();
          if (cleanEmail && (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail))) {
            res.status(400).json({
              code: "INVALID_EMAIL",
              detail: "Указан некорректный адрес электронной почты.",
            });
            return;
          }
          requestedEmail = cleanEmail || null;
        } else {
          res.status(400).json({
            code: "INVALID_EMAIL",
            detail: "Указан некорректный адрес электронной почты.",
          });
          return;
        }

        const pendingEmail = current.pending_email ? current.pending_email.toLowerCase() : null;
        if (requestedEmail === null) {
          // Removing the address is immediate: it only closes a recovery path.
          emailIntent = { kind: "clear" };
        } else if (requestedEmail === currentEmail) {
          emailIntent = { kind: "none" };
        } else if (requestedEmail === pendingEmail) {
          // The same address is already waiting for its code: saving other
          // fields must not mail a second letter.
          emailIntent = { kind: "duplicate", email: requestedEmail };
        } else if (!emailDeliveryAvailable) {
          emailIntent = { kind: "direct", email: requestedEmail };
        } else {
          emailIntent = { kind: "verify", email: requestedEmail };
        }
      }

      // A pending request still counts as an email change, so the same password
      // confirmation protects it.
      const emailChanged = emailIntent.kind !== "none";

      // `users.email` keeps the confirmed value; a new address waits in
      // `pending_email` until its code is used. Clearing removes both.
      let nextEmail = current.email || null;
      let nextEmailVerifiedAt = current.email_verified_at || null;
      let nextPendingEmail = current.pending_email || null;
      if (emailIntent.kind === "clear") {
        nextEmail = null;
        nextEmailVerifiedAt = null;
        nextPendingEmail = null;
      } else if (emailIntent.kind === "direct") {
        nextPendingEmail = null;
        nextEmail = emailIntent.email;
        nextEmailVerifiedAt = new Date().toISOString();
      }

      let nextBirthDate = current.birth_date || null;
      if (birthProvided) {
        if (body.birth_date === null || body.birth_date === "") {
          nextBirthDate = null;
        } else if (typeof body.birth_date === "string" && isValidBirthDate(body.birth_date)) {
          nextBirthDate = body.birth_date;
        } else {
          res.status(400).json({
            code: "INVALID_BIRTH_DATE",
            detail: "Укажите корректную дату рождения в формате ГГГГ-ММ-ДД.",
          });
          return;
        }
      }

      let nextBirthdayVisible = Number(current.birthday_visible ?? 1) === 1;
      if (birthdayVisibilityProvided) {
        if (typeof body.birthday_visible !== "boolean") {
          res.status(400).json({
            code: "INVALID_BIRTHDAY_VISIBILITY",
            detail: "Настройка видимости дня рождения должна быть логическим значением.",
          });
          return;
        }
        nextBirthdayVisible = body.birthday_visible;
      }

      let nextTelegram = current.telegram_username || null;
      if (telegramProvided) {
        const normalized = normalizeTelegramUsername(body.telegram_username);
        if (normalized === undefined) {
          res.status(400).json({
            code: "INVALID_TELEGRAM_USERNAME",
            detail: "Укажите ник Telegram через @, например @username (5–32 символа: латинские буквы, цифры и _).",
          });
          return;
        }
        nextTelegram = normalized;
      }

      let nextAllowGroupAdd = Number(current.allow_group_add ?? 1) === 1;
      if (allowGroupAddProvided) {
        if (typeof body.allow_group_add !== "boolean") {
          res.status(400).json({
            code: "INVALID_ALLOW_GROUP_ADD",
            detail: "Разрешение добавлять вас в группы должно быть логическим значением.",
          });
          return;
        }
        nextAllowGroupAdd = body.allow_group_add;
      }

      const profileChanged =
        usernameChanged ||
        emailChanged ||
        nextEmail !== (current.email || null) ||
        nextDisplayName !== (current.display_name || current.username) ||
        nextBio !== (current.bio || null) ||
        nextBirthDate !== (current.birth_date || null) ||
        nextBirthdayVisible !== (Number(current.birthday_visible ?? 1) === 1) ||
        nextTelegram !== (current.telegram_username || null) ||
        nextAllowGroupAdd !== (Number(current.allow_group_add ?? 1) === 1);

      if (!profileChanged) {
        res.status(400).json({
          code: "NO_CHANGES",
          detail: "Данные профиля не изменились.",
        });
        return;
      }

      // Username and email both identify the account (login name, password
      // reset), so either change is confirmed with the current password.
      if (usernameChanged || emailChanged) {
        const currentPassword = body.current_password;
        if (
          typeof currentPassword !== "string" ||
          !(await verifyPassword(currentPassword, current.password_hash))
        ) {
          let detail = "Для изменения адреса почты введите текущий пароль.";
          if (usernameChanged && emailChanged) {
            detail = "Для изменения имени пользователя или адреса почты введите текущий пароль.";
          } else if (usernameChanged) {
            detail = "Для изменения имени пользователя введите текущий пароль.";
          }
          res.status(400).json({
            code: "INVALID_CURRENT_PASSWORD",
            detail,
          });
          return;
        }

        if (usernameChanged) {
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

        if (emailIntent.kind === "verify" || emailIntent.kind === "direct") {
          // The address must be free right now, otherwise the letter would be
          // sent to a mailbox that belongs to somebody else.
          releaseExpiredPendingEmails(new Date().toISOString());
          if (emailOwnerId(emailIntent.email, current.id)) {
            res.status(400).json({
              code: "EMAIL_TAKEN",
              detail: "Этот адрес электронной почты уже используется другим аккаунтом.",
            });
            return;
          }
        }
      }

      // The profile row and the pending verification are written in one
      // transaction. Before this, a mailbox that turned out to be taken made
      // the client see 400 EMAIL_TAKEN even though the rest of the profile had
      // already been saved — the UI then showed neither the change nor the code.
      let issuedVerification: ReturnType<typeof issueEmailVerification> | null = null;
      const applyProfile = db.transaction(() => {
        db.prepare(
          "UPDATE users SET username = ?, display_name = ?, email = ?, email_verified_at = ?, pending_email = ?, bio = ?, birth_date = ?, birthday_visible = ?, telegram_username = ?, allow_group_add = ? WHERE id = ?"
        ).run(
          nextUsername,
          nextDisplayName,
          nextEmail,
          nextEmailVerifiedAt,
          nextPendingEmail,
          nextBio,
          nextBirthDate,
          nextBirthdayVisible ? 1 : 0,
          nextTelegram,
          nextAllowGroupAdd ? 1 : 0,
          current.id
        );

        // Removing the address, or saving it without a mail path, closes every
        // outstanding request: its letter must not revive an address that is
        // no longer waiting for a code.
        if (emailIntent.kind === "clear" || emailIntent.kind === "direct") {
          db.prepare(
            "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
          ).run(new Date().toISOString(), current.id);
        }

        // The address itself only leaves `pending_email` after confirmation, so
        // the letter is issued together with the profile it belongs to.
        if (emailIntent.kind === "verify") {
          issuedVerification = issueEmailVerification(current.id, emailIntent.email);
        }
      });

      try {
        applyProfile();
      } catch (err: any) {
        // UNIQUE for an index, TRIGGER for a constraint raised by SQL, PRIMARY
        // KEY for the other: all of them mean "this value is already taken".
        if (typeof err?.code === "string" && err.code.startsWith("SQLITE_CONSTRAINT")) {
          // Two accounts may race for the same mailbox: the unique index on
          // `pending_email` lets exactly one of them through, and the loser is
          // rolled back to the profile it had before the request.
          const constraintText = String(err?.message || "");
          if (
            /pending_email/i.test(constraintText) ||
            constraintText.includes("users.email") ||
            constraintText.includes("idx_users_email_lower")
          ) {
            res.status(400).json({
              code: "EMAIL_TAKEN",
              detail: "Этот адрес электронной почты уже используется другим аккаунтом.",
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

      // Sending happens after the commit: a slow SMTP server must not hold the
      // write transaction, and a failed letter still leaves a saved profile.
      let emailVerificationSent = false;
      if (issuedVerification !== null && emailIntent.kind === "verify") {
        try {
          emailVerificationSent = deliverEmailVerification(
            req,
            { username: nextUsername, display_name: nextDisplayName },
            emailIntent.email,
            issuedVerification,
            mailLangOf(body)
          );
        } catch (err) {
          console.error("[auth] email verification could not be sent:", err);
        }
      }

      const fresh = db.prepare("SELECT * FROM users WHERE id = ?").get(current.id) as UserRecord;
      res.json({ ...formatUser(fresh), email_verification_sent: emailVerificationSent });
    } catch (err) {
      next(err);
    }
  });

  // --- Email availability and confirmation -------------------------------

  /**
   * "Is this address still free?" for the profile form and the registration
   * screen. A taken address is already revealed by registration itself, so this
   * endpoint adds no new enumeration surface; the answer is the same shape for
   * every caller.
   */
  router.get("/email-availability", emailCheckLimiter, (rawReq, res) => {
    const raw = typeof rawReq.query.email === "string" ? rawReq.query.email : "";
    const email = raw.trim().toLowerCase();
    if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
      res.status(400).json({
        code: "INVALID_EMAIL",
        detail: "Укажите корректный адрес электронной почты.",
      });
      return;
    }
    releaseExpiredPendingEmails(new Date().toISOString());
    // Asking about the address that is already yours must not say "taken".
    const self = optionalUserId(rawReq) || "";
    res.json({ email, available: !emailOwnerId(email, self) });
  });

  /**
   * One-click confirmation from the letter. No session is required: the token is
   * the proof that the person can read that mailbox, and the same link has to
   * work on a phone where nobody is signed in.
   */
  router.post("/email/verify-link", emailVerifyIpLimiter, (rawReq, res) => {
    if (!rejectUnknownFields(rawReq, res, ["token"])) return;
    const token = typeof rawReq.body?.token === "string" ? rawReq.body.token.trim() : "";
    if (!/^[a-f0-9]{64}$/.test(token)) {
      res.status(400).json({
        code: "INVALID_EMAIL_CODE",
        detail: "Ссылка недействительна или устарела. Отправьте письмо ещё раз.",
      });
      return;
    }

    const verification = db
      .prepare("SELECT * FROM email_verifications WHERE token_hash = ?")
      .get(hashResetCode(token)) as EmailVerificationRecord | undefined;
    const outcome = verification
      ? finalizeEmailVerification(verification)
      : ({ ok: false, code: "INVALID_EMAIL_CODE" } as const);

    if (!outcome.ok) {
      const messages: Record<string, string> = {
        INVALID_EMAIL_CODE: "Ссылка недействительна или устарела. Отправьте письмо ещё раз.",
        EMAIL_CODE_EXPIRED: "Срок действия ссылки истёк. Отправьте письмо ещё раз.",
        EMAIL_CODE_LOCKED: "Слишком много попыток. Отправьте новое письмо.",
        EMAIL_TAKEN: "Этот адрес уже подтверждён другим аккаунтом.",
      };
      res.status(400).json({ code: outcome.code, detail: messages[outcome.code] });
      return;
    }

    res.json({ verified: true, email: outcome.email });
  });

  /** Confirmation with the 6-digit code while signed in. */
  router.post("/me/email/verify", authenticateUser, emailVerifyLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["code"])) return;
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!/^\d{6}$/.test(code)) {
      res.status(400).json({
        code: "INVALID_EMAIL_CODE",
        detail: "Введите 6-значный код из письма.",
      });
      return;
    }

    const verification = db
      .prepare(
        `SELECT * FROM email_verifications
         WHERE user_id = ? AND used_at IS NULL
         ORDER BY created_at DESC, rowid DESC LIMIT 1`
      )
      .get(req.user!.id) as EmailVerificationRecord | undefined;

    if (!verification) {
      res.status(400).json({
        code: "INVALID_EMAIL_CODE",
        detail: "Нет активного подтверждения. Отправьте письмо ещё раз.",
      });
      return;
    }

    if (!verifyResetCodeHash(code, verification.code_hash)) {
      const attempts = verification.attempts + 1;
      const locked = attempts >= MAX_EMAIL_VERIFICATION_ATTEMPTS;
      db.prepare("UPDATE email_verifications SET attempts = ?, used_at = ? WHERE id = ?").run(
        attempts,
        locked ? new Date().toISOString() : null,
        verification.id
      );
      res.status(locked ? 429 : 400).json({
        code: locked ? "EMAIL_CODE_LOCKED" : "INVALID_EMAIL_CODE",
        detail: locked
          ? "Слишком много попыток. Отправьте новое письмо."
          : "Неверный код. Проверьте письмо и попробуйте снова.",
      });
      return;
    }

    const outcome = finalizeEmailVerification(verification);
    if (!outcome.ok) {
      const messages: Record<string, string> = {
        INVALID_EMAIL_CODE: "Код недействителен. Отправьте письмо ещё раз.",
        EMAIL_CODE_EXPIRED: "Срок действия кода истёк. Отправьте письмо ещё раз.",
        EMAIL_CODE_LOCKED: "Слишком много попыток. Отправьте новое письмо.",
        EMAIL_TAKEN: "Этот адрес уже подтверждён другим аккаунтом.",
      };
      res.status(outcome.code === "EMAIL_CODE_LOCKED" ? 429 : 400).json({
        code: outcome.code,
        detail: messages[outcome.code],
      });
      return;
    }

    res.json({ verified: true, email: outcome.email });
  });

  /** Sends the letter again for the address that is currently waiting. */
  router.post("/me/email/resend", authenticateUser, emailVerifyLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["lang"])) return;

    const current = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user!.id) as
      | UserRecord
      | undefined;
    const pending = current?.pending_email || null;
    if (!current || !pending) {
      res.status(400).json({
        code: "NO_PENDING_EMAIL",
        detail: "Нет адреса, ожидающего подтверждения.",
      });
      return;
    }
    if (!emailDeliveryAvailable) {
      res.status(503).json({
        code: "SMTP_NOT_CONFIGURED",
        detail: "Отправка писем (SMTP) не настроена на этом сервере. Обратитесь к администратору.",
      });
      return;
    }

    const last = db
      .prepare(
        "SELECT created_at FROM email_verifications WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1"
      )
      .get(current.id) as { created_at: string } | undefined;
    const lastMs = last ? Date.parse(last.created_at) : NaN;
    if (Number.isFinite(lastMs) && Date.now() - lastMs < EMAIL_VERIFICATION_RESEND_MS) {
      const retryAfter = Math.max(
        1,
        Math.ceil((EMAIL_VERIFICATION_RESEND_MS - (Date.now() - lastMs)) / 1000)
      );
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        code: "EMAIL_VERIFICATION_TOO_SOON",
        detail: `Письмо уже отправлено. Повторить можно через ${retryAfter} с.`,
        retry_after: retryAfter,
      });
      return;
    }

    const issued = issueEmailVerification(current.id, pending);
    const sent = deliverEmailVerification(
      req,
      { username: current.username, display_name: current.display_name },
      pending,
      issued,
      mailLangOf(req.body)
    );
    res.json({ pending_email: pending, email_verification_sent: sent });
  });

  /** Drops the pending address and closes its codes. */
  router.post("/me/email/cancel", authenticateUser, emailVerifyLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, [])) return;
    const nowIso = new Date().toISOString();
    db.transaction(() => {
      db.prepare("UPDATE users SET pending_email = NULL WHERE id = ?").run(req.user!.id);
      db.prepare(
        "UPDATE email_verifications SET used_at = ? WHERE user_id = ? AND used_at IS NULL"
      ).run(nowIso, req.user!.id);
    })();
    res.json({ pending_email: undefined, success: true });
  });

  router.post("/me/onboarding", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    db.prepare("UPDATE users SET onboarding_completed_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      req.user!.id
    );
    res.json({ onboarding_completed: true });
  });

  const keyDateLimiter = createAccountRateLimiter(
    { windowMs: 15 * 60 * 1000, max: 120 },
    enableRateLimit
  );

  router.get("/me/key-dates", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const rows = db
      .prepare(
        `SELECT id, title, date_at, recurring, created_at, updated_at
         FROM user_key_dates WHERE user_id = ?
         ORDER BY substr(date_at, 6, 5), date_at, created_at`
      )
      .all(req.user!.id) as Array<{
      id: string;
      title: string;
      date_at: string;
      recurring: number;
      created_at: string;
      updated_at: string;
    }>;
    res.json(rows.map(formatKeyDate));
  });

  const readKeyDateBody = (
    body: Record<string, unknown>,
    partial: boolean
  ):
    | { ok: true; title?: string; date_at?: string; recurring?: number }
    | { ok: false; code: string; detail: string } => {
    const result: { title?: string; date_at?: string; recurring?: number } = {};

    if (!partial || Object.prototype.hasOwnProperty.call(body, "title")) {
      if (typeof body.title !== "string") {
        return { ok: false, code: "INVALID_KEY_DATE", detail: "Укажите название даты." };
      }
      const title = body.title.trim().replace(/\s+/g, " ");
      if (
        title.length < 1 ||
        title.length > MAX_KEY_DATE_TITLE_LENGTH ||
        CONTROL_CHARS_REGEX.test(title)
      ) {
        return {
          ok: false,
          code: "INVALID_KEY_DATE",
          detail: `Название должно содержать от 1 до ${MAX_KEY_DATE_TITLE_LENGTH} символов.`,
        };
      }
      result.title = title;
    }

    if (!partial || Object.prototype.hasOwnProperty.call(body, "date_at")) {
      if (
        typeof body.date_at !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(body.date_at) ||
        Number.isNaN(new Date(`${body.date_at}T00:00:00.000Z`).getTime()) ||
        new Date(`${body.date_at}T00:00:00.000Z`).toISOString().slice(0, 10) !== body.date_at ||
        body.date_at < "1900-01-01" ||
        body.date_at > "2100-12-31"
      ) {
        return {
          ok: false,
          code: "INVALID_KEY_DATE",
          detail: "Укажите корректную дату в формате ГГГГ-ММ-ДД.",
        };
      }
      result.date_at = body.date_at;
    }

    if (Object.prototype.hasOwnProperty.call(body, "recurring")) {
      if (typeof body.recurring !== "boolean") {
        return {
          ok: false,
          code: "INVALID_KEY_DATE",
          detail: "Поле повторения должно быть логическим значением.",
        };
      }
      result.recurring = body.recurring ? 1 : 0;
    } else if (!partial) {
      result.recurring = 1;
    }

    return { ok: true, ...result };
  };

  router.post("/me/key-dates", authenticateUser, keyDateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["title", "date_at", "recurring"])) return;
    const body = (req.body || {}) as Record<string, unknown>;
    const parsed = readKeyDateBody(body, false);
    if (!parsed.ok) {
      res.status(400).json({ code: parsed.code, detail: parsed.detail });
      return;
    }

    const count = db
      .prepare("SELECT COUNT(*) AS count FROM user_key_dates WHERE user_id = ?")
      .get(req.user!.id) as { count: number };
    if (count.count >= MAX_KEY_DATES_PER_USER) {
      res.status(400).json({
        code: "KEY_DATE_LIMIT",
        detail: `Можно сохранить не больше ${MAX_KEY_DATES_PER_USER} ключевых дат.`,
      });
      return;
    }

    const id = "kd_" + crypto.randomBytes(8).toString("hex");
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_key_dates (id, user_id, title, date_at, recurring, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, req.user!.id, parsed.title!, parsed.date_at!, parsed.recurring ?? 1, now, now);
    const row = db
      .prepare(
        "SELECT id, title, date_at, recurring, created_at, updated_at FROM user_key_dates WHERE id = ?"
      )
      .get(id) as {
      id: string;
      title: string;
      date_at: string;
      recurring: number;
      created_at: string;
      updated_at: string;
    };
    res.status(201).json(formatKeyDate(row));
  });

  router.patch("/me/key-dates/:id", authenticateUser, keyDateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["title", "date_at", "recurring"])) return;
    const id = String(req.params.id || "");
    const existing = db
      .prepare("SELECT * FROM user_key_dates WHERE id = ? AND user_id = ?")
      .get(id, req.user!.id) as
      | {
          id: string;
          title: string;
          date_at: string;
          recurring: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ code: "KEY_DATE_NOT_FOUND", detail: "Дата не найдена." });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const parsed = readKeyDateBody(body, true);
    if (!parsed.ok) {
      res.status(400).json({ code: parsed.code, detail: parsed.detail });
      return;
    }
    const title = parsed.title ?? existing.title;
    const dateAt = parsed.date_at ?? existing.date_at;
    const recurring = parsed.recurring ?? existing.recurring;
    db.prepare(
      "UPDATE user_key_dates SET title = ?, date_at = ?, recurring = ?, updated_at = ? WHERE id = ?"
    ).run(title, dateAt, recurring, new Date().toISOString(), id);
    const row = db
      .prepare(
        "SELECT id, title, date_at, recurring, created_at, updated_at FROM user_key_dates WHERE id = ?"
      )
      .get(id) as {
      id: string;
      title: string;
      date_at: string;
      recurring: number;
      created_at: string;
      updated_at: string;
    };
    res.json(formatKeyDate(row));
  });

  router.delete("/me/key-dates/:id", authenticateUser, keyDateLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const result = db
      .prepare("DELETE FROM user_key_dates WHERE id = ? AND user_id = ?")
      .run(String(req.params.id || ""), req.user!.id);
    if (result.changes === 0) {
      res.status(404).json({ code: "KEY_DATE_NOT_FOUND", detail: "Дата не найдена." });
      return;
    }
    res.json({ success: true });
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
          typeof new_password !== "string"
        ) {
          res.status(400).json({
            code: "INVALID_PASSWORD",
            detail: "Укажите текущий и новый пароль.",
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

        const passwordPolicyError = validateNewPassword(new_password, {
          username: current.username,
          email: current.email || undefined,
        });
        if (passwordPolicyError) {
          res.status(400).json(passwordPolicyError);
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

  /**
   * Self-service account deletion. The current password is required so a
   * borrowed session cannot destroy the account, and the user row is removed
   * inside one transaction: every related table uses ON DELETE CASCADE, so
   * memberships, messages, sessions and owned classrooms disappear with it.
   * Uploaded bytes live on disk outside SQLite and are removed afterwards,
   * best effort, because a failed unlink must not resurrect the account.
   */
  router.delete("/me", authenticateUser, accountDeleteLimiter, async (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["password"])) return;

      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!password || password.length > MAX_PASSWORD_LENGTH) {
        res.status(400).json({
          code: "INVALID_CURRENT_PASSWORD",
          detail: "Введите текущий пароль, чтобы удалить аккаунт.",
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

      if (!(await verifyPassword(password, current.password_hash))) {
        res.status(400).json({
          code: "INVALID_CURRENT_PASSWORD",
          detail: "Неверный пароль. Введите текущий пароль, чтобы удалить аккаунт.",
        });
        return;
      }

      const uploadedFiles = new Set<string>();
      const messageRows = db
        .prepare(
          `SELECT image_path AS file_path FROM messages
           WHERE image_path IS NOT NULL
             AND (sender_id = ? OR classroom_id IN (SELECT id FROM classrooms WHERE owner_id = ?))`
        )
        .all(current.id, current.id) as Array<{ file_path: string }>;
      const scheduleRows = db
        .prepare(
          `SELECT file_path FROM class_schedule_images
           WHERE uploader_id = ?
              OR classroom_id IN (SELECT id FROM classrooms WHERE owner_id = ?)`
        )
        .all(current.id, current.id) as Array<{ file_path: string }>;
      const storeFileRows = db
        .prepare(
          `SELECT file_path FROM class_files
           WHERE file_path IS NOT NULL
             AND (uploader_id = ? OR classroom_id IN (SELECT id FROM classrooms WHERE owner_id = ?))`
        )
        .all(current.id, current.id) as Array<{ file_path: string }>;
      for (const row of [...messageRows, ...scheduleRows, ...storeFileRows]) {
        if (row.file_path) uploadedFiles.add(row.file_path);
      }

      db.transaction(() => {
        db.prepare("DELETE FROM users WHERE id = ?").run(current.id);
      })();

      for (const filePath of uploadedFiles) {
        try {
          removeStoredImage(uploadDir, filePath);
        } catch {
          // Orphaned image bytes are safe to leave behind; the rows are gone.
        }
      }

      try {
        fs.mkdirSync(avatarDir, { recursive: true });
        const versionPrefix = `${current.id}-`;
        const legacyNames = new Set([`${current.id}.jpg`, `${current.id}.png`]);
        for (const entry of fs.readdirSync(avatarDir)) {
          if (entry.startsWith(versionPrefix) || legacyNames.has(entry)) {
            fs.rmSync(path.join(avatarDir, entry), { force: true });
          }
        }
      } catch {
        // Same best-effort policy as the image cleanup above.
      }

      res.clearCookie(SESSION_COOKIE_NAME, getCookieOptions(req, false));
      res.json({ success: true, message: "Аккаунт удалён." });
    } catch (err) {
      next(err);
    }
  });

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

      // Only a confirmed address may receive a reset code: an address that was
      // never proven could belong to a stranger, and a code sent there would hand
      // them somebody else's account (typo or squatting).
      const user = db
        .prepare(
          "SELECT * FROM users WHERE email IS NOT NULL AND email_verified_at IS NOT NULL AND LOWER(email) = LOWER(?)"
        )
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
            if (!sent && process.env.NODE_ENV === "development") {
              console.log(`[DEV OTP] Пользователь: ${user.username} | Код: ${code}`);
            } else if (!sent) {
              console.warn(
                "[SMTP NOT CONFIGURED] Запрошен сброс пароля, но отправка письма не удалась."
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

  router.post("/password-reset/confirm", resetConfirmIpLimiter, resetConfirmLimiter, async (req, res, next) => {
    try {
      if (!rejectUnknownFields(req, res, ["email", "code", "new_password"])) return;
      const { email, code, new_password } = req.body || {};
      const cleanEmail = typeof email === "string" ? email.trim() : "";
      const cleanCode = typeof code === "string" ? code.trim() : "";

      if (
        !cleanEmail ||
        !EMAIL_REGEX.test(cleanEmail) ||
        !/^\d{6}$/.test(cleanCode) ||
        typeof new_password !== "string"
      ) {
        res.status(400).json({
          code: "INVALID_RESET_INPUT",
          detail: "Укажите почту, 6-значный код и новый пароль.",
        });
        return;
      }

      // Validate the prospective password before looking the email up, so an
      // unknown address and a known address with a weak password cannot be
      // distinguished by the error response.
      const passwordPolicyError = validateNewPassword(new_password);
      if (passwordPolicyError) {
        res.status(400).json(passwordPolicyError);
        return;
      }

      const user = db
        .prepare(
          "SELECT * FROM users WHERE email IS NOT NULL AND email_verified_at IS NOT NULL AND LOWER(email) = LOWER(?)"
        )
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
