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

function formatShortDayLabel(date: Date, timeZone: string): string {
  const raw = new Intl.DateTimeFormat("ru-RU", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(date);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export interface DayParts {
  year: number;
  month: number;
  day: number;
}

export type SummaryMode = Exclude<DigestMode, "off">;

function addDays(parts: DayParts, days: number): DayParts {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function dayDate(parts: DayParts, timeZone: string): Date {
  return zonedTimeToUtc(parts.year, parts.month, parts.day, 0, 0, timeZone);
}

function localDayKey(isoValue: string, timeZone: string): string {
  return dateKey(wallParts(new Date(isoValue), timeZone));
}

function isSameDay(left: DayParts, right: DayParts): boolean {
  return left.year === right.year && left.month === right.month && left.day === right.day;
}

/**
 * Parses the date forms a person can type into Telegram: 2026-02-03 and
 * 03.02.2026 (the year may be omitted and then means the current local year).
 * Returns null for impossible dates such as 31.02.
 */
export function parseTelegramDate(
  raw: string,
  timeZone: string,
  now = new Date()
): DayParts | null {
  const value = raw.trim();
  let year: number;
  let month: number;
  let day: number;
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (isoMatch) {
    year = Number(isoMatch[1]);
    month = Number(isoMatch[2]);
    day = Number(isoMatch[3]);
  } else {
    const dottedMatch = /^(\d{1,2})[.](\d{1,2})(?:[.](\d{2,4}))?$/.exec(value);
    if (!dottedMatch) return null;
    day = Number(dottedMatch[1]);
    month = Number(dottedMatch[2]);
    const rawYear = dottedMatch[3];
    if (rawYear) {
      year = Number(rawYear);
      if (rawYear.length === 2) year += 2000;
    } else {
      year = wallParts(now, timeZone).year;
    }
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function summaryModeForLink(link: TelegramLinkRow): SummaryMode {
  return link.digest_mode === "groups" ? "groups" : "personal";
}

function visibleItems(
  db: Database.Database,
  userId: string,
  mode: SummaryMode,
  from: Date,
  to: Date
) {
  return listCalendarItems(db, userId, { from: from.toISOString(), to: to.toISOString() })
    .filter((item) => !item.hidden)
    .filter((item) => (mode === "groups" ? item.kind === "class" : true))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

function safeTitle(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function itemGroup(item: { classroom_name: string | null; source_name: string }): string {
  return item.classroom_name || item.source_name || "Группа";
}

function formatItemLine(
  item: {
    all_day: boolean;
    starts_at: string;
    ends_at: string;
    title: string;
    classroom_name: string | null;
    source_name: string;
  },
  timeZone: string,
  includeGroup: boolean
): string {
  const time = item.all_day
    ? "весь день"
    : `${formatTime(item.starts_at, timeZone)}–${formatTime(item.ends_at, timeZone)}`;
  const group = includeGroup ? ` · ${itemGroup(item)}` : "";
  return `• ${time} — ${safeTitle(item.title)}${group}`;
}

function clipMessage(lines: string[]): string {
  let text = lines.join("\n").trim();
  if (text.length > TELEGRAM_MESSAGE_LIMIT) {
    text = `${text.slice(0, TELEGRAM_MESSAGE_LIMIT - 20).trimEnd()}\n…`;
  }
  return text;
}

function dayHeading(parts: DayParts, timeZone: string, now: Date): string {
  const current = wallParts(now, timeZone);
  const date = dayDate(parts, timeZone);
  if (isSameDay(parts, current)) return `Сегодня, ${formatDayLabel(date, timeZone)}`;
  if (isSameDay(parts, addDays(current, 1))) return `Завтра, ${formatDayLabel(date, timeZone)}`;
  return formatDayLabel(date, timeZone);
}

/**
 * Builds a deterministic summary for one local day from the same visibility
 * query the personal calendar uses. No generated prose, no notes, no links.
 */
export function buildDaySummary(
  db: Database.Database,
  userId: string,
  mode: SummaryMode,
  timeZone: string,
  target: DayParts,
  now = new Date()
): string {
  const from = dayDate(target, timeZone);
  const to = dayDate(addDays(target, 1), timeZone);
  const items = visibleItems(db, userId, mode, from, to);
  const header = `📅 ${dayHeading(target, timeZone, now)}`;
  if (items.length === 0) return `${header}\n\nСобытий нет.`;

  const lines: string[] = [header, ""];
  if (mode === "groups") {
    const groups = new Map<string, typeof items>();
    for (const item of items) {
      const key = itemGroup(item);
      const bucket = groups.get(key) || [];
      bucket.push(item);
      groups.set(key, bucket);
    }
    for (const [group, groupItems] of groups) {
      lines.push(`👥 ${group}`);
      for (const item of groupItems) lines.push(formatItemLine(item, timeZone, false));
      lines.push("");
    }
  } else {
    for (const item of items) lines.push(formatItemLine(item, timeZone, true));
  }
  return clipMessage(lines);
}

/** Seven local days starting with `start` (today by default). */
export function buildWeekSummary(
  db: Database.Database,
  userId: string,
  mode: SummaryMode,
  timeZone: string,
  start: DayParts,
  now = new Date()
): string {
  const from = dayDate(start, timeZone);
  const end = dayDate(addDays(start, 7), timeZone);
  const items = visibleItems(db, userId, mode, from, end);
  const last = addDays(start, 6);
  const header =
    `📅 Неделя, ${formatShortDayLabel(from, timeZone)} — ` +
    formatShortDayLabel(dayDate(last, timeZone), timeZone);
  if (items.length === 0) return `${header}\n\nСобытий нет.`;

  const buckets = new Map<string, typeof items>();
  const firstKey = dateKey(start);
  for (const item of items) {
    // An event that began before this window (a long trip, a multi-day
    // intensive) is shown on the first visible day instead of disappearing.
    const rawKey = localDayKey(item.starts_at, timeZone);
    const key = rawKey < firstKey ? firstKey : rawKey;
    const bucket = buckets.get(key) || [];
    bucket.push(item);
    buckets.set(key, bucket);
  }

  const lines: string[] = [header, ""];
  for (let offset = 0; offset < 7; offset += 1) {
    const parts = addDays(start, offset);
    const key = dateKey(parts);
    const dayItems = buckets.get(key);
    if (!dayItems || dayItems.length === 0) continue;
    lines.push(`🗓 ${formatShortDayLabel(dayDate(parts, timeZone), timeZone)}`);
    // A week mixes several classrooms, so keep the group/source suffix even in
    // "groups" mode: otherwise a line "09:00–09:45 — Контрольная" is ambiguous.
    for (const item of dayItems) lines.push(formatItemLine(item, timeZone, true));
    lines.push("");
  }
  return clipMessage(lines);
}

export interface TelegramConflict {
  first: { kind: string; id: string; title: string };
  second: { kind: string; id: string; title: string };
  starts_at: string;
  ends_at: string;
  minutes: number;
}

/**
 * Real time overlaps between the person's visible timed items. All-day items
 * are deliberately ignored: a holiday does not collide with a lesson.
 */
export function findTelegramConflicts(
  items: Array<{
    kind: string;
    id: string;
    title: string;
    starts_at: string;
    ends_at: string;
    all_day: boolean;
    hidden: boolean;
  }>,
  limit = 100
): TelegramConflict[] {
  const timed = items
    .filter((item) => !item.all_day && !item.hidden)
    .map((item) => ({
      item,
      start: new Date(item.starts_at).getTime(),
      end: new Date(item.ends_at).getTime(),
    }))
    .filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.end > entry.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const conflicts: TelegramConflict[] = [];
  for (let i = 0; i < timed.length && conflicts.length < limit; i += 1) {
    const first = timed[i];
    for (let j = i + 1; j < timed.length && conflicts.length < limit; j += 1) {
      const second = timed[j];
      if (second.start >= first.end) break;
      const overlapStart = Math.max(first.start, second.start);
      const overlapEnd = Math.min(first.end, second.end);
      if (overlapEnd <= overlapStart) continue;
      conflicts.push({
        first: { kind: first.item.kind, id: first.item.id, title: first.item.title },
        second: { kind: second.item.kind, id: second.item.id, title: second.item.title },
        starts_at: new Date(overlapStart).toISOString(),
        ends_at: new Date(overlapEnd).toISOString(),
        minutes: Math.round((overlapEnd - overlapStart) / 60_000),
      });
    }
  }
  return conflicts;
}

export function buildConflictSummary(
  db: Database.Database,
  userId: string,
  timeZone: string,
  start: DayParts,
  days: number,
  now = new Date()
): string {
  const from = dayDate(start, timeZone);
  const to = dayDate(addDays(start, days), timeZone);
  // Collisions are a property of the whole personal calendar, not of the
  // digest mode: a person on "groups" mode still needs to see that a lesson
  // clashes with their own dentist appointment.
  const items = visibleItems(db, userId, "personal", from, to);
  const conflicts = findTelegramConflicts(items, 30);
  const heading =
    days === 1
      ? `⚠️ Накладки: ${dayHeading(start, timeZone, now).toLowerCase()}`
      : `⚠️ Накладки: ${formatShortDayLabel(from, timeZone)} — ` +
        formatShortDayLabel(dayDate(addDays(start, days - 1), timeZone), timeZone);
  if (conflicts.length === 0) return `${heading}\n\n✅ Накладок нет.`;
  const lines: string[] = [heading, ""];
  for (const conflict of conflicts) {
    const startText = formatTime(conflict.starts_at, timeZone);
    const endText = formatTime(conflict.ends_at, timeZone);
    const date = days > 1 ? `${formatShortDayLabel(new Date(conflict.starts_at), timeZone)}, ` : "";
    lines.push(
      `• ${date}${startText}–${endText} · ${safeTitle(conflict.first.title)} ↔ ` +
        `${safeTitle(conflict.second.title)} · ${conflict.minutes} мин`
    );
  }
  return clipMessage(lines);
}

interface ClassroomInfoRow {
  id: string;
  name: string;
  description: string | null;
  is_closed: number;
  max_members: number;
  role: string;
  owner_name: string;
  member_count: number;
}

function listUserClassrooms(db: Database.Database, userId: string): ClassroomInfoRow[] {
  return db
    .prepare(
      `SELECT c.id, c.name, c.description, c.is_closed, c.max_members,
              CASE WHEN c.owner_id = m.user_id THEN 'owner' ELSE m.role END AS role,
              COALESCE(NULLIF(u.display_name, ''), u.username, 'неизвестно') AS owner_name,
              (SELECT COUNT(*) FROM members m2 WHERE m2.classroom_id = c.id) AS member_count
       FROM members m
       JOIN classrooms c ON c.id = m.classroom_id
       LEFT JOIN users u ON u.id = c.owner_id
       WHERE m.user_id = ?
       ORDER BY c.name COLLATE NOCASE ASC`
    )
    .all(userId) as ClassroomInfoRow[];
}

function roleLabel(role: string): string {
  if (role === "owner") return "владелец";
  if (role === "admin") return "администратор";
  return "участник";
}

function classroomLine(row: ClassroomInfoRow, todayCount: number): string {
  const suffix = todayCount > 0 ? ` · сегодня: ${todayCount}` : "";
  return `• ${safeTitle(row.name)} — ${roleLabel(row.role)} · ${row.member_count} уч.${suffix}`;
}

function classEvents(
  db: Database.Database,
  userId: string,
  classroomId: string,
  from: Date,
  to: Date
) {
  return listCalendarItems(db, userId, { from: from.toISOString(), to: to.toISOString() })
    .filter((item) => !item.hidden && item.kind === "class" && item.classroom_id === classroomId)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}

/** `/classes`: the caller's own groups only, without invite codes or rosters. */
export function buildClassesSummary(
  db: Database.Database,
  userId: string,
  timeZone: string,
  now = new Date()
): string {
  const rooms = listUserClassrooms(db, userId);
  if (rooms.length === 0) {
    return "👥 Вы пока не состоите ни в одном классе. Вступите по коду приглашения на сайте.";
  }
  const today = wallParts(now, timeZone);
  const from = dayDate(today, timeZone);
  const to = dayDate(addDays(today, 1), timeZone);
  const counts = new Map<string, number>();
  for (const item of listCalendarItems(db, userId, { from: from.toISOString(), to: to.toISOString() })) {
    if (item.hidden || item.kind !== "class" || !item.classroom_id) continue;
    counts.set(item.classroom_id, (counts.get(item.classroom_id) || 0) + 1);
  }
  const lines = [`👥 Ваши классы (${rooms.length})`, ""];
  for (const room of rooms.slice(0, 30)) {
    lines.push(classroomLine(room, counts.get(room.id) || 0));
  }
  if (rooms.length > 30) lines.push(`… и ещё ${rooms.length - 30}`);
  lines.push("", "Подробнее: /class название");
  return clipMessage(lines);
}

/**
 * `/class <name|id>`: details and the next seven days of the group's schedule.
 * Matching happens over the caller's memberships only, so it cannot be used to
 * probe groups the person does not belong to.
 */
export function buildClassSummary(
  db: Database.Database,
  userId: string,
  timeZone: string,
  query: string,
  now = new Date()
): string {
  const rooms = listUserClassrooms(db, userId);
  if (rooms.length === 0) {
    return "👥 Вы пока не состоите ни в одном классе. Вступите по коду приглашения на сайте.";
  }
  const needle = query.trim().toLocaleLowerCase("ru");
  if (!needle) return buildClassesSummary(db, userId, timeZone, now);

  let matches = rooms.filter((room) => room.id === query.trim());
  if (matches.length === 0) {
    matches = rooms.filter((room) => room.name.toLocaleLowerCase("ru") === needle);
  }
  if (matches.length === 0) {
    matches = rooms.filter((room) => room.name.toLocaleLowerCase("ru").includes(needle));
  }
  if (matches.length === 0) {
    return `Класс «${safeTitle(query)}» не найден. Список ваших классов: /classes`;
  }
  if (matches.length > 1) {
    const lines = [`Найдено несколько классов по «${safeTitle(query)}»:`, ""];
    for (const room of matches.slice(0, 10)) lines.push(`• ${safeTitle(room.name)}`);
    if (matches.length > 10) lines.push(`… и ещё ${matches.length - 10}`);
    lines.push("", "Уточните название: /class название");
    return clipMessage(lines);
  }

  const room = matches[0];
  const current = wallParts(now, timeZone);
  const from = dayDate(current, timeZone);
  const to = dayDate(addDays(current, 7), timeZone);
  const events = classEvents(db, userId, room.id, from, to);

  const lines = [`👥 ${safeTitle(room.name)}`, ""];
  lines.push(`Роль: ${roleLabel(room.role)} · участников: ${room.member_count}`);
  lines.push(`Владелец: ${safeTitle(room.owner_name)}`);
  if (Number(room.is_closed) === 1) lines.push("Группа закрыта для новых участников.");
  if (room.description && room.description.trim()) {
    const description = room.description.replace(/\s+/g, " ").trim();
    lines.push(`Описание: ${description.length > 300 ? `${description.slice(0, 297)}…` : description}`);
  }
  lines.push("", "Ближайшие 7 дней:");
  if (events.length === 0) {
    lines.push("• событий нет");
  } else {
    const todayKey = dateKey(current);
    let lastDay = "";
    for (const item of events.slice(0, 25)) {
      const itemDay = localDayKey(item.starts_at, timeZone);
      if (itemDay !== lastDay) {
        const label = itemDay === todayKey ? "Сегодня" : formatShortDayLabel(new Date(item.starts_at), timeZone);
        lines.push(`🗓 ${label}`);
        lastDay = itemDay;
      }
      lines.push(formatItemLine(item, timeZone, false));
    }
    if (events.length > 25) lines.push(`… и ещё ${events.length - 25}`);
  }
  return clipMessage(lines);
}

/** Tomorrow's scheduled digest (kept as the public scheduler entry point). */
export function buildDigest(
  db: Database.Database,
  userId: string,
  mode: SummaryMode,
  timeZone: string,
  now = new Date()
): string {
  const current = wallParts(now, timeZone);
  return buildDaySummary(db, userId, mode, timeZone, addDays(current, 1), now);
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
  "Я показываю расписание из вашего календаря.\n\n" +
  "/today — события на сегодня\n" +
  "/tomorrow — события на завтра\n" +
  "/day 2026-02-03 — события на конкретный день\n" +
  "/week — события на ближайшие 7 дней\n" +
  "/classes — ваши классы\n" +
  "/class 7А — информация о классе и его события\n" +
  "/conflicts — накладки в расписании на сегодня\n" +
  "/conflicts week — накладки на 7 дней\n" +
  "/stop — отключить уведомления\n\n" +
  "Настройки рассылки (режим и время) — в календаре на сайте.";

interface ParsedCommand {
  name: string;
  arg: string;
}

/** Telegram sends group commands as `/today@school_bot`; strip the suffix. */
function parseCommand(text: string): ParsedCommand {
  const parts = text.trim().split(/\s+/);
  const name = (parts.shift() || "").replace(/^\//, "").split("@")[0].toLowerCase();
  return { name, arg: parts.join(" ").trim() };
}

function dateFromArg(arg: string, timeZone: string, now: Date): DayParts | null {
  const value = arg.trim().toLocaleLowerCase("ru");
  const current = wallParts(now, timeZone);
  if (value === "сегодня" || value === "today") return current;
  if (value === "завтра" || value === "tomorrow") return addDays(current, 1);
  return parseTelegramDate(value, timeZone, now);
}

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
  const command = parseCommand(text);

  if (command.name === "start") {
    const code = command.arg.split(/\s+/)[0] || "";
    if (!code) {
      await reply(
        "Привет! Откройте календарь на сайте и нажмите «Подключить Telegram» — я запомню этот чат."
      );
      return;
    }
    const linked = linkTelegramChat(db, code, chat, message?.from?.username || message?.chat?.username || null, now);
    await reply(
      linked.ok
        ? "Готово. Расписание будет приходить сюда. Настроить время и режим можно на сайте.\n\n" +
            HELP_TEXT
        : linked.reason === "expired"
          ? "Код устарел. Получите новый в календаре на сайте."
          : "Код не найден. Получите новый в календаре на сайте."
    );
    return;
  }

  const link = db
    .prepare("SELECT * FROM telegram_links WHERE chat_id = ?")
    .get(chat) as TelegramLinkRow | undefined;

  if (command.name === "stop") {
    const removed = unlinkTelegramChat(db, chat);
    await reply(removed ? "Уведомления отключены." : "Этот чат ещё не подключён.");
    return;
  }

  if (!link) {
    if (command.name === "help" || command.name === "") {
      await reply(HELP_TEXT);
      return;
    }
    await reply("Этот чат не подключён. Получите ссылку в календаре на сайте.");
    return;
  }

  const timeZone = isValidTimeZone(link.timezone || "UTC") ? link.timezone || "UTC" : "UTC";
  const mode = summaryModeForLink(link);
  const current = wallParts(now, timeZone);

  switch (command.name) {
    case "today":
      await reply(buildDaySummary(db, link.user_id, mode, timeZone, current, now));
      return;
    case "tomorrow":
      await reply(
        buildDaySummary(db, link.user_id, mode, timeZone, addDays(current, 1), now)
      );
      return;
    case "day": {
      if (!command.arg) {
        await reply("Укажите день: /day 2026-02-03 или /day 03.02.2026");
        return;
      }
      const target = dateFromArg(command.arg, timeZone, now);
      if (!target) {
        await reply("Не понял дату. Пример: /day 2026-02-03 или /day 03.02.2026");
        return;
      }
      await reply(buildDaySummary(db, link.user_id, mode, timeZone, target, now));
      return;
    }
    case "week":
      await reply(buildWeekSummary(db, link.user_id, mode, timeZone, current, now));
      return;
    case "classes":
      await reply(buildClassesSummary(db, link.user_id, timeZone, now));
      return;
    case "class":
      await reply(buildClassSummary(db, link.user_id, timeZone, command.arg, now));
      return;
    case "conflicts": {
      const arg = command.arg.toLocaleLowerCase("ru");
      if (!arg) {
        await reply(buildConflictSummary(db, link.user_id, timeZone, current, 1, now));
        return;
      }
      if (arg === "week" || arg === "неделя") {
        await reply(buildConflictSummary(db, link.user_id, timeZone, current, 7, now));
        return;
      }
      const target = dateFromArg(command.arg, timeZone, now);
      if (!target) {
        await reply(
          "Не понял дату. Пример: /conflicts 2026-02-03, /conflicts week или /conflicts"
        );
        return;
      }
      await reply(buildConflictSummary(db, link.user_id, timeZone, target, 1, now));
      return;
    }
    case "help":
    default:
      await reply(HELP_TEXT);
  }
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
    // A corrupted `digest_time` must not turn into NaN, which would compare
    // false and deliver the digest just after midnight.
    const [hour, minute] = link.digest_time.split(":").map(Number);
    const dueMinutes =
      Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : 19 * 60;
    if (local.hour * 60 + local.minute < dueMinutes) continue;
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
