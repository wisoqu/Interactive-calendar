import crypto from "node:crypto";
import express from "express";
import type Database from "better-sqlite3";
import type { AppRequest, RateLimitConfig } from "../types.ts";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  installRouteRateLimits,
} from "../middleware.ts";
import { rejectUnknownFields } from "../validation.ts";
import {
  botDeepLink,
  createTelegramLinkCode,
  getTelegramLink,
  handleTelegramUpdate,
  isValidDigestTime,
  isValidTimeZone,
  telegramConfig,
  type DigestMode,
  type TelegramUpdate,
} from "../telegram.ts";

interface TelegramRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
  /** Test seam: never sends to the real Telegram API in the suite. */
  fetcher?: typeof fetch;
}

const MODES: DigestMode[] = ["off", "personal", "groups"];

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createTelegramRouter({
  db,
  enableRateLimit,
  rateLimits,
  fetcher,
}: TelegramRouterDeps) {
  const router = express.Router();
  const config = telegramConfig();
  const configured = Boolean(config.token && config.botUsername);

  // Public webhook. It is registered before the per-route limiter because
  // Telegram retries must not be throttled by the browser-facing budget; the
  // secret header is the access control.
  router.post("/webhook", (rawReq, res) => {
    if (!config.token || !config.webhookSecret) {
      res.status(503).json({ ok: false });
      return;
    }
    const provided = rawReq.get("x-telegram-bot-api-secret-token") || "";
    if (!safeEqual(provided, config.webhookSecret)) {
      res.status(403).json({ ok: false });
      return;
    }
    const update = rawReq.body as TelegramUpdate;
    // Answer Telegram immediately: it retries on non-2xx, and a slow handler
    // would produce duplicate /start processing.
    res.json({ ok: true });
    void handleTelegramUpdate(db, update, {
      token: config.token,
      ...(fetcher ? { fetcher } : {}),
    }).catch((error) => console.error("[telegram] update failed:", error));
  });

  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);

  router.get("/link", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const link = getTelegramLink(db, req.user!.id);
    res.json({
      configured,
      bot_username: config.botUsername,
      linked: Boolean(link),
      chat_username: link?.username || null,
      digest_mode: link?.digest_mode || "off",
      digest_time: link?.digest_time || "19:00",
      timezone: link?.timezone || "UTC",
      linked_at: link?.linked_at || null,
    });
  });

  router.post("/link-code", authenticateUser, (rawReq, res) => {
    if (!configured) {
      res.status(503).json({
        code: "TELEGRAM_NOT_CONFIGURED",
        detail: "Telegram-бот не настроен на сервере.",
      });
      return;
    }
    const req = rawReq as AppRequest;
    const { code, expires_at } = createTelegramLinkCode(db, req.user!.id);
    res.status(201).json({
      code,
      expires_at,
      deep_link: botDeepLink(config.botUsername!, code),
    });
  });

  router.patch("/link", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["digest_mode", "digest_time", "timezone"])) return;
    const link = getTelegramLink(db, req.user!.id);
    if (!link) {
      res.status(404).json({ code: "TELEGRAM_NOT_LINKED", detail: "Telegram ещё не подключён." });
      return;
    }
    const { digest_mode, digest_time, timezone } = req.body || {};
    if (digest_mode !== undefined && !MODES.includes(digest_mode as DigestMode)) {
      res.status(400).json({ code: "INVALID_DIGEST_MODE", detail: "Неизвестный режим дайджеста." });
      return;
    }
    if (digest_time !== undefined && (typeof digest_time !== "string" || !isValidDigestTime(digest_time))) {
      res.status(400).json({ code: "INVALID_DIGEST_TIME", detail: "Время указывается как ЧЧ:ММ." });
      return;
    }
    if (timezone !== undefined && (typeof timezone !== "string" || !isValidTimeZone(timezone))) {
      res.status(400).json({ code: "INVALID_TIMEZONE", detail: "Неизвестный часовой пояс." });
      return;
    }
    db.prepare(
      `UPDATE telegram_links
         SET digest_mode = COALESCE(?, digest_mode),
             digest_time = COALESCE(?, digest_time),
             timezone = COALESCE(?, timezone),
             updated_at = ?
       WHERE user_id = ?`
    ).run(
      digest_mode ?? null,
      digest_time ?? null,
      timezone ?? null,
      new Date().toISOString(),
      req.user!.id
    );
    const updated = getTelegramLink(db, req.user!.id)!;
    res.json({
      digest_mode: updated.digest_mode,
      digest_time: updated.digest_time,
      timezone: updated.timezone,
    });
  });

  router.delete("/link", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    db.prepare("DELETE FROM telegram_links WHERE user_id = ?").run(req.user!.id);
    res.json({ success: true });
  });

  return router;
}
