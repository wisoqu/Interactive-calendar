import type Database from "better-sqlite3";
import crypto from "crypto";
// web-push 4 is a native ES module and exposes named functions only.
import {
  generateVAPIDKeys,
  sendNotification,
  setVapidDetails,
} from "web-push";

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

interface PushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

let cachedVapid: VapidConfig | null = null;
let vapidConfigured = false;
// An invalid operator-supplied key pair is fatal until restart; retrying it on
// every request would only spam the log and still cannot deliver anything.
let vapidInvalid = false;

function readSetting(db: Database.Database, key: string): string | null {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

function writeSetting(db: Database.Database, key: string, value: string): void {
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, new Date().toISOString());
}

/**
 * VAPID keys come from the environment when provided (recommended so they
 * survive database resets); otherwise they are generated once and stored in
 * `app_settings`. Rotating them invalidates every existing subscription.
 */
export function getVapidConfig(db: Database.Database): VapidConfig | null {
  if (vapidInvalid) return null;
  if (cachedVapid) return cachedVapid;

  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:noreply@localhost";

  if (publicKey && privateKey) {
    cachedVapid = { publicKey, privateKey, subject };
  } else {
    const storedPublic = readSetting(db, "vapid_public_key");
    const storedPrivate = readSetting(db, "vapid_private_key");
    const storedSubject = readSetting(db, "vapid_subject");
    if (storedPublic && storedPrivate) {
      cachedVapid = { publicKey: storedPublic, privateKey: storedPrivate, subject: storedSubject || subject };
    } else {
      const generated = generateVAPIDKeys();
      writeSetting(db, "vapid_public_key", generated.publicKey);
      writeSetting(db, "vapid_private_key", generated.privateKey);
      writeSetting(db, "vapid_subject", subject);
      cachedVapid = { publicKey: generated.publicKey, privateKey: generated.privateKey, subject };
    }
  }

  if (!vapidConfigured) {
    try {
      setVapidDetails(cachedVapid.subject, cachedVapid.publicKey, cachedVapid.privateKey);
      vapidConfigured = true;
    } catch (error) {
      // Invalid operator-provided keys must not crash the whole server.
      console.error("[push] invalid VAPID configuration:", error);
      vapidInvalid = true;
      cachedVapid = null;
      return null;
    }
  }
  return cachedVapid;
}

export function resetVapidCacheForTests(): void {
  cachedVapid = null;
  vapidConfigured = false;
  vapidInvalid = false;
}

const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "push.services.mozilla.com",
  "notify.windows.com",
  "push.apple.com",
  "push.sandbox.apple.com",
];

/**
 * SSRF guard: the server must only perform POSTs to well-known Web Push
 * services, never to an arbitrary URL supplied by a client.
 */
export function isAllowedPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const hostname = url.hostname.toLowerCase();
  return ALLOWED_PUSH_HOSTS.some(
    (allowed) => hostname === allowed || hostname.endsWith("." + allowed)
  );
}

export function isValidSubscriptionKeys(keys: unknown): keys is { p256dh: string; auth: string } {
  if (!keys || typeof keys !== "object") return false;
  const { p256dh, auth } = keys as Record<string, unknown>;
  return (
    typeof p256dh === "string" &&
    typeof auth === "string" &&
    p256dh.length >= 40 &&
    p256dh.length <= 200 &&
    auth.length >= 8 &&
    auth.length <= 100 &&
    /^[A-Za-z0-9_\-+/=]+$/.test(p256dh) &&
    /^[A-Za-z0-9_\-+/=]+$/.test(auth)
  );
}

const MAX_SUBSCRIPTIONS_PER_USER = 20;

export function saveSubscription(
  db: Database.Database,
  userId: string,
  endpoint: string,
  keys: { p256dh: string; auth: string },
  userAgent: string | null
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO push_subscriptions
       (id, user_id, endpoint, p256dh, auth, user_agent, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       user_agent = excluded.user_agent,
       last_used_at = excluded.last_used_at`
  ).run(
    "psub_" + crypto.randomBytes(10).toString("hex"),
    userId,
    endpoint,
    keys.p256dh,
    keys.auth,
    userAgent ? userAgent.slice(0, 300) : null,
    now,
    now
  );
  db.prepare(
    `DELETE FROM push_subscriptions
     WHERE user_id = ? AND id NOT IN (
       SELECT id FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
     )`
  ).run(userId, userId, MAX_SUBSCRIPTIONS_PER_USER);
}

export function deleteSubscription(
  db: Database.Database,
  userId: string,
  endpoint: string
): void {
  db.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?").run(
    userId,
    endpoint
  );
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  kind?: "class" | "direct" | "event" | "birthday";
  classroom_id?: string;
  peer_id?: string;
  message_id?: string;
  event_id?: string;
  birthday_user_id?: string;
  sender_name?: string;
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, Math.max(1, max - 1)) + "…" : value;
}

export async function sendPushToUsers(
  db: Database.Database,
  userIds: string[],
  payload: PushPayload
): Promise<{ sent: number; removed: number }> {
  const unique = Array.from(new Set(userIds)).slice(0, 500);
  if (unique.length === 0) return { sent: 0, removed: 0 };

  const placeholders = unique.map(() => "?").join(", ");
  const subscriptions = db
    .prepare(
      `SELECT id, user_id, endpoint, p256dh, auth FROM push_subscriptions
       WHERE user_id IN (${placeholders}) LIMIT 1000`
    )
    .all(...unique) as PushSubscriptionRow[];
  // Avoid generating VAPID keys (and any crypto work) for an instance where
  // nobody has opted in to notifications yet.
  if (subscriptions.length === 0) return { sent: 0, removed: 0 };
  if (!getVapidConfig(db)) return { sent: 0, removed: 0 };

  const body = JSON.stringify({
    ...payload,
    body: truncate(payload.body, 160),
    title: truncate(payload.title, 120),
    timestamp: Date.now(),
  });

  let sent = 0;
  const stale: string[] = [];
  // Bound parallelism: a class of 300 subscribers must not open 300 sockets at
  // once on a small VPS.
  const queue = [...subscriptions];
  const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (;;) {
      const subscription = queue.shift();
      if (!subscription) return;
      try {
        await sendNotification(
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
          },
          body,
          { TTL: 3600, urgency: "high", contentEncoding: "aes128gcm" }
        );
        sent += 1;
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) stale.push(subscription.id);
      }
    }
  });
  await Promise.all(workers);

  if (stale.length > 0) {
    const deleteStmt = db.prepare("DELETE FROM push_subscriptions WHERE id = ?");
    const tx = db.transaction(() => {
      for (const id of stale) deleteStmt.run(id);
    });
    tx();
  }
  const live = subscriptions.filter((s) => !stale.includes(s.id));
  if (live.length > 0) {
    db.prepare(
      `UPDATE push_subscriptions SET last_used_at = ? WHERE id IN (${live.map(() => "?").join(", ")})`
    ).run(new Date().toISOString(), ...live.map((s) => s.id));
  }

  return { sent, removed: stale.length };
}
