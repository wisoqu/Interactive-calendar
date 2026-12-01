import express from "express";
import type Database from "better-sqlite3";
import type { AppRequest, RateLimitConfig } from "../types.ts";
import {
  createAccountRateLimiter,
  createAuthenticateUser,
  installRouteRateLimits,
} from "../middleware.ts";
import {
  deleteSubscription,
  getVapidConfig,
  isAllowedPushEndpoint,
  isValidSubscriptionKeys,
  saveSubscription,
  sendPushToUsers,
} from "../push.ts";
import { rejectUnknownFields } from "../validation.ts";

interface PushRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
}

export function createPushRouter({ db, enableRateLimit, rateLimits }: PushRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  const subscribeLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 30 },
    enableRateLimit
  );
  const testLimiter = createAccountRateLimiter(
    { windowMs: 60_000, max: 3 },
    enableRateLimit
  );

  router.get("/public-key", authenticateUser, (_req, res) => {
    const vapid = getVapidConfig(db);
    if (!vapid) {
      res.status(503).json({
        code: "PUSH_UNAVAILABLE",
        detail: "Push-уведомления недоступны: проверьте настройки VAPID.",
      });
      return;
    }
    res.json({ public_key: vapid.publicKey });
  });

  router.post("/subscribe", authenticateUser, subscribeLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["endpoint", "keys"])) return;
    if (!getVapidConfig(db)) {
      res.status(503).json({
        code: "PUSH_UNAVAILABLE",
        detail: "Push-уведомления недоступны: проверьте настройки VAPID.",
      });
      return;
    }

    const endpoint = req.body?.endpoint;
    const keys = req.body?.keys;
    if (
      typeof endpoint !== "string" ||
      endpoint.length > 2048 ||
      !isAllowedPushEndpoint(endpoint) ||
      !isValidSubscriptionKeys(keys)
    ) {
      res.status(400).json({
        code: "INVALID_SUBSCRIPTION",
        detail: "Некорректная подписка на уведомления.",
      });
      return;
    }

    const userAgent = req.get("user-agent") || null;
    saveSubscription(db, req.user!.id, endpoint, keys, userAgent);
    res.status(201).json({ ok: true });
  });

  router.delete("/subscribe", authenticateUser, subscribeLimiter, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["endpoint"])) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2048) {
      res.status(400).json({ code: "INVALID_SUBSCRIPTION", detail: "Укажите endpoint." });
      return;
    }
    deleteSubscription(db, req.user!.id, endpoint);
    res.status(204).end();
  });

  router.post("/test", authenticateUser, testLimiter, (rawReq, res, next) => {
    const req = rawReq as AppRequest;
    if (!getVapidConfig(db)) {
      res.status(503).json({
        code: "PUSH_UNAVAILABLE",
        detail: "Push-уведомления недоступны: проверьте настройки VAPID.",
      });
      return;
    }
    void sendPushToUsers(db, [req.user!.id], {
      title: "Interactive Calendar",
      body: "Уведомления подключены. Всё работает.",
      kind: "class",
      tag: "push-test",
      url: "#/home",
    })
      .then((result) => res.json(result))
      .catch(next);
  });

  return router;
}
