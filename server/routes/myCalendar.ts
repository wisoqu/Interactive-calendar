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
  CALENDAR_ITEM_TYPES,
  canUserTouchItem,
  forgetItemState,
  listCalendarItems,
  listCalendarSources,
  setItemState,
  syncCalendarSource,
  type CalendarItemType,
  type CalendarSourceRecord,
} from "../personalCalendar.ts";
import {
  expandIcsEvent,
  parseIcsCalendar,
  parseRRule,
  validateCalendarSourceUrl,
  type ParsedIcsEvent,
} from "../ics.ts";
import { expandRecurrence, parseRecurrence } from "../recurrence.ts";
import { normalizeEventTimezone } from "../events.ts";

interface MyCalendarRouterDeps {
  db: Database.Database;
  enableRateLimit: boolean;
  rateLimits: RateLimitConfig;
}

const COLORS = ["zinc", "blue", "emerald", "amber", "rose", "violet"] as const;
const COLOR_SET = new Set<string>(COLORS);
const MAX_TITLE = 150;
const MAX_DESCRIPTION = 4000;
const MAX_LOCATION = 300;
const MAX_NOTE = 2000;
const MAX_SOURCE_NAME = 100;
const MAX_SOURCES_PER_USER = 10;
const MAX_RANGE_DAYS = 400;
const DEFAULT_PAST_DAYS = 7;
const DEFAULT_FUTURE_DAYS = 45;

function normalizeColor(value: unknown, fallback = "zinc"): string | null {
  if (value === undefined || value === null || value === "") return fallback;
  return typeof value === "string" && COLOR_SET.has(value) ? value : null;
}

function parseIsoDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Resolves the requested window. A missing/garbage range falls back to a
 * sensible default instead of failing the first paint of the main screen, but
 * the span is capped so one request can never scan years of history.
 */
function resolveRange(
  rawFrom: unknown,
  rawTo: unknown
): { from: string; to: string } | { error: string } {
  let from: Date | null = null;
  let to: Date | null = null;
  if (rawFrom !== undefined && rawFrom !== "") {
    from = parseIsoDate(rawFrom);
    if (!from) return { error: "Некорректный формат параметра from." };
  }
  if (rawTo !== undefined && rawTo !== "") {
    to = parseIsoDate(rawTo);
    if (!to) return { error: "Некорректный формат параметра to." };
  }
  if (!from) from = new Date(Date.now() - DEFAULT_PAST_DAYS * 86_400_000);
  if (!to) to = new Date(Date.now() + DEFAULT_FUTURE_DAYS * 86_400_000);
  if (to.getTime() <= from.getTime()) {
    return { error: "Конец диапазона должен быть позже начала." };
  }
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
    return { error: `Диапазон не может превышать ${MAX_RANGE_DAYS} дней.` };
  }
  return { from: from.toISOString(), to: to.toISOString() };
}

function personalEventPayload(body: Record<string, unknown>, partial: boolean) {
  const result: {
    title?: string;
    description?: string | null;
    location?: string | null;
    starts_at?: string;
    ends_at?: string;
    all_day?: number;
    color?: string;
    timezone?: string | null;
    reminder_minutes?: number | null;
    error?: string;
  } = {};

  if (!partial || body.title !== undefined) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (title.length < 2 || title.length > MAX_TITLE) {
      return { error: `Название события — от 2 до ${MAX_TITLE} символов.` };
    }
    result.title = title;
  }

  if (!partial || body.description !== undefined) {
    const description =
      typeof body.description === "string" && body.description.trim()
        ? body.description.trim()
        : null;
    if (description && description.length > MAX_DESCRIPTION) {
      return { error: `Описание не может превышать ${MAX_DESCRIPTION} символов.` };
    }
    result.description = description;
  }

  if (!partial || body.location !== undefined) {
    const location =
      typeof body.location === "string" && body.location.trim() ? body.location.trim() : null;
    if (location && location.length > MAX_LOCATION) {
      return { error: `Место не может превышать ${MAX_LOCATION} символов.` };
    }
    result.location = location;
  }

  if (!partial || body.starts_at !== undefined) {
    const start = parseIsoDate(body.starts_at);
    if (!start) return { error: "Некорректное время начала события." };
    result.starts_at = start.toISOString();
  }
  if (!partial || body.ends_at !== undefined) {
    const end = parseIsoDate(body.ends_at);
    if (!end) return { error: "Некорректное время окончания события." };
    result.ends_at = end.toISOString();
  }

  if (!partial || body.all_day !== undefined) {
    result.all_day = body.all_day === true || body.all_day === 1 || body.all_day === "1" ? 1 : 0;
  }

  if (!partial || body.color !== undefined) {
    const color = normalizeColor(body.color, "zinc");
    if (!color) {
      return { error: `Недопустимый цвет. Допустимые значения: ${COLORS.join(", ")}.` };
    }
    result.color = color;
  }

  // A whole-day celebration belongs to a day in the owner's zone, so the push
  // can land at 09:00 there instead of midnight UTC.
  if (body.timezone !== undefined) {
    const timezone = normalizeEventTimezone(body.timezone);
    if (timezone === null) return { error: "Неизвестный часовой пояс события." };
    result.timezone = timezone ?? null;
  }

  if (body.reminder_minutes !== undefined) {
    if (body.reminder_minutes === null || body.reminder_minutes === "") {
      result.reminder_minutes = null;
    } else {
      const minutes = Number(body.reminder_minutes);
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) {
        return { error: "Напоминание задаётся от 1 до 10080 минут до начала." };
      }
      result.reminder_minutes = Math.floor(minutes);
    }
  }

  return { value: result };
}

/** How far an imported annual celebration is materialised, and how many rows. */
const MAX_IMPORT_YEARS = 10;
const MAX_IMPORT_OCCURRENCES = 12;

/**
 * A yearly event from another calendar becomes the same materialised series the
 * editor creates, so a birthday imported from Google shows up every year instead
 * of once. Weekly and daily imports keep their old behaviour: one explicit row,
 * because expanding a timetable into a decade of rows is not an import.
 */
function importOccurrences(event: ParsedIcsEvent): Array<{ start: Date; end: Date }> {
  const single = [{ start: event.start, end: event.end }];
  if (!event.rrule) return single;
  const rule = parseRRule(event.rrule);
  if (!rule || rule.freq !== "YEARLY") return single;
  const rangeEnd = event.start.getTime() + MAX_IMPORT_YEARS * 366 * 86_400_000;
  const occurrences = expandIcsEvent(
    event,
    event.start.getTime(),
    rangeEnd,
    MAX_IMPORT_OCCURRENCES
  );
  return occurrences.length > 0
    ? occurrences.map((occurrence) => ({ start: occurrence.start, end: occurrence.end }))
    : single;
}

export function createMyCalendarRouter({ db, enableRateLimit, rateLimits }: MyCalendarRouterDeps) {
  const router = express.Router();
  installRouteRateLimits(router, {
    enabled: enableRateLimit,
    read: rateLimits.apiRouteRead,
    write: rateLimits.apiRouteWrite,
  });
  const accountLimiter = createAccountRateLimiter(rateLimits.apiAccount, enableRateLimit);
  const authenticateUser = createAuthenticateUser(db, accountLimiter);
  // Subscriptions make the server dial an external host: keep manual refresh
  // strictly budgeted so the endpoint cannot be used as a request amplifier.
  const syncLimiter = createAccountRateLimiter({ windowMs: 60_000, max: 6 }, enableRateLimit);

  router.get("/events", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const range = resolveRange(req.query.from, req.query.to);
    if ("error" in range) {
      res.status(400).json({ code: "INVALID_DATE_RANGE", detail: range.error });
      return;
    }
    const items = listCalendarItems(db, req.user!.id, range);
    res.json({
      from: range.from,
      to: range.to,
      items,
      sources: listCalendarSources(db, req.user!.id),
    });
  });

  router.get("/items/:item_type/:item_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const itemType = req.params.item_type;
    if (!CALENDAR_ITEM_TYPES.includes(itemType as CalendarItemType)) {
      res.status(400).json({ code: "INVALID_ITEM_TYPE", detail: "Неизвестный тип записи." });
      return;
    }
    const type = itemType as CalendarItemType;
    if (!canUserTouchItem(db, req.user!.id, type, req.params.item_id)) {
      res.status(404).json({ code: "ITEM_NOT_FOUND", detail: "Запись не найдена." });
      return;
    }
    const now = Date.now();
    // The deep link comes from a push about a future event; a 60-day window on
    // both sides is enough to open it without scanning the whole calendar.
    const items = listCalendarItems(db, req.user!.id, {
      from: new Date(now - 60 * 86_400_000).toISOString(),
      to: new Date(now + 180 * 86_400_000).toISOString(),
    });
    const item = items.find((entry) => entry.kind === type && entry.id === req.params.item_id);
    if (!item) {
      res.status(404).json({ code: "ITEM_NOT_FOUND", detail: "Запись не найдена." });
      return;
    }
    res.json({ item });
  });

  router.post("/events", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    if (
      !rejectUnknownFields(req, res, [
        "title",
        "description",
        "location",
        "starts_at",
        "ends_at",
        "all_day",
        "color",
        "timezone",
        "reminder_minutes",
        "recurrence",
      ])
    ) {
      return;
    }
    const parsed = personalEventPayload(body, false);
    if ("error" in parsed) {
      res.status(400).json({ code: "INVALID_EVENT_INPUT", detail: parsed.error });
      return;
    }
    const value = parsed.value;
    if (new Date(value.ends_at!).getTime() <= new Date(value.starts_at!).getTime()) {
      res.status(400).json({
        code: "INVALID_EVENT_RANGE",
        detail: "Время окончания должно быть позже начала.",
      });
      return;
    }
    // A yearly celebration is materialised like a weekly class series: every
    // occurrence is an ordinary personal event with its own id, so it can be
    // edited, hidden, reminded and exported without a special read path.
    let occurrences: Array<{ starts_at: string; ends_at: string }> = [
      { starts_at: value.starts_at!, ends_at: value.ends_at! },
    ];
    if (body.recurrence !== undefined && body.recurrence !== null) {
      const rule = parseRecurrence(body.recurrence);
      if (!rule.ok) {
        res.status(400).json({ code: rule.code, detail: rule.detail });
        return;
      }
      if ((rule.recurrence.frequency ?? "weekly") !== "yearly") {
        res.status(400).json({
          code: "INVALID_RECURRENCE",
          detail: "Личное событие повторяется раз в год — или не повторяется вовсе.",
        });
        return;
      }
      const expanded = expandRecurrence(value.starts_at!, value.ends_at!, {
        ...rule.recurrence,
        frequency: "yearly",
        // A whole-day celebration is a date, not an instant in some zone.
        timezone: value.all_day ? "UTC" : rule.recurrence.timezone,
      });
      if (!expanded.ok) {
        res.status(400).json({ code: expanded.code, detail: expanded.detail });
        return;
      }
      occurrences = expanded.occurrences;
    }

    const now = new Date().toISOString();
    const ids: string[] = [];
    // A repeated celebration gets one shared id, so the owner can drop the whole
    // series later without hunting for every year by hand.
    const seriesId =
      occurrences.length > 1 ? `ps_${crypto.randomBytes(8).toString("hex")}` : null;
    const insert = db.prepare(
      `INSERT INTO personal_events
         (id, user_id, title, description, location, starts_at, ends_at, all_day, color,
          timezone, series_id, reminder_minutes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    db.transaction(() => {
      for (const occurrence of occurrences) {
        const id = `pe_${crypto.randomBytes(8).toString("hex")}`;
        ids.push(id);
        insert.run(
          id,
          req.user!.id,
          value.title!,
          value.description ?? null,
          value.location ?? null,
          occurrence.starts_at,
          occurrence.ends_at,
          value.all_day ?? 0,
          value.color ?? "zinc",
          value.timezone ?? null,
          seriesId,
          value.reminder_minutes ?? null,
          now,
          now
        );
      }
    })();

    const id = ids[0];
    const item = listCalendarItems(db, req.user!.id, {
      from: new Date(new Date(value.starts_at!).getTime() - 86_400_000).toISOString(),
      to: new Date(new Date(value.ends_at!).getTime() + 86_400_000).toISOString(),
    }).find((entry) => entry.kind === "personal" && entry.id === id);
    res.status(201).json({
      ...(item ?? { id }),
      series_id: seriesId,
      series_count: ids.length,
    });
  });

  /**
   * Imports an ICS file (for example one exported from Google Calendar). The
   * same event can be imported twice: a duplicate is matched by title and time
   * and skipped instead of doubling the day.
   */
  router.post("/import/ics", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["ics"])) return;
    const raw = req.body?.ics;
    if (typeof raw !== "string" || !raw.trim()) {
      res.status(400).json({ code: "ICS_EMPTY", detail: "Вставьте содержимое ICS или выберите файл." });
      return;
    }
    if (raw.length > 2_000_000) {
      res.status(400).json({ code: "ICS_TOO_LARGE", detail: "Файл ICS слишком большой." });
      return;
    }

    let parsed;
    try {
      parsed = parseIcsCalendar(raw);
    } catch {
      res.status(400).json({
        code: "ICS_INVALID",
        detail: "Не удалось прочитать файл. Убедитесь, что это календарь в формате ICS.",
      });
      return;
    }
    if (parsed.events.length === 0) {
      res.status(400).json({
        code: "ICS_NO_EVENTS",
        detail: "В этом календаре нет событий для импорта.",
      });
      return;
    }
    if (parsed.events.length > 1000) {
      res.status(400).json({
        code: "ICS_TOO_MANY_EVENTS",
        detail: "За один раз можно импортировать не больше 1000 событий.",
      });
      return;
    }

    const existing = db
      .prepare(
        "SELECT title, starts_at, ends_at FROM personal_events WHERE user_id = ?"
      )
      .all(req.user!.id) as Array<{ title: string; starts_at: string; ends_at: string }>;
    const seen = new Set(existing.map((row) => `${row.title}|${row.starts_at}|${row.ends_at}`));
    const insert = db.prepare(
      `INSERT INTO personal_events
         (id, user_id, title, description, location, starts_at, ends_at, all_day, color,
          reminder_minutes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'blue', NULL, ?, ?)`
    );
    let imported = 0;
    let skipped = 0;
    const now = new Date().toISOString();
    db.transaction(() => {
      for (const event of parsed.events) {
        const title = (event.summary || "Событие").trim().slice(0, MAX_TITLE) || "Событие";
        const occurrences = importOccurrences(event);
        for (const occurrence of occurrences) {
          const startsAt = occurrence.start.toISOString();
          const endsAt = occurrence.end.toISOString();
          const key = `${title}|${startsAt}|${endsAt}`;
          if (seen.has(key) || new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
            skipped += 1;
            continue;
          }
          seen.add(key);
          insert.run(
            `pe_${crypto.randomBytes(8).toString("hex")}`,
            req.user!.id,
            title,
            event.description ? event.description.slice(0, MAX_DESCRIPTION) : null,
            event.location ? event.location.slice(0, MAX_LOCATION) : null,
            startsAt,
            endsAt,
            event.allDay ? 1 : 0,
            now,
            now
          );
          imported += 1;
        }
      }
    })();
    res.status(201).json({ imported, skipped, total: parsed.events.length });
  });

  router.patch("/events/:event_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    if (
      !rejectUnknownFields(req, res, [
        "title",
        "description",
        "location",
        "starts_at",
        "ends_at",
        "all_day",
        "color",
        "timezone",
        "reminder_minutes",
      ])
    ) {
      return;
    }
    const existing = db
      .prepare("SELECT * FROM personal_events WHERE id = ? AND user_id = ?")
      .get(req.params.event_id, req.user!.id) as
      | {
          id: string;
          title: string;
          description: string | null;
          location: string | null;
          starts_at: string;
          ends_at: string;
          all_day: number;
          color: string;
          timezone: string | null;
          reminder_minutes: number | null;
        }
      | undefined;
    if (!existing) {
      res.status(404).json({ code: "EVENT_NOT_FOUND", detail: "Событие не найдено." });
      return;
    }
    const parsed = personalEventPayload(body, true);
    if ("error" in parsed) {
      res.status(400).json({ code: "INVALID_EVENT_INPUT", detail: parsed.error });
      return;
    }
    const value = parsed.value;
    const startsAt = value.starts_at ?? existing.starts_at;
    const endsAt = value.ends_at ?? existing.ends_at;
    if (new Date(endsAt).getTime() <= new Date(startsAt).getTime()) {
      res.status(400).json({
        code: "INVALID_EVENT_RANGE",
        detail: "Время окончания должно быть позже начала.",
      });
      return;
    }
    db.prepare(
      `UPDATE personal_events SET
         title = ?, description = ?, location = ?, starts_at = ?, ends_at = ?,
         all_day = ?, color = ?, timezone = ?, reminder_minutes = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      value.title ?? existing.title,
      value.description !== undefined ? value.description : existing.description,
      value.location !== undefined ? value.location : existing.location,
      startsAt,
      endsAt,
      value.all_day ?? existing.all_day,
      value.color ?? existing.color,
      value.timezone === undefined ? existing.timezone : value.timezone,
      value.reminder_minutes !== undefined ? value.reminder_minutes : existing.reminder_minutes,
      new Date().toISOString(),
      existing.id,
      req.user!.id
    );
    const item = listCalendarItems(db, req.user!.id, {
      from: new Date(new Date(startsAt).getTime() - 86_400_000).toISOString(),
      to: new Date(new Date(endsAt).getTime() + 86_400_000).toISOString(),
    }).find((entry) => entry.kind === "personal" && entry.id === existing.id);
    res.json(item ?? { id: existing.id });
  });

  router.delete("/events/:event_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const scope = req.query.scope;
    if (scope !== undefined && scope !== "" && scope !== "series") {
      res.status(400).json({
        code: "INVALID_DELETE_SCOPE",
        detail: "Удалить можно одно событие или всю серию.",
      });
      return;
    }
    const wholeSeries = scope === "series";
    const outcome = db.transaction((): { deleted: number; ids: string[] } => {
      const row = db
        .prepare("SELECT id, series_id FROM personal_events WHERE id = ? AND user_id = ?")
        .get(req.params.event_id, req.user!.id) as
        | { id: string; series_id: string | null }
        | undefined;
      if (!row) return { deleted: 0, ids: [] };
      // An event that was never repeated is its own series: asking for the
      // series still removes exactly the one row the person sees.
      const targetSeries = wholeSeries ? row.series_id : null;
      const rows = (
        targetSeries
          ? db
              .prepare("SELECT id FROM personal_events WHERE user_id = ? AND series_id = ?")
              .all(req.user!.id, targetSeries)
          : [{ id: row.id }]
      ) as Array<{ id: string }>;
      const ids = rows.map((entry) => entry.id);
      const remove = db.prepare("DELETE FROM personal_events WHERE id = ? AND user_id = ?");
      for (const id of ids) remove.run(id, req.user!.id);
      // The overlay rows have no foreign key, so they are removed in the same
      // transaction as the events they point at.
      forgetItemState(db, "personal", ids);
      return { deleted: ids.length, ids };
    })();
    if (outcome.deleted === 0) {
      res.status(404).json({ code: "EVENT_NOT_FOUND", detail: "Событие не найдено." });
      return;
    }
    if (wholeSeries) {
      res.json({
        success: true,
        deleted: outcome.deleted,
        message: `Удалена серия: ${outcome.deleted} событий.`,
      });
      return;
    }
    res.json({ success: true, deleted: outcome.deleted, message: "Событие удалено." });
  });

  router.patch("/state/:item_type/:item_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const itemType = req.params.item_type;
    if (!CALENDAR_ITEM_TYPES.includes(itemType as CalendarItemType)) {
      res.status(400).json({ code: "INVALID_ITEM_TYPE", detail: "Неизвестный тип записи." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    if (!rejectUnknownFields(req, res, ["hidden", "pinned", "note"])) return;
    if (body.hidden === undefined && body.pinned === undefined && body.note === undefined) {
      res.status(400).json({ code: "EMPTY_PATCH", detail: "Нет изменений." });
      return;
    }
    if (body.hidden !== undefined && typeof body.hidden !== "boolean") {
      res.status(400).json({ code: "INVALID_FLAG", detail: "hidden должен быть true/false." });
      return;
    }
    if (body.pinned !== undefined && typeof body.pinned !== "boolean") {
      res.status(400).json({ code: "INVALID_FLAG", detail: "pinned должен быть true/false." });
      return;
    }
    let note: string | null | undefined;
    if (body.note !== undefined) {
      if (body.note !== null && typeof body.note !== "string") {
        res.status(400).json({ code: "INVALID_NOTE", detail: "Заметка должна быть текстом." });
        return;
      }
      const trimmed = typeof body.note === "string" ? body.note.trim() : "";
      if (trimmed.length > MAX_NOTE) {
        res.status(400).json({
          code: "NOTE_TOO_LONG",
          detail: `Заметка не может превышать ${MAX_NOTE} символов.`,
        });
        return;
      }
      note = trimmed || null;
    }
    const type = itemType as CalendarItemType;
    if (!canUserTouchItem(db, req.user!.id, type, req.params.item_id)) {
      res.status(404).json({ code: "ITEM_NOT_FOUND", detail: "Запись не найдена." });
      return;
    }
    const state = setItemState(db, req.user!.id, type, req.params.item_id, {
      hidden: body.hidden as boolean | undefined,
      pinned: body.pinned as boolean | undefined,
      note,
    });
    res.json({ item_type: type, item_id: req.params.item_id, ...state });
  });

  router.get("/sources", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    res.json({ sources: listCalendarSources(db, req.user!.id) });
  });

  // Express 4 does not await async handlers, so a rejection that escapes here
  // would become an unhandled rejection and terminate the process. Both
  // network-facing subscription routes therefore forward errors to the JSON
  // error handler.
  router.post("/sources", authenticateUser, syncLimiter, async (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      if (!rejectUnknownFields(req, res, ["url", "name", "color"])) return;
      const validation = validateCalendarSourceUrl((req.body as { url?: unknown })?.url);
      if (!validation.ok || !validation.url) {
        res.status(400).json({ code: validation.code || "INVALID_URL", detail: validation.detail });
        return;
      }
      const count = db
        .prepare("SELECT COUNT(*) AS count FROM calendar_sources WHERE user_id = ?")
        .get(req.user!.id) as { count: number };
      if (Number(count.count) >= MAX_SOURCES_PER_USER) {
        res.status(400).json({
          code: "TOO_MANY_SOURCES",
          detail: `Можно подключить не больше ${MAX_SOURCES_PER_USER} календарей.`,
        });
        return;
      }
      const color = normalizeColor((req.body as { color?: unknown })?.color, "violet");
      if (!color) {
        res.status(400).json({
          code: "INVALID_EVENT_COLOR",
          detail: `Недопустимый цвет. Допустимые значения: ${COLORS.join(", ")}.`,
        });
        return;
      }
      const rawName = (req.body as { name?: unknown })?.name;
      const providedName =
        typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, MAX_SOURCE_NAME) : null;
      if (rawName !== undefined && typeof rawName !== "string") {
        res.status(400).json({ code: "INVALID_NAME", detail: "Название должно быть текстом." });
        return;
      }
      const id = `src_${crypto.randomBytes(8).toString("hex")}`;
      const now = new Date().toISOString();
      const fallbackName = providedName || new URL(validation.url).hostname;
      db.prepare(
        `INSERT INTO calendar_sources
           (id, user_id, name, url, color, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      ).run(id, req.user!.id, fallbackName, validation.url, color, now, now);

      const sync = await syncCalendarSource(db, req.user!.id, id);
      if (!providedName && sync.calendarName) {
        // Keep the feed's own name when the person did not type one.
        db.prepare("UPDATE calendar_sources SET name = ? WHERE id = ?").run(
          sync.calendarName.slice(0, MAX_SOURCE_NAME),
          id
        );
      }
      const source = listCalendarSources(db, req.user!.id).find((row) => row.id === id);
      res.status(201).json({ source, sync: { ok: sync.ok, events: sync.events, error: sync.error } });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/sources/:source_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    if (!rejectUnknownFields(req, res, ["name", "color", "enabled"])) return;
    const source = db
      .prepare("SELECT * FROM calendar_sources WHERE id = ? AND user_id = ?")
      .get(req.params.source_id, req.user!.id) as CalendarSourceRecord | undefined;
    if (!source) {
      res.status(404).json({ code: "SOURCE_NOT_FOUND", detail: "Подписка не найдена." });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    let name = source.name;
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.trim().length === 0) {
        res.status(400).json({ code: "INVALID_NAME", detail: "Название не может быть пустым." });
        return;
      }
      name = body.name.trim().slice(0, MAX_SOURCE_NAME);
    }
    let color = source.color;
    if (body.color !== undefined) {
      const parsed = normalizeColor(body.color, source.color);
      if (!parsed) {
        res.status(400).json({ code: "INVALID_EVENT_COLOR", detail: "Недопустимый цвет." });
        return;
      }
      color = parsed;
    }
    let enabled = Number(source.enabled);
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        res.status(400).json({ code: "INVALID_FLAG", detail: "enabled должен быть true/false." });
        return;
      }
      enabled = body.enabled ? 1 : 0;
    }
    db.prepare(
      `UPDATE calendar_sources SET name = ?, color = ?, enabled = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(name, color, enabled, new Date().toISOString(), source.id, req.user!.id);
    const updated = listCalendarSources(db, req.user!.id).find((row) => row.id === source.id);
    res.json({ source: updated });
  });

  router.delete("/sources/:source_id", authenticateUser, (rawReq, res) => {
    const req = rawReq as AppRequest;
    const source = db
      .prepare("SELECT id FROM calendar_sources WHERE id = ? AND user_id = ?")
      .get(req.params.source_id, req.user!.id) as { id: string } | undefined;
    if (!source) {
      res.status(404).json({ code: "SOURCE_NOT_FOUND", detail: "Подписка не найдена." });
      return;
    }
    const ids = (
      db.prepare("SELECT id FROM external_events WHERE source_id = ?").all(source.id) as Array<{
        id: string;
      }>
    ).map((row) => row.id);
    db.transaction(() => {
      db.prepare("DELETE FROM calendar_sources WHERE id = ? AND user_id = ?").run(
        source.id,
        req.user!.id
      );
      forgetItemState(db, "external", ids);
    })();
    res.json({ success: true, message: "Подписка удалена." });
  });

  router.post("/sources/:source_id/sync", authenticateUser, syncLimiter, async (rawReq, res, next) => {
    try {
      const req = rawReq as AppRequest;
      const source = db
        .prepare("SELECT id FROM calendar_sources WHERE id = ? AND user_id = ?")
        .get(req.params.source_id, req.user!.id) as { id: string } | undefined;
      if (!source) {
        res.status(404).json({ code: "SOURCE_NOT_FOUND", detail: "Подписка не найдена." });
        return;
      }
      const sync = await syncCalendarSource(db, req.user!.id, source.id);
      const updated = listCalendarSources(db, req.user!.id).find((row) => row.id === source.id);
      res.status(sync.ok ? 200 : 502).json({
        sync: { ok: sync.ok, events: sync.events, error: sync.error },
        source: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
