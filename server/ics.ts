import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import type { IncomingMessage } from "node:http";

/**
 * Minimal, dependency-free iCalendar (RFC 5545) reader.
 *
 * The project deliberately does not import a calendar library: the server runs
 * on a 512 MB VPS, and a full RFC implementation also pulls in a timezone
 * database. This module covers what a school calendar actually publishes:
 * VEVENTs with DATE / DATE-TIME / TZID / UTC / floating times, DURATION,
 * RRULE (DAILY / WEEKLY / MONTHLY / YEARLY with INTERVAL, COUNT, UNTIL, BYDAY,
 * BYMONTHDAY, BYMONTH) and EXDATE. Recurrences are expanded into concrete
 * occurrences at sync time, so rendering a day never runs a recurrence engine.
 *
 * Anything outside that subset is ignored instead of failing the whole feed: a
 * partially readable calendar is still more useful than an error message.
 */

export interface WallTime {
  year: number;
  month: number; // 1..12
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export interface ParsedIcsEvent {
  uid: string;
  summary: string;
  description: string | null;
  location: string | null;
  start: Date;
  end: Date;
  allDay: boolean;
  tzid: string | null;
  rrule: string | null;
  exdates: number[];
}

export interface ParsedIcs {
  calendarName: string | null;
  events: ParsedIcsEvent[];
}

export interface ExpandedOccurrence {
  start: Date;
  end: Date;
  recurrenceId: string;
}

export interface IcsUrlValidation {
  ok: boolean;
  url?: string;
  code?: string;
  detail?: string;
}

const MAX_URL_LENGTH = 2048;
const MAX_OCCURRENCES_PER_EVENT = 500;
const MAX_ITERATIONS = 20000;

/* -------------------------------------------------------------------------- */
/* Text unfolding and property parsing                                        */
/* -------------------------------------------------------------------------- */

/** RFC 5545 folding: a CRLF followed by one space/tab continues the line. */
export function unfoldIcs(raw: string): string[] {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");
}

interface ContentLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseContentLine(line: string): ContentLine | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments = head.split(";");
  const name = segments[0].trim().toUpperCase();
  if (!name) return null;
  const params: Record<string, string> = {};
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf("=");
    if (eq <= 0) continue;
    const key = segment.slice(0, eq).trim().toUpperCase();
    let raw = segment.slice(eq + 1).trim();
    if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
      raw = raw.slice(1, -1);
    }
    params[key] = raw;
  }
  return { name, params, value };
}

/** Unescapes TEXT values: `\\n`, `\\,`, `\\;`, `\\\\`. */
export function unescapeIcsText(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = value[i + 1];
    if (next === undefined) break;
    if (next === "n" || next === "N") result += "\n";
    else if (next === "," || next === ";" || next === "\\") result += next;
    else result += next;
    i += 1;
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* Time zone helpers                                                          */
/* -------------------------------------------------------------------------- */

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(tzid: string): Intl.DateTimeFormat | null {
  const cached = formatterCache.get(tzid);
  if (cached) return cached;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tzid,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(tzid, formatter);
    return formatter;
  } catch {
    // Unknown TZID: callers fall back to UTC instead of rejecting the feed.
    return null;
  }
}

/** Wall-clock parts of an instant in a specific IANA zone (or UTC). */
export function wallParts(date: Date, tzid?: string | null): WallTime {
  if (!tzid) {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hours: date.getUTCHours(),
      minutes: date.getUTCMinutes(),
      seconds: date.getUTCSeconds(),
    };
  }
  const formatter = zoneFormatter(tzid);
  if (!formatter) return wallParts(date, null);
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    // `24` appears for midnight in some ICU versions with hour12: false.
    hours: parts.hour === 24 ? 0 : parts.hour,
    minutes: parts.minute,
    seconds: parts.second,
  };
}

function zoneOffsetMs(date: Date, tzid: string): number {
  const wall = wallParts(date, tzid);
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hours,
    wall.minutes,
    wall.seconds
  );
  return asUtc - date.getTime();
}

/** Converts wall-clock time in a zone to a UTC instant, handling DST edges. */
export function wallTimeToUtc(wall: WallTime, tzid?: string | null): Date {
  const naive = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hours,
    wall.minutes,
    wall.seconds
  );
  if (!tzid || !zoneFormatter(tzid)) return new Date(naive);
  const firstOffset = zoneOffsetMs(new Date(naive), tzid);
  let timestamp = naive - firstOffset;
  const secondOffset = zoneOffsetMs(new Date(timestamp), tzid);
  if (secondOffset !== firstOffset) timestamp = naive - secondOffset;
  return new Date(timestamp);
}

export function addWallDays(wall: WallTime, days: number): WallTime {
  const base = new Date(
    Date.UTC(wall.year, wall.month - 1, wall.day + days, wall.hours, wall.minutes, wall.seconds)
  );
  return {
    year: base.getUTCFullYear(),
    month: base.getUTCMonth() + 1,
    day: base.getUTCDate(),
    hours: wall.hours,
    minutes: wall.minutes,
    seconds: wall.seconds,
  };
}

export function addWallMonths(wall: WallTime, months: number): WallTime {
  const total = wall.year * 12 + (wall.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    year,
    month,
    day: Math.min(wall.day, lastDay),
    hours: wall.hours,
    minutes: wall.minutes,
    seconds: wall.seconds,
  };
}

function wallWeekday(wall: WallTime): number {
  return new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/* -------------------------------------------------------------------------- */
/* Value parsing                                                              */
/* -------------------------------------------------------------------------- */

/** Parses `YYYYMMDD` or `YYYYMMDDTHHMMSS[Z]`. Returns null for garbage. */
export function parseIcsDateTime(
  value: string,
  tzid?: string | null
): { date: Date; allDay: boolean } | null {
  const trimmed = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const wall: WallTime = {
      year: Number(dateOnly[1]),
      month: Number(dateOnly[2]),
      day: Number(dateOnly[3]),
      hours: 0,
      minutes: 0,
      seconds: 0,
    };
    return { date: wallTimeToUtc(wall, tzid), allDay: true };
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/.exec(trimmed);
  if (!dateTime) return null;
  const wall: WallTime = {
    year: Number(dateTime[1]),
    month: Number(dateTime[2]),
    day: Number(dateTime[3]),
    hours: Number(dateTime[4]),
    minutes: Number(dateTime[5]),
    seconds: Number(dateTime[6]),
  };
  const isUtc = Boolean(dateTime[7]);
  return { date: wallTimeToUtc(wall, isUtc ? null : tzid), allDay: false };
}

/** Parses an iCalendar DURATION (`P1DT2H30M`). Returns milliseconds. */
export function parseIcsDuration(value: string): number | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim().toUpperCase()
  );
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const weeks = Number(match[2] || 0);
  const days = Number(match[3] || 0);
  const hours = Number(match[4] || 0);
  const minutes = Number(match[5] || 0);
  const seconds = Number(match[6] || 0);
  const ms =
    ((weeks * 7 + days) * 24 * 60 * 60 + hours * 60 * 60 + minutes * 60 + seconds) * 1000;
  return sign * ms;
}

const WEEKDAY_INDEX: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

interface ParsedRRule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  until: number | null;
  byDay: Array<{ ordinal: number | null; weekday: number }>;
  byMonthDay: number[];
  byMonth: number[];
}

export function parseRRule(raw: string): ParsedRRule | null {
  const parts = raw.split(";");
  const map = new Map<string, string>();
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    map.set(part.slice(0, eq).trim().toUpperCase(), part.slice(eq + 1).trim());
  }
  const freqRaw = (map.get("FREQ") || "").toUpperCase();
  if (!["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freqRaw)) return null;
  const interval = Math.max(1, Math.min(100, Number(map.get("INTERVAL") || 1) || 1));
  const countRaw = map.get("COUNT");
  const count = countRaw ? Math.max(0, Number(countRaw) || 0) : null;
  const untilRaw = map.get("UNTIL");
  const until = untilRaw ? parseIcsDateTime(untilRaw, null)?.date.getTime() ?? null : null;

  const byDay: Array<{ ordinal: number | null; weekday: number }> = [];
  const byDayRaw = map.get("BYDAY");
  if (byDayRaw) {
    for (const token of byDayRaw.split(",")) {
      const match = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(token.trim().toUpperCase());
      if (!match) continue;
      const weekday = WEEKDAY_INDEX[match[2]];
      if (weekday === undefined) continue;
      const ordinal = match[1] ? Number(match[1]) : null;
      byDay.push({ ordinal: Number.isFinite(ordinal as number) ? ordinal : null, weekday });
    }
  }

  const byMonthDay = (map.get("BYMONTHDAY") || "")
    .split(",")
    .map((token) => Number(token.trim()))
    .filter((day) => Number.isInteger(day) && day !== 0 && Math.abs(day) <= 31);
  const byMonth = (map.get("BYMONTH") || "")
    .split(",")
    .map((token) => Number(token.trim()))
    .filter((month) => Number.isInteger(month) && month >= 1 && month <= 12);

  return {
    freq: freqRaw as ParsedRRule["freq"],
    interval,
    count,
    until,
    byDay,
    byMonthDay,
    byMonth,
  };
}

/* -------------------------------------------------------------------------- */
/* Calendar parsing                                                           */
/* -------------------------------------------------------------------------- */

function parseEventBlock(lines: ContentLine[]): ParsedIcsEvent | null {
  let uid: string | null = null;
  let summary = "";
  let description: string | null = null;
  let location: string | null = null;
  let start: { date: Date; allDay: boolean } | null = null;
  let end: { date: Date; allDay: boolean } | null = null;
  let durationMs: number | null = null;
  let tzid: string | null = null;
  let rrule: string | null = null;
  let status: string | null = null;
  let recurrenceId: string | null = null;
  const exdates: number[] = [];

  for (const line of lines) {
    switch (line.name) {
      case "UID":
        uid = line.value.trim();
        break;
      case "SUMMARY":
        summary = unescapeIcsText(line.value).trim();
        break;
      case "DESCRIPTION":
        description = unescapeIcsText(line.value).trim() || null;
        break;
      case "LOCATION":
        location = unescapeIcsText(line.value).trim() || null;
        break;
      case "STATUS":
        status = line.value.trim().toUpperCase();
        break;
      case "DTSTART": {
        const zone = line.params.TZID || null;
        const parsed = parseIcsDateTime(line.value, zone);
        if (parsed) {
          start = parsed;
          if (zone) tzid = zone;
        }
        break;
      }
      case "DTEND": {
        const zone = line.params.TZID || null;
        const parsed = parseIcsDateTime(line.value, zone);
        if (parsed) end = parsed;
        break;
      }
      case "DURATION":
        durationMs = parseIcsDuration(line.value);
        break;
      case "RRULE":
        rrule = line.value.trim() || null;
        break;
      case "RECURRENCE-ID":
        recurrenceId = line.value.trim();
        break;
      case "EXDATE": {
        const zone = line.params.TZID || null;
        for (const token of line.value.split(",")) {
          const parsed = parseIcsDateTime(token, zone);
          if (parsed) exdates.push(parsed.date.getTime());
        }
        break;
      }
      default:
        break;
    }
  }

  if (!start) return null;
  if (status === "CANCELLED" && !recurrenceId) return null;
  if (!uid) {
    // Some feeds omit UID. A deterministic fallback keeps re-syncs idempotent.
    uid = `no-uid-${start.date.toISOString()}-${summary.slice(0, 40)}`;
  }
  let endDate = end?.date ?? null;
  if (!endDate && durationMs !== null) endDate = new Date(start.date.getTime() + durationMs);
  if (!endDate) endDate = new Date(start.date.getTime() + (start.allDay ? 86_400_000 : 3_600_000));
  if (endDate.getTime() <= start.date.getTime()) {
    endDate = new Date(start.date.getTime() + (start.allDay ? 86_400_000 : 3_600_000));
  }

  return {
    uid: recurrenceId ? `${uid}#${recurrenceId}` : uid,
    summary: summary || "(без названия)",
    description,
    location,
    start: start.date,
    end: endDate,
    allDay: start.allDay,
    tzid,
    rrule: recurrenceId ? null : rrule,
    exdates,
  };
}

export function parseIcsCalendar(raw: string): ParsedIcs {
  const lines = unfoldIcs(raw);
  let calendarName: string | null = null;
  const events: ParsedIcsEvent[] = [];
  let current: ContentLine[] | null = null;
  let depth = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parsed = parseContentLine(trimmed);
    if (!parsed) continue;
    if (parsed.name === "BEGIN") {
      const component = parsed.value.trim().toUpperCase();
      if (component === "VEVENT" && depth === 0) {
        current = [];
        depth = 1;
        continue;
      }
      if (component === "VALARM" && current) depth += 1;
      continue;
    }
    if (parsed.name === "END") {
      const component = parsed.value.trim().toUpperCase();
      if (component === "VEVENT" && current && depth <= 1) {
        const event = parseEventBlock(current);
        if (event) events.push(event);
        current = null;
        depth = 0;
        continue;
      }
      if (component === "VALARM" && current) depth = Math.max(1, depth - 1);
      continue;
    }
    if (current) {
      current.push(parsed);
      continue;
    }
    if (parsed.name === "X-WR-CALNAME") {
      calendarName = unescapeIcsText(parsed.value).trim() || null;
    }
  }

  return { calendarName, events };
}

/* -------------------------------------------------------------------------- */
/* Recurrence expansion                                                       */
/* -------------------------------------------------------------------------- */

function monthCandidates(rrule: ParsedRRule, wall: WallTime, clamp = false): number[] {
  const lastDay = daysInMonth(wall.year, wall.month);
  if (rrule.byMonthDay.length > 0) {
    const days = rrule.byMonthDay
      .map((day) => (day < 0 ? lastDay + day + 1 : day))
      .filter((day) => day >= 1 && day <= lastDay);
    return Array.from(new Set(days)).sort((a, b) => a - b);
  }
  if (rrule.byDay.length > 0) {
    const days: number[] = [];
    for (const rule of rrule.byDay) {
      const matching: number[] = [];
      for (let day = 1; day <= lastDay; day += 1) {
        if (new Date(Date.UTC(wall.year, wall.month - 1, day)).getUTCDay() === rule.weekday) {
          matching.push(day);
        }
      }
      if (matching.length === 0) continue;
      if (rule.ordinal === null) {
        days.push(...matching);
      } else if (rule.ordinal > 0) {
        const picked = matching[rule.ordinal - 1];
        if (picked !== undefined) days.push(picked);
      } else {
        const picked = matching[matching.length + rule.ordinal];
        if (picked !== undefined) days.push(picked);
      }
    }
    return Array.from(new Set(days)).sort((a, b) => a - b);
  }
  if (wall.day <= lastDay) return [wall.day];
  return clamp ? [lastDay] : [];
}

/**
 * Expands a single VEVENT into occurrences inside `[rangeStart, rangeEnd]`.
 * The window bounds the work: a 2014 daily event is not materialised into
 * 4000 rows, only into the occurrences that overlap the visible horizon.
 */
export function expandIcsEvent(
  event: ParsedIcsEvent,
  rangeStart: number,
  rangeEnd: number,
  limit = MAX_OCCURRENCES_PER_EVENT
): ExpandedOccurrence[] {
  const durationMs = Math.max(0, event.end.getTime() - event.start.getTime());
  const single = (): ExpandedOccurrence[] => {
    if (event.end.getTime() < rangeStart || event.start.getTime() > rangeEnd) return [];
    return [{ start: event.start, end: event.end, recurrenceId: "" }];
  };
  if (!event.rrule) return single();
  const rrule = parseRRule(event.rrule);
  if (!rrule) return single();

  const excluded = new Set(event.exdates);
  const baseWall = wallParts(event.start, event.tzid);
  const occurrences: ExpandedOccurrence[] = [];
  const seen = new Set<number>();
  let generated = 0;
  let iterations = 0;

  const push = (wall: WallTime, recurrenceKey: string) => {
    const start = wallTimeToUtc(wall, event.tzid);
    const startMs = start.getTime();
    if (seen.has(startMs)) return;
    seen.add(startMs);
    if (rrule.until !== null && startMs > rrule.until) return;
    // COUNT is part of RRULE generation: an EXDATE removes one instance from
    // the generated set, it does not extend the series by one extra date.
    generated += 1;
    if (rrule.count !== null && generated > rrule.count) return;
    if (excluded.has(startMs)) return;
    const end = new Date(startMs + durationMs);
    if (end.getTime() < rangeStart || startMs > rangeEnd) return;
    occurrences.push({ start, end, recurrenceId: recurrenceKey });
  };

  for (let step = 0; step < MAX_ITERATIONS; step += 1) {
    iterations += 1;
    if (iterations > MAX_ITERATIONS) break;
    if (rrule.count !== null && generated >= rrule.count) break;

    if (rrule.freq === "DAILY") {
      const wall = addWallDays(baseWall, step * rrule.interval);
      if (rrule.until !== null && wallTimeToUtc(wall, event.tzid).getTime() > rrule.until) break;
      push(wall, wallToKey(wall));
      if (wallTimeToUtc(wall, event.tzid).getTime() > rangeEnd) break;
    } else if (rrule.freq === "WEEKLY") {
      const weekdays =
        rrule.byDay.length > 0 ? rrule.byDay.map((item) => item.weekday) : [wallWeekday(baseWall)];
      const mondayOffset = (wallWeekday(baseWall) + 6) % 7;
      const weekStart = addWallDays(baseWall, -mondayOffset + step * rrule.interval * 7);
      let anyFuture = false;
      for (const weekday of Array.from(new Set(weekdays)).sort((a, b) => a - b)) {
        const offset = (weekday + 6) % 7;
        const wall = addWallDays(weekStart, offset);
        const instant = wallTimeToUtc(wall, event.tzid).getTime();
        if (rrule.until !== null && instant > rrule.until) continue;
        if (instant >= event.start.getTime()) push(wall, wallToKey(wall));
        if (instant <= rangeEnd) anyFuture = true;
      }
      if (!anyFuture && step > 0) break;
    } else if (rrule.freq === "MONTHLY") {
      // Month arithmetic runs from the 1st so that a 31st never sticks to the
      // 28th of February, but the anchor day comes back before the candidates
      // are computed: otherwise every occurrence would land on the 1st.
      const monthWall = {
        ...addWallMonths({ ...baseWall, day: 1 }, step * rrule.interval),
        day: baseWall.day,
      };
      const days = monthCandidates(rrule, monthWall, false);
      let anyFuture = false;
      for (const day of days) {
        const wall = { ...monthWall, day };
        const instant = wallTimeToUtc(wall, event.tzid).getTime();
        if (rrule.until !== null && instant > rrule.until) continue;
        if (instant >= event.start.getTime()) push(wall, wallToKey(wall));
        if (instant <= rangeEnd) anyFuture = true;
      }
      const monthStart = Date.UTC(monthWall.year, monthWall.month - 1, 1);
      if (!anyFuture && monthStart > rangeEnd) break;
    } else {
      const year = baseWall.year + step * rrule.interval;
      const months = rrule.byMonth.length > 0 ? rrule.byMonth : [baseWall.month];
      let anyFuture = false;
      for (const month of months) {
        const monthWall: WallTime = { ...baseWall, year, month, day: baseWall.day };
        // An annual celebration on 29 February has no date in three years out
        // of four; it moves to the last day of February instead of vanishing.
        const days = monthCandidates(rrule, monthWall, true);
        for (const day of days) {
          const wall = { ...monthWall, day };
          const instant = wallTimeToUtc(wall, event.tzid).getTime();
          if (rrule.until !== null && instant > rrule.until) continue;
          if (instant >= event.start.getTime()) push(wall, wallToKey(wall));
          if (instant <= rangeEnd) anyFuture = true;
        }
      }
      if (!anyFuture && Date.UTC(year, 0, 1) > rangeEnd) break;
    }

    if (occurrences.length >= limit) break;
  }

  if (occurrences.length === 0 && event.start.getTime() <= rangeEnd) {
    // A broken RRULE must not hide the original event entirely.
    return single();
  }
  return occurrences.slice(0, limit);
}

function wallToKey(wall: WallTime): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${wall.year}${pad(wall.month)}${pad(wall.day)}T${pad(wall.hours)}${pad(wall.minutes)}${pad(wall.seconds)}`;
}

export function looksLikeIcs(body: string): boolean {
  return /BEGIN:VCALENDAR/i.test(body.slice(0, 4096));
}

/* -------------------------------------------------------------------------- */
/* SSRF-safe fetching                                                         */
/* -------------------------------------------------------------------------- */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
]);

/** True for addresses that must never be reachable from a user-supplied URL. */
function isPrivateIpv4(octets: number[]): boolean {
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/**
 * Expands any textual IPv6 form to eight 16-bit groups.
 *
 * A prefix match on the raw string is not enough: `fe80::1` and
 * `fe90::1` are both link-local, and `::ffff:127.0.0.1` can also be written as
 * `0:0:0:0:0:ffff:7f00:1`. A hostile DNS answer chooses the notation, so the
 * check has to see the value, not the spelling.
 */
export function parseIpv6(address: string): number[] | null {
  if (net.isIP(address) !== 6) return null;
  let text = address;
  const zone = text.indexOf("%");
  if (zone >= 0) text = text.slice(0, zone);
  // An embedded dotted-quad (::ffff:192.168.0.1) becomes two hex groups, so the
  // rest of the parser only ever deals with 16-bit groups.
  const lastColon = text.lastIndexOf(":");
  const maybeV4 = text.slice(lastColon + 1);
  if (net.isIP(maybeV4) === 4) {
    const octets = maybeV4.split(".").map(Number);
    const first = ((octets[0] << 8) | octets[1]).toString(16);
    const second = ((octets[2] << 8) | octets[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${first}:${second}`;
  }
  const [head, rest] = text.includes("::") ? text.split("::") : [text, null];
  const headGroups = head ? head.split(":") : [];
  let groups: string[];
  if (rest === null) {
    groups = headGroups;
  } else {
    const restGroups = rest ? rest.split(":") : [];
    const missing = 8 - headGroups.length - restGroups.length;
    if (missing < 0) return null;
    groups = [...headGroups, ...new Array(missing).fill("0"), ...restGroups];
  }
  if (groups.length !== 8) return null;
  const parsed = groups.map((group) => {
    if (group === "") return NaN;
    const value = parseInt(group, 16);
    return Number.isInteger(value) && value >= 0 && value <= 0xffff ? value : NaN;
  });
  return parsed.some((value) => Number.isNaN(value)) ? null : parsed;
}

function isPrivateIpv6(address: string): boolean {
  const groups = parseIpv6(address);
  if (!groups) return true; // fail closed on anything unparsable
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const mappedV4 = [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  // ::ffff:0:0/96 — IPv4-mapped, must be judged by the IPv4 rules.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIpv4(mappedV4);
  }
  // ::/96 — deprecated IPv4-compatible addresses (and ::/128, ::1/128).
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (g0 === 0x0064 && g1 === 0xff9b) return true; // 64:ff9b::/96 NAT64
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only 100::/64
  // 2002::/16 — 6to4 carries an IPv4 address in groups 1 and 2.
  if (g0 === 0x2002) {
    return isPrivateIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]);
  }
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    return isPrivateIpv4(address.split(".").map((part) => Number(part)));
  }
  if (family === 6) {
    return isPrivateIpv6(address);
  }
  return true;
}

/**
 * Validates a subscription URL before it is stored or fetched.
 *
 * Rules: HTTPS only, no embedded credentials, default/443 port, no local or
 * reserved hostnames, and no IP literal in a private range. DNS is checked
 * again at connection time (`pinnedLookup`), which closes the usual
 * "validate-then-rebind" gap.
 */
export function validateCalendarSourceUrl(raw: unknown): IcsUrlValidation {
  if (typeof raw !== "string") {
    return { ok: false, code: "INVALID_URL", detail: "Укажите ссылку на календарь." };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, code: "INVALID_URL", detail: "Укажите ссылку на календарь." };
  }
  if (trimmed.length > MAX_URL_LENGTH) {
    return { ok: false, code: "URL_TOO_LONG", detail: "Ссылка слишком длинная." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, code: "INVALID_URL", detail: "Ссылка имеет неверный формат." };
  }
  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      code: "INSECURE_URL",
      detail: "Поддерживаются только ссылки https://. Ссылка http:// раскрывает календарь при передаче.",
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: "INVALID_URL", detail: "Ссылка не должна содержать логин и пароль." };
  }
  if (parsed.port && parsed.port !== "443") {
    return {
      ok: false,
      code: "INVALID_URL",
      detail: "Разрешён только стандартный порт 443.",
    };
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa") ||
    !hostname.includes(".")
  ) {
    return { ok: false, code: "BLOCKED_HOST", detail: "Этот адрес недоступен для импорта." };
  }
  if (net.isIP(hostname) && isPrivateAddress(hostname)) {
    return { ok: false, code: "BLOCKED_HOST", detail: "Этот адрес недоступен для импорта." };
  }
  // Decimal/hex IPv4 notations (2130706433, 0x7f.1) are not valid IPv4
  // literals for net.isIP but are still resolved by some stacks.
  if (/^\d+$/.test(hostname)) {
    return { ok: false, code: "BLOCKED_HOST", detail: "Этот адрес недоступен для импорта." };
  }
  parsed.hash = "";
  return { ok: true, url: parsed.toString() };
}

type PinnedLookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

export type DnsLookup = (
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void
) => void;

const defaultDnsLookup: DnsLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    callback(error, addresses);
  });
};

/**
 * DNS lookup that refuses to connect to a private address.
 *
 * `net.connect` calls the custom lookup in two shapes: with `{ all: true }`
 * (Node's happy-eyeballs path, the default since Node 20) it expects an array
 * of `{ address, family }`, and with `all: false` it expects `(address, family)`.
 * Returning a string for the array shape makes Node throw
 * `ERR_INVALID_IP_ADDRESS` before a single byte is sent, so both branches are
 * handled explicitly here.
 */
export function createPinnedLookup(resolve: DnsLookup = defaultDnsLookup) {
  return function pinnedLookup(
    hostname: string,
    options: dns.LookupOptions,
    callback: PinnedLookupCallback
  ): void {
    const wantsAll = options.all === true;
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) {
        if (wantsAll) callback(error, []);
        else callback(error, "", 4);
        return;
      }
      const publicAddresses = (addresses || []).filter(
        (entry) => entry && typeof entry.address === "string" && !isPrivateAddress(entry.address)
      );
      if (publicAddresses.length === 0) {
        const blocked: NodeJS.ErrnoException = new Error("BLOCKED_ADDRESS");
        blocked.code = "BLOCKED_ADDRESS";
        if (wantsAll) callback(blocked, []);
        else callback(blocked, "", 4);
        return;
      }
      if (wantsAll) {
        callback(null, publicAddresses);
        return;
      }
      // Prefer IPv4 when the host publishes both families: small VPS images
      // often have an AAAA record but no working IPv6 route.
      const chosen =
        publicAddresses.find((entry) => entry.family === 4) || publicAddresses[0];
      callback(null, chosen.address, chosen.family);
    });
  };
}

const pinnedLookup = createPinnedLookup();

export interface FetchIcsResult {
  body: string;
  finalUrl: string;
}

export interface FetchIcsOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
}

function requestOnce(
  target: URL,
  options: Required<Pick<FetchIcsOptions, "timeoutMs" | "maxBytes" | "userAgent">>
): Promise<{ status: number; headers: IncomingMessage["headers"]; body: string }> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        protocol: "https:",
        hostname: target.hostname,
        port: 443,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: {
          "User-Agent": options.userAgent,
          Accept: "text/calendar, text/plain;q=0.8, */*;q=0.5",
          "Cache-Control": "no-cache",
        },
        lookup: pinnedLookup as unknown as https.RequestOptions["lookup"],
        timeout: options.timeoutMs,
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400) {
          response.resume();
          resolve({ status, headers: response.headers, body: "" });
          return;
        }
        if (status !== 200) {
          response.resume();
          resolve({ status, headers: response.headers, body: "" });
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > options.maxBytes) {
            response.destroy(new Error("ICS_TOO_LARGE"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          resolve({
            status,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
        response.on("error", reject);
      }
    );

    request.on("timeout", () => {
      request.destroy(new Error("ICS_TIMEOUT"));
    });
    request.on("error", reject);
    request.end();
  });
}

/**
 * Downloads an ICS subscription with SSRF protections: HTTPS only, private
 * addresses refused at DNS level, manual redirects that are re-validated, a
 * hard byte ceiling and a timeout.
 */
export async function fetchIcsDocument(
  rawUrl: string,
  options: FetchIcsOptions = {}
): Promise<FetchIcsResult> {
  const validated = validateCalendarSourceUrl(rawUrl);
  if (!validated.ok || !validated.url) {
    throw new Error(validated.code || "INVALID_URL");
  }
  const settings = {
    timeoutMs: options.timeoutMs ?? 12_000,
    maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
    userAgent: options.userAgent ?? "InteractiveCalendar/1.0 (self-hosted)",
  };
  const maxRedirects = options.maxRedirects ?? 3;

  let current = new URL(validated.url);
  for (let redirect = 0; redirect <= maxRedirects; redirect += 1) {
    const response = await requestOnce(current, settings);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location) throw new Error("ICS_BAD_REDIRECT");
      const next = new URL(location, current);
      const revalidated = validateCalendarSourceUrl(next.toString());
      if (!revalidated.ok || !revalidated.url) throw new Error(revalidated.code || "BLOCKED_HOST");
      current = new URL(revalidated.url);
      continue;
    }
    if (response.status !== 200) throw new Error(`ICS_HTTP_${response.status}`);
    if (!looksLikeIcs(response.body)) throw new Error("ICS_NOT_A_CALENDAR");
    return { body: response.body, finalUrl: current.toString() };
  }
  throw new Error("ICS_TOO_MANY_REDIRECTS");
}
