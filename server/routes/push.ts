import express from "express";
import type Database from "better-sqlite3";
import type { AppRequest } from "../types.ts";
import { createAuthenticateUser, createRateLimiter } from "../middleware.ts";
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
}

export function createPushRouter({ db, enableRateLimit }: PushRouterDeps) {
  const router = express.Router();
  const authenticateUser = createAuthenticateUser(db);
  const subscribeLimiter = createRateLimiter(
    { windowMs: 60_000, max: 30 },
    enableRateLimit,
    (req) => (req as AppRequest).user?.id || ""
  );
  const testLimiter = createRateLimiter(
    { windowMs: 60_000, max: 3 },
    enableRateLimit,
    (req) => (req as AppRequest).user?.id || ""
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
