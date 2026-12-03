import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { listCalendarItems } from "./personalCalendar.ts";
import { zonedTimeToUtc } from "./recurrence.ts";

/**
 * Telegram is an optional personal convenience: it mirrors what one user is
 * already allowed to see, never group-private data, and can be unlinked at any
 * moment. Official school notifications must still go through the channels the
 * school is required to use (MAX / Сферум), not through this bot.
 */

export type DigestMode = "off" | "personal" | "groups";

export interface TelegramConfig {
  token: string | null;
  botUsername: string | null;
  webhookSecret: string | null;
}

export interface TelegramLinkRow {
  user_id: string;
  chat_id: string;
  username: string | null;
  digest_mode: DigestMode;
  digest_time: string;
  timezone: string;
  last_digest_on: string | null;
  linked_at: string;
  updated_at: string;
}

export interface TelegramUpdate {
  message?: {
    chat?: { id?: number | string; username?: string; first_name?: string };
    from?: { username?: string };
    text?: string;
  };
}

type Fetcher = typeof fetch;

export function telegramConfig(env: NodeJS.ProcessEnv = process.env): TelegramConfig {
  const token = (env.TELEGRAM_BOT_TOKEN || "").trim() || null;
  const username = (env.TELEGRAM_BOT_USERNAME || "").trim().replace(/^@/, "") || null;
  const webhookSecret = (env.TELEGRAM_WEBHOOK_SECRET || "").trim() || null;
  return { token, botUsername: username, webhookSecret };
}

const LINK_CODE_TTL_MS = 10 * 60_000;
const TELEGRAM_MESSAGE_LIMIT = 3900;

function iso(date: Date): string {
  return date.toISOString();
}

interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function wallParts(date: Date, timeZone: string): WallParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

function dateKey(parts: { year: number; month: number; day: number }): string {
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function isValidDigestTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function createTelegramLinkCode(
  db: Database.Database,
  userId: string,
  now = new Date()
): { code: string; expires_at: string } {
  const code = crypto.randomBytes(9).toString("base64url");
  const expires = new Date(now.getTime() + LINK_CODE_TTL_MS);
  db.transaction(() => {
    db.prepare("DELETE FROM telegram_link_codes WHERE user_id = ?").run(userId);
    db.prepare(
      "INSERT INTO telegram_link_codes (code, user_id, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)"
    ).run(code, userId, iso(now), iso(expires));
  })();
  return { code, expires_at: iso(expires) };
}

export function linkTelegramChat(
  db: Database.Database,
  code: string,
  chatId: string,
  username: string | null,
  now = new Date()
): { ok: true; userId: string } | { ok: false; reason: "expired" | "invalid" } {
  const row = db
    .prepare(
      "SELECT code, user_id, expires_at, used_at FROM telegram_link_codes WHERE code = ?"
    )
    .get(code) as
    | { code: string; user_id: string; expires_at: string; used_at: string | null }
    | undefined;
  if (!row || row.used_at || new Date(row.expires_at).getTime() < now.getTime()) {
    return { ok: false, reason: row ? "expired" : "invalid" };
  }
  const nowIso = iso(now);
  db.transaction(() => {
    // A chat belongs to one account at a time. Re-linking replaces the old link
    // instead of keeping a second shadow subscription.
    db.prepare("DELETE FROM telegram_links WHERE chat_id = ?").run(chatId);
    db.prepare("DELETE FROM telegram_links WHERE user_id = ?").run(row.user_id);
    db.prepare(
      `INSERT INTO telegram_links
         (user_id, chat_id, username, digest_mode, digest_time, timezone, last_digest_on, linked_at, updated_at)
       VALUES (?, ?, ?, 'off', '19:00', 'UTC', NULL, ?, ?)`
    ).run(row.user_id, chatId, username, nowIso, nowIso);
    db.prepare("UPDATE telegram_link_codes SET used_at = ? WHERE code = ?").run(nowIso, code);
    db.prepare("DELETE FROM telegram_link_codes WHERE user_id = ? AND code <> ?").run(
      row.user_id,
      code
    );
  })();
  return { ok: true, userId: row.user_id };
}

export function unlinkTelegramChat(db: Database.Database, chatId: string): boolean {
  const result = db.prepare("DELETE FROM telegram_links WHERE chat_id = ?").run(chatId);
  return result.changes > 0;
}

export function getTelegramLink(
  db: Database.Database,
  userId: string
): TelegramLinkRow | undefined {
  return db
    .prepare("SELECT * FROM telegram_links WHERE user_id = ?")
    .get(userId) as TelegramLinkRow | undefined;
}

function formatTime(isoValue: string, timeZone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(isoValue));
}

function formatDayLabel(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);
}

/**
 * Builds tomorrow's digest from the same visibility query the personal calendar
 * uses. Deterministic on purpose: no generated prose, no notes, no links.
 */
export function buildDigest(
  db: Database.Database,
  userId: string,
  mode: Exclude<DigestMode, "off">,
  timeZone: string,
  now = new Date()
): string {
  const current = wallParts(now, timeZone);
  const tomorrow = new Date(Date.UTC(current.year, current.month - 1, current.day + 1));
  const target = {
    year: tomorrow.getUTCFullYear(),
    month: tomorrow.getUTCMonth() + 1,
    day: tomorrow.getUTCDate(),
  };
  const from = zonedTimeToUtc(target.year, target.month, target.day, 0, 0, timeZone);
  const to = zonedTimeToUtc(target.year, target.month, target.day + 1, 0, 0, timeZone);
  const items = listCalendarItems(db, userId, { from: from.toISOString(), to: to.toISOString() })
    .filter((item) => !item.hidden)
    .filter((item) => (mode === "groups" ? item.kind === "class" : true))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  const header = `📅 Завтра, ${formatDayLabel(from, timeZone)}`;
  if (items.length === 0) {
    return `${header}\n\nСобытий нет.`;
  }

  const lines: string[] = [header, ""];
  if (mode === "groups") {
    const groups = new Map<string, typeof items>();
    for (const item of items) {
      const key = item.classroom_name || item.source_name || "Группа";
      const bucket = groups.get(key) || [];
      bucket.push(item);
      groups.set(key, bucket);
    }
    for (const [group, groupItems] of groups) {
      lines.push(`👥 ${group}`);
      for (const item of groupItems) {
        const time = item.all_day ? "весь день" : formatTime(item.starts_at, timeZone);
        lines.push(`• ${time} — ${item.title}`);
      }
      lines.push("");
    }
  } else {
    for (const item of items) {
      const time = item.all_day ? "весь день" : formatTime(item.starts_at, timeZone);
      const source = item.kind === "class" && item.classroom_name ? ` (${item.classroom_name})` : "";
      lines.push(`• ${time} — ${item.title}${source}`);
    }
  }
  let text = lines.join("\n").trim();
  if (text.length > TELEGRAM_MESSAGE_LIMIT) {
    text = `${text.slice(0, TELEGRAM_MESSAGE_LIMIT - 20).trimEnd()}\n…`;
  }
  return text;
}

export async function sendTelegramMessage(
  token: string,
  chatId: string,
  text: string,
  fetcher: Fetcher = fetch
): Promise<boolean> {
  try {
    const response = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function botDeepLink(botUsername: string, code: string): string {
  return `https://t.me/${botUsername}?start=${encodeURIComponent(code)}`;
}

const HELP_TEXT =
  "Я присылаю расписание на завтра.\n\n" +
  "/today — расписание на завтра сейчас\n" +
  "/stop — отключить уведомления\n\n" +
  "Настройки (лично или по группам, время) — в календаре на сайте.";

/** Handles one webhook update; always safe to retry. */
export async function handleTelegramUpdate(
  db: Database.Database,
  update: TelegramUpdate,
  options: { token: string; fetcher?: Fetcher; now?: Date }
): Promise<void> {
  const message = update.message;
  const chatId = message?.chat?.id;
  const text = (message?.text || "").trim();
  if (chatId === undefined || chatId === null || !text) return;
  const chat = String(chatId);
  const fetcher = options.fetcher || fetch;
  const now = options.now || new Date();
  const reply = (body: string) => sendTelegramMessage(options.token, chat, body, fetcher);

  if (text.startsWith("/start")) {
    const code = text.split(/\s+/)[1] || "";
    if (!code) {
      await reply(
        "Привет! Откройте календарь на сайте и нажмите «Подключить Telegram» — я запомню этот чат."
      );
      return;
    }
    const linked = linkTelegramChat(db, code, chat, message?.from?.username || message?.chat?.username || null, now);
    await reply(
      linked.ok
        ? "Готово. Расписание на завтра придёт сюда. Настроить время и режим можно на сайте.\n\n" +
            HELP_TEXT.replace(/^.*\n\n/, "")
        : linked.reason === "expired"
          ? "Код устарел. Получите новый в календаре на сайте."
          : "Код не найден. Получите новый в календаре на сайте."
    );
    return;
  }

  const link = db
    .prepare("SELECT * FROM telegram_links WHERE chat_id = ?")
    .get(chat) as TelegramLinkRow | undefined;

  if (text.startsWith("/stop")) {
    const removed = unlinkTelegramChat(db, chat);
    await reply(removed ? "Уведомления отключены." : "Этот чат ещё не подключён.");
    return;
  }

  if (text.startsWith("/today")) {
    if (!link) {
      await reply("Этот чат не подключён. Получите ссылку в календаре на сайте.");
      return;
    }
    const mode = link.digest_mode === "groups" ? "groups" : "personal";
    await reply(buildDigest(db, link.user_id, mode, link.timezone || "UTC", now));
    return;
  }

  await reply(HELP_TEXT);
}

/**
 * Sends one digest per local day per linked chat. The `last_digest_on` marker is
 * written only after Telegram accepts the message, so a restart at 19:00 does
 * not lose the digest, and two scheduler passes do not send it twice.
 */
export async function runDueTelegramDigests(
  db: Database.Database,
  options: { token: string; fetcher?: Fetcher; now?: Date } = { token: "" }
): Promise<number> {
  const { token } = options;
  if (!token) return 0;
  const now = options.now || new Date();
  const fetcher = options.fetcher || fetch;
  const links = db
    .prepare("SELECT * FROM telegram_links WHERE digest_mode <> 'off' LIMIT 200")
    .all() as TelegramLinkRow[];
  let sent = 0;
  for (const link of links) {
    const zone = isValidTimeZone(link.timezone) ? link.timezone : "UTC";
    const local = wallParts(now, zone);
    const today = dateKey(local);
    if (link.last_digest_on === today) continue;
    const [hour, minute] = link.digest_time.split(":").map(Number);
    if (local.hour * 60 + local.minute < hour * 60 + minute) continue;
    const mode = link.digest_mode === "groups" ? "groups" : "personal";
    const text = buildDigest(db, link.user_id, mode, zone, now);
    const ok = await sendTelegramMessage(token, link.chat_id, text, fetcher);
    if (ok) {
      db.prepare(
        "UPDATE telegram_links SET last_digest_on = ?, updated_at = ? WHERE user_id = ?"
      ).run(today, iso(now), link.user_id);
      sent += 1;
    }
  }
  return sent;
}

export function startTelegramScheduler(db: Database.Database): () => void {
  let running = false;
  const tick = () => {
    const config = telegramConfig();
    if (!config.token || running) return;
    running = true;
    void runDueTelegramDigests(db, { token: config.token })
      .catch((error) => console.error("[telegram] digest pass failed:", error))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  const first = setTimeout(tick, 15_000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
