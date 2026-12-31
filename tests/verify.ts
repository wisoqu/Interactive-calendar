import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import Database from "better-sqlite3";
import { createServerApp, hashPassword, resolveTrustProxy, verifyPassword } from "../server.ts";
import { cleanupExpiredAuthRecords } from "../server/db.ts";
import { runDueReminders } from "../server/reminders.ts";
import { runBirthdayNotifications, type BirthdayNotificationOptions } from "../server/birthdays.ts";
import { birthdayDateForYear, isLeapYear, nextCalendarDate } from "../server/birthdayDates.ts";
import { cleanupExpiredImages } from "../server/images.ts";
import { filterProfanity } from "../server/profanity.ts";
import {
  describeEventStart,
  normalizeEventTimezone,
  reminderAnchorMs,
} from "../server/events.ts";
import type { RateLimitConfig } from "../server/types.ts";
import { isAllowedPushEndpoint } from "../server/push.ts";
import {
  createPinnedLookup,
  expandIcsEvent,
  isPrivateAddress,
  parseIcsCalendar,
  validateCalendarSourceUrl,
  wallParts,
} from "../server/ics.ts";
import { createFeedMissLogger } from "../server/routes/calendar.ts";
import { syncCalendarSource } from "../server/personalCalendar.ts";
import { expandRecurrence, parseRecurrence } from "../server/recurrence.ts";
import { parseTelegramDate, runDueTelegramDigests } from "../server/telegram.ts";
import {
  countHidden,
  filterCalendarItems,
  findConflicts,
  hourRangeForDay,
  itemOverlapsDay,
  nextItem,
  sourceKeyOf,
} from "../src/utils/myCalendar.ts";
import type { CalendarItem, CalendarItemKind } from "../src/types.ts";
import {
  isApiPath,
  isLargeJsonUploadPath,
  isRateLimitedApiPath,
  isSensitiveStaticPath,
} from "../server/middleware.ts";
import {
  PASSWORD_HASH_ITERATIONS,
  hashResetCode,
  hashSessionToken,
  passwordHashNeedsRehash,
  validateNewPassword,
  verifyResetCodeHash,
} from "../server/crypto.ts";
import {
  eventOverlapsDay,
  findEventConflict,
  getEventDisplayHourForDay,
  getEventsForDate,
  getWeekDays,
  getWeekHourSlots,
  shiftCalendarPeriod,
} from "../src/utils/calendarDate.ts";
import { periodDirection, swipeDirection } from "../src/utils/swipe.ts";
import { memberCardInfo, presenceLabelOf } from "../src/utils/memberCard.ts";
import { getLocalizedApiError } from "../src/utils/errorMessages.ts";
import { subscriptionErrorText } from "../src/utils/subscriptionError.ts";
import {
  clampCropOffset,
  clampZoom,
  getCropLayout,
  getCropTransform,
} from "../src/utils/avatarCrop.ts";
import { translationDict } from "../src/store/ThemeLanguageContext.tsx";
import {
  LANGUAGE_CODES,
  LANGUAGE_OPTIONS,
  isRtlLanguage,
  localeFor,
  resolveLanguage,
} from "../src/i18n/languages.ts";
import {
  angleToHour12,
  angleToMinute,
  formatClockTime,
  hour12ForHour,
  hourFrom12,
  hourToAngle,
  minuteToAngle,
  periodForHour,
  pointToClockAngle,
} from "../src/utils/clock.ts";
import { angleToHour24, hourToAngle24 } from "../src/utils/clock.ts";
import { ApiError } from "../src/api/client.ts";
import type { CalendarEvent, ReactionSummary } from "../src/types.ts";
import { isOnline, lastSeenMinutes } from "../src/utils/presence.ts";
import { HOUR_HEIGHT, MIN_EVENT_HEIGHT, layoutDay } from "../src/utils/weekLayout.ts";
import { MAX_CSV_ROWS, parseScheduleCsv } from "../src/utils/scheduleCsv.ts";
import { mergeMessageWindow, optimisticReactions } from "../src/utils/reactions.ts";
import {
  clampChatWindowGeometry,
  defaultChatWindowGeometry,
  parseChatWindowGeometry,
} from "../src/utils/chatWindow.ts";

class CookieJar {
  private cookies = new Map<string, string>();
  lastSetCookieHeaders: string[] = [];

  capture(res: Response) {
    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")!]
        : [];
    this.lastSetCookieHeaders = setCookies;
    for (const raw of setCookies) {
      const firstPart = raw.split(";")[0];
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx === -1) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (!val || raw.toLowerCase().includes("max-age=0")) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  header(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }
}

async function apiRequest(
  baseUrl: string,
  method: string,
  urlPath: string,
  options?: {
    jar?: CookieJar;
    body?: unknown;
    headers?: Record<string, string>;
  }
): Promise<{ status: number; data: any; res: Response }> {
  const headers: Record<string, string> = {
    ...(options?.headers || {}),
  };
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options?.jar) {
    const cookieStr = options.jar.header();
    if (cookieStr) headers["Cookie"] = cookieStr;
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (options?.jar) {
    options.jar.capture(res);
  }

  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: res.status, data, res };
}

async function startTestServer(
  dbPath: string,
  opts?: {
    enableRateLimit?: boolean;
    rateLimitOverrides?: Partial<RateLimitConfig>;
    onResetCodeGenerated?: (email: string, code: string) => void;
    onEmailVerificationCode?: (email: string, code: string, link: string) => void;
    telegramFetcher?: typeof fetch;
  }
): Promise<{
  server: Server;
  baseUrl: string;
  db: Database.Database;
  close: () => Promise<void>;
}> {
  const { app, sqliteDb, close: closeApp } = await createServerApp({
    dbPath,
    attachFrontend: false,
    enableRateLimit: opts?.enableRateLimit ?? false,
    // Tests drive runDueReminders deterministically; a background tick would
    // race the explicit passes and make delivery counts flaky.
    enableReminderScheduler: false,
    rateLimitOverrides: opts?.rateLimitOverrides,
    onResetCodeGenerated: opts?.onResetCodeGenerated,
    onEmailVerificationCode: opts?.onEmailVerificationCode,
    telegramFetcher: opts?.telegramFetcher,
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    server,
    baseUrl,
    db: sqliteDb,
    close: async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
      closeApp();
    },
  };
}

let passedTests = 0;

async function runStep(name: string, fn: () => Promise<void> | void) {
  await fn();
  passedTests++;
  console.log(`  [PASS] ${name}`);
}

async function runAllTests() {
  console.log("Running Interactive Calendar comprehensive verification suite...\n");

  // =========================================================================
  // 1. UNIT TESTS: CRYPTO, CALENDAR DATE UTILS & ERROR LOCALIZATION
  // =========================================================================
  console.log("1. Unit Tests (Crypto, Calendar Date Math, Error Localization)");

  await runStep("Async PBKDF2 hashing, OTP hashing & timing-safe verification", async () => {
    const hash = await hashPassword("MySecretPass123!");
    assert.ok(hash.startsWith(`pbkdf2_sha256$${PASSWORD_HASH_ITERATIONS}$`));
    assert.equal(await verifyPassword("MySecretPass123!", hash), true);
    assert.equal(await verifyPassword("WrongPassword123!", hash), false);
    assert.equal(await verifyPassword("anything", "malformed_hash"), false);
    assert.equal(passwordHashNeedsRehash(hash), false);

    const legacySalt = crypto.randomBytes(16).toString("hex");
    const legacyDigest = crypto
      .pbkdf2Sync("MySecretPass123!", legacySalt, 100_000, 64, "sha256")
      .toString("hex");
    const legacyHash = `pbkdf2_sha256$100000$${legacySalt}$${legacyDigest}`;
    assert.equal(passwordHashNeedsRehash(legacyHash), true);
    assert.equal(await verifyPassword("MySecretPass123!", legacyHash), true);

    const otpHash = hashResetCode("123456");
    assert.equal(verifyResetCodeHash("123456", otpHash), true);
    assert.equal(verifyResetCodeHash("654321", otpHash), false);
  });

  await runStep("New-password policy rejects short, common and trivial passwords", () => {
    assert.equal(validateNewPassword("short")?.code, "PASSWORD_TOO_SHORT");
    assert.equal(validateNewPassword("a".repeat(129))?.code, "PASSWORD_TOO_LONG");
    for (const weak of [
      "password123",
      "Password123!",
      "P@ssw0rd2026!",
      "qwertyuiop",
      "1234567890",
      "aaaaaaaaaa",
      "abc1234567",
      "school2026",
      "пароль123456",
    ]) {
      assert.equal(
        validateNewPassword(weak)?.code,
        "PASSWORD_TOO_WEAK",
        `expected ${weak} to be rejected`
      );
    }
    assert.equal(validateNewPassword("CorrectHorseBattery42!"), null);
    assert.equal(
      validateNewPassword("OwnerTeacher", { username: "ownerteacher" })?.code,
      "PASSWORD_TOO_WEAK"
    );
    assert.equal(
      validateNewPassword("OwnerTeacher42!", { username: "ownerteacher" })?.code,
      "PASSWORD_TOO_WEAK"
    );
    assert.equal(
      validateNewPassword("OwnerAccount", { email: "owneraccount@school.ru" })?.code,
      "PASSWORD_TOO_WEAK"
    );
  });

  await runStep("Annual birthday projection handles leap days and century rules", () => {
    assert.equal(isLeapYear(2024), true);
    assert.equal(isLeapYear(2027), false);
    assert.equal(isLeapYear(2000), true, "divisible by 400 is a leap year");
    assert.equal(isLeapYear(2100), false, "a century is not a leap year unless divisible by 400");

    assert.equal(birthdayDateForYear("02-29", 2027), "2027-02-28", "Feb 29 falls back to Feb 28");
    assert.equal(birthdayDateForYear("02-29", 2028), "2028-02-29", "Feb 29 stays in a leap year");
    assert.equal(birthdayDateForYear("02-29", 2100), "2100-02-28");
    assert.equal(birthdayDateForYear("12-31", 2027), "2027-12-31", "an ordinary date is untouched");

    assert.equal(nextCalendarDate("2027-02-28"), "2027-03-01", "exclusive DTEND crosses the month");
    assert.equal(nextCalendarDate("2027-12-31"), "2028-01-01", "exclusive DTEND crosses the year");
  });

  await runStep("Member hover facts: presence buckets, status trimming, birthday today", () => {
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const base = {
      id: "mem_hover",
      user_id: "usr_hover",
      username: "hover",
      display_name: "Hover Person",
      role: "member" as const,
      created_at: "2026-01-10T09:00:00.000Z",
      birthday: "12-25",
      status_label: "  у окна  ",
    };

    const online = memberCardInfo(
      { ...base, last_seen_at: new Date(now.getTime() - 30_000).toISOString() },
      now
    );
    assert.equal(online.presence, "online");
    assert.equal(online.statusLabel, "у окна", "status is trimmed");
    assert.equal(online.birthdayToday, true, "day and month only, no year");
    assert.equal(online.lastSeenMinutes, 0);

    const recent = memberCardInfo(
      { ...base, birthday: "12-24", last_seen_at: new Date(now.getTime() - 5 * 60_000).toISOString() },
      now
    );
    assert.equal(recent.presence, "recent");
    assert.equal(recent.lastSeenMinutes, 5);
    assert.equal(recent.birthdayToday, false);

    const away = memberCardInfo(
      { ...base, last_seen_at: new Date(now.getTime() - 3 * 60 * 60_000).toISOString() },
      now
    );
    assert.equal(away.presence, "away");

    const never = memberCardInfo({ ...base, last_seen_at: null, status_label: "   " }, now);
    assert.equal(never.presence, "unknown");
    assert.equal(never.lastSeenMinutes, null);
    assert.equal(never.statusLabel, null, "a blank status is no status");

    assert.equal(presenceLabelOf(online, translationDict.en), "Online");
    assert.equal(presenceLabelOf(recent, translationDict.en), "Last seen 5 min ago");
    assert.equal(presenceLabelOf(never, translationDict.en), "Offline");
    assert.equal(presenceLabelOf(away, translationDict.en), "Last seen 180 min ago");
  });

  await runStep("Multi-day event overlap, dynamic week hour expansion & conflict check", () => {
    const makeEv = (id: string, starts_at: string, ends_at: string): CalendarEvent => ({
      id,
      classroom_id: "cr_1",
      creator_id: "usr_1",
      creator_username: "teacher",
      title: `Event ${id}`,
      starts_at,
      ends_at,
      created_at: starts_at,
      updated_at: starts_at,
    });

    // Multi-day trip: local Oct 10 10:00 -> Oct 12 15:00
    const d10 = new Date(2026, 9, 10, 10, 0, 0);
    const d12 = new Date(2026, 9, 12, 15, 0, 0);
    const multiDay = makeEv("ev_multi", d10.toISOString(), d12.toISOString());

    assert.equal(eventOverlapsDay(multiDay, new Date(2026, 9, 9)), false);
    assert.equal(eventOverlapsDay(multiDay, new Date(2026, 9, 10)), true);
    assert.equal(eventOverlapsDay(multiDay, new Date(2026, 9, 11)), true);
    assert.equal(eventOverlapsDay(multiDay, new Date(2026, 9, 12)), true);
    assert.equal(eventOverlapsDay(multiDay, new Date(2026, 9, 13)), false);

    assert.equal(getEventsForDate([multiDay], new Date(2026, 9, 11)).length, 1);
    assert.equal(getEventDisplayHourForDay(multiDay, new Date(2026, 9, 10), 8), 10);
    assert.equal(getEventDisplayHourForDay(multiDay, new Date(2026, 9, 11), 8), 8);

    // Dynamic week hours: default 08..22, expands to include early 06:00 and late 23:00 events
    const weekDays = getWeekDays(new Date(2026, 9, 14)); // Wednesday Oct 14 2026
    const defaultSlots = getWeekHourSlots(weekDays, []);
    assert.equal(defaultSlots[0], 8);
    assert.equal(defaultSlots[defaultSlots.length - 1], 22);

    const earlyEv = makeEv(
      "ev_early",
      new Date(2026, 9, 14, 6, 0, 0).toISOString(),
      new Date(2026, 9, 14, 7, 0, 0).toISOString()
    );
    const lateEv = makeEv(
      "ev_late",
      new Date(2026, 9, 14, 23, 0, 0).toISOString(),
      new Date(2026, 9, 14, 23, 45, 0).toISOString()
    );
    const expandedSlots = getWeekHourSlots(weekDays, [earlyEv, lateEv]);
    assert.equal(expandedSlots[0], 6);
    assert.equal(expandedSlots[expandedSlots.length - 1], 23);

    // A long evening event must extend the grid to the hour it ends in, even
    // though it starts inside the default 08..22 window.
    const eveningEv = makeEv(
      "ev_evening",
      new Date(2026, 9, 14, 20, 0, 0).toISOString(),
      new Date(2026, 9, 14, 23, 30, 0).toISOString()
    );
    const eveningSlots = getWeekHourSlots(weekDays, [eveningEv]);
    assert.equal(eveningSlots[0], 8);
    assert.equal(
      eveningSlots[eveningSlots.length - 1],
      23,
      "20:00-23:30 needs the 23:00 slot"
    );

    // Event ending exactly at 23:00 is fully visible in the 22:00 slot.
    const untilEleven = makeEv(
      "ev_until_eleven",
      new Date(2026, 9, 14, 20, 0, 0).toISOString(),
      new Date(2026, 9, 14, 23, 0, 0).toISOString()
    );
    const untilElevenSlots = getWeekHourSlots(weekDays, [untilEleven]);
    assert.equal(untilElevenSlots[untilElevenSlots.length - 1], 22);

    // Conflict detection ignores self when editing
    const conflictRu = findEventConflict(
      [earlyEv, lateEv],
      new Date(2026, 9, 14, 6, 30, 0),
      new Date(2026, 9, 14, 7, 30, 0),
      null,
      "ru"
    );
    assert.ok(conflictRu && conflictRu.includes("ev_early"));

    const conflictIgnoringSelf = findEventConflict(
      [earlyEv, lateEv],
      new Date(2026, 9, 14, 6, 30, 0),
      new Date(2026, 9, 14, 7, 30, 0),
      "ev_early",
      "en"
    );
    assert.equal(conflictIgnoringSelf, null);
  });

  await runStep("Mobile calendar paging uses stable months and decisive swipes", () => {
    const december = new Date(2026, 11, 15);
    const previousMonth = shiftCalendarPeriod(december, "month", -1);
    assert.equal(previousMonth.getFullYear(), 2026);
    assert.equal(previousMonth.getMonth(), 10);
    assert.equal(previousMonth.getDate(), 1, "month navigation lands on day one");

    const nextWeek = shiftCalendarPeriod(december, "week", 1);
    assert.equal(nextWeek.getFullYear(), 2026);
    assert.equal(nextWeek.getMonth(), 11);
    assert.equal(nextWeek.getDate(), 22, "week navigation keeps the weekday");

    assert.equal(swipeDirection(-80, 12), 1, "swipe left means next");
    assert.equal(swipeDirection(80, -10), -1, "swipe right means previous");
    assert.equal(swipeDirection(-30, 4), 0, "short jitter is ignored");
    assert.equal(swipeDirection(-60, 55), 0, "vertical scrolling wins over a diagonal pan");
    assert.equal(periodDirection(-80, 12, false), 1, "LTR swipe left turns to the next period");
    assert.equal(periodDirection(-80, 12, true), -1, "RTL swipe left turns to the previous period");
    assert.equal(periodDirection(80, 12, true), 1, "RTL swipe right turns to the next period");
    assert.equal(periodDirection(-20, 4, true), 0, "RTL also ignores short jitter");
  });

  await runStep("Frontend API error localization (RU & EN)", () => {
    const closedErr = new ApiError("Closed", 403, "CLASSROOM_CLOSED");
    assert.ok(getLocalizedApiError(closedErr, "ru", "fb").includes("закрыто"));
    assert.ok(getLocalizedApiError(closedErr, "en", "fb").includes("closed"));

    const fullErr = new ApiError("Full", 403, "CLASSROOM_FULL", { max_members: 25 });
    assert.ok(getLocalizedApiError(fullErr, "ru", "fb").includes("25"));
    assert.ok(getLocalizedApiError(fullErr, "en", "fb").includes("25"));

    const weakPassword = new ApiError("weak", 400, "PASSWORD_TOO_WEAK");
    assert.ok(getLocalizedApiError(weakPassword, "ru", "fb").includes("простой"));
    assert.ok(getLocalizedApiError(weakPassword, "en", "fb").includes("easy"));

    const shortPassword = new ApiError("short", 400, "PASSWORD_TOO_SHORT");
    assert.ok(getLocalizedApiError(shortPassword, "ru", "fb").includes("10"));
    assert.ok(getLocalizedApiError(shortPassword, "en", "fb").includes("10"));

    const boardFull = new ApiError("Full", 400, "BOARD_FULL");
    assert.ok(getLocalizedApiError(boardFull, "ru", "fb").includes("200"));
    assert.ok(getLocalizedApiError(boardFull, "en", "fb").includes("200"));
    const boardDate = new ApiError("Bad date", 400, "INVALID_BOARD_DATE");
    assert.ok(getLocalizedApiError(boardDate, "ru", "fb").includes("ГГГГ"));
    assert.ok(getLocalizedApiError(boardDate, "en", "fb").includes("YYYY"));

    const netErr = new TypeError("Failed to fetch");
    assert.ok(getLocalizedApiError(netErr, "ru", "fb").includes("соединения"));
    assert.ok(getLocalizedApiError(netErr, "en", "fb").includes("reach"));
  });

  // =========================================================================
  // 2. SERVER INTEGRATION TESTS
  // =========================================================================
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ic-verify-"));
  const dbPath = path.join(tmpDir, "test_calendar.sqlite");

  // Ensure SMTP env vars do not leak from host during tests
  const savedEnv = {
    NODE_ENV: process.env.NODE_ENV,
    TRUST_PROXY: process.env.TRUST_PROXY,
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
  };
  delete process.env.ALLOWED_ORIGINS;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  // The integration server simulates the official Nginx profile.
  process.env.TRUST_PROXY = "1";

  const capturedOtps: Array<{ email: string; code: string }> = [];
  // With a capture hook in place the server behaves like a deployment with a
  // working SMTP server: a typed address has to be confirmed before it becomes
  // the account's recovery address.
  const capturedEmailCodes: Array<{ email: string; code: string; link: string }> = [];
  const latestEmailCode = (email: string) =>
    [...capturedEmailCodes]
      .reverse()
      .find((entry) => entry.email.toLowerCase() === email.toLowerCase());
  const confirmAddressByLink = async (email: string) => {
    const entry = latestEmailCode(email);
    assert.ok(entry, `no confirmation letter was captured for ${email}`);
    const token = new URL(entry.link).searchParams.get("verify_email");
    assert.ok(token, "confirmation link carries the token");
    return apiRequest(srv.baseUrl, "POST", "/api/auth/email/verify-link", { body: { token } });
  };
  let srv = await startTestServer(dbPath, {
    enableRateLimit: false,
    onResetCodeGenerated: (email, code) => capturedOtps.push({ email, code }),
    onEmailVerificationCode: (email, code, link) => capturedEmailCodes.push({ email, code, link }),
  });

  try {
    await runStep("Profanity filter removes swear roots and keeps clean text intact", () => {
      const dirty = filterProfanity("Ну ты и хуйня, блядь, совсем стыдно");
      assert.equal(dirty.count, 2);
      assert.match(dirty.text, /\*\*\*/);
      assert.doesNotMatch(dirty.text, /хуйн|бляд/i);
      assert.equal(filterProfanity("Нормальное сообщение без мата").count, 0);
    });

    await runStep("Avatar crop math covers zoom, pan limits and output scaling", () => {
      const viewport = { width: 320, height: 320 };
      const layout = getCropLayout(800, 400, viewport, 1);
      assert.equal(layout.scale, 0.8);
      assert.equal(layout.drawWidth, 640);
      assert.equal(layout.drawHeight, 320);
      assert.equal(layout.maxOffsetX, 160);
      assert.equal(layout.maxOffsetY, 0);

      assert.deepEqual(clampCropOffset(layout, { x: 999, y: 999 }), { x: 160, y: 0 });
      assert.deepEqual(clampCropOffset(layout, { x: -999, y: -999 }), { x: -160, y: 0 });

      const zoomed = getCropLayout(800, 400, viewport, 2);
      assert.equal(zoomed.scale, 1.6);
      assert.equal(zoomed.maxOffsetX, 480);
      assert.equal(zoomed.maxOffsetY, 160);

      assert.equal(clampZoom(-3), 1);
      assert.equal(clampZoom(99), 4);
      assert.equal(clampZoom(Number.NaN), 1);
      assert.deepEqual(getCropLayout(0, 0, viewport, 1), {
        scale: 0,
        drawWidth: 0,
        drawHeight: 0,
        maxOffsetX: 0,
        maxOffsetY: 0,
      });

      const transform = getCropTransform(800, 400, viewport, 2, { x: 999, y: 999 }, 256);
      assert.equal(transform.outputSize, 256);
      assert.ok(Math.abs(transform.scale - 1.28) < 1e-9);
      assert.equal(transform.offsetX, 384);
      assert.equal(transform.offsetY, 128);
    });

    await runStep("Chat drag geometry stays on screen and responsive header classes hold", () => {
      const desktop = defaultChatWindowGeometry({ width: 1440, height: 900 });
      assert.deepEqual(desktop, { x: 968, y: 128, width: 460, height: 760 });

      const phone = defaultChatWindowGeometry({ width: 390, height: 844 });
      assert.equal(phone.width, 366);
      assert.equal(phone.x, 12);
      assert.ok(phone.y >= 12);

      const clamped = clampChatWindowGeometry(
        { x: 9999, y: -200, width: 100, height: 100 },
        { width: 390, height: 844 }
      );
      assert.deepEqual(clamped, { x: 18, y: 0, width: 360, height: 420 });
      assert.equal(clamped.x + clamped.width <= 390 - 12 + 0.001, true);

      const mostlyOffscreen = clampChatWindowGeometry(
        { x: -500, y: 40, width: 400, height: 500 },
        { width: 390, height: 844 }
      );
      assert.equal(mostlyOffscreen.x, -246, "at least a 120px grab strip remains visible");

      assert.equal(parseChatWindowGeometry(null), null);
      assert.equal(parseChatWindowGeometry("not-json"), null);
      assert.equal(parseChatWindowGeometry('{"x":1}'), null);
      assert.deepEqual(parseChatWindowGeometry('{"x":1,"y":2,"width":300,"height":400}'), {
        x: 1,
        y: 2,
        width: 300,
        height: 400,
      });

      const appSource = fs.readFileSync(path.join(process.cwd(), "src/App.tsx"), "utf8");
      assert.match(appSource, /max-w-\[46vw\]/, "mobile classroom name is width-clamped");
      assert.match(appSource, /min-w-0/, "switcher flex child may shrink instead of collapsing");
      const settingsSource = fs.readFileSync(
        path.join(process.cwd(), "src/pages/SettingsPage.tsx"),
        "utf8"
      );
      assert.match(
        settingsSource,
        /grid-cols-\[minmax\(0,1fr\)_auto\]/,
        "summary rows use a two-column grid instead of overlapping flex"
      );
    });

    await runStep("Reaction toggles, message-window merge and proportional week layout", () => {
      const me = { id: "u_me", display_name: "Me", avatar_url: null };
      const other = { user_id: "u_other", display_name: "Other", avatar_url: null };
      const base: ReactionSummary[] = [
        {
          reaction: "heart",
          count: 2,
          me: true,
          users: [other, { user_id: me.id, display_name: me.display_name, avatar_url: null }],
        },
      ];

      const removed = optimisticReactions(base, "heart", me);
      assert.deepEqual(
        removed.map((row) => [row.reaction, row.count, row.me, row.users.length]),
        [["heart", 1, false, 1]],
        "removing my reaction lowers the count but keeps other people's"
      );
      const removedLast = optimisticReactions(
        [
          {
            reaction: "heart",
            count: 1,
            me: true,
            users: [{ user_id: me.id, display_name: me.display_name, avatar_url: null }],
          },
        ],
        "heart",
        me
      );
      assert.equal(removedLast.length, 0, "the last reaction disappears entirely");

      const replaced = optimisticReactions(base, "party", me);
      assert.deepEqual(
        replaced.map((row) => [row.reaction, row.count, row.me]),
        [
          ["heart", 1, false],
          ["party", 1, true],
        ]
      );

      const merged = mergeMessageWindow(
        [
          { id: "m1", created_at: "2026-01-01T10:00:00.000Z", body: "old" },
          { id: "m2", created_at: "2026-01-01T10:01:00.000Z", body: "same" },
        ],
        [
          { id: "m2", created_at: "2026-01-01T10:01:00.000Z", body: "updated" },
          { id: "m3", created_at: "2026-01-01T10:02:00.000Z", body: "new" },
        ]
      );
      assert.deepEqual(
        merged.map((row) => [row.id, row.body]),
        [
          ["m1", "old"],
          ["m2", "updated"],
          ["m3", "new"],
        ]
      );

      const now = Date.parse("2026-01-01T12:00:00.000Z");
      assert.equal(isOnline(new Date(now - 30_000).toISOString(), now), true);
      assert.equal(isOnline(new Date(now - 120_000).toISOString(), now), false);
      assert.equal(isOnline(null, now), false);
      assert.equal(lastSeenMinutes(new Date(now - 5 * 60_000).toISOString(), now), 5);

      const day = new Date(2026, 2, 2);
      const ev = (id: string, startHour: number, endHour: number): CalendarEvent => ({
        id,
        classroom_id: "c1",
        creator_id: "u1",
        creator_username: "u1",
        title: id,
        starts_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour).toISOString(),
        ends_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour).toISOString(),
        created_at: "",
        updated_at: "",
      });

      const sequential = layoutDay(
        [ev("one", 9, 10), ev("two", 10, 11)],
        day,
        8,
        22
      );
      assert.equal(sequential.length, 2);
      assert.equal(sequential[0].height, HOUR_HEIGHT, "a one-hour event is one hour tall");
      assert.equal(sequential[1].height, HOUR_HEIGHT);
      assert.equal(sequential[0].lanes, 1);
      assert.equal(sequential[0].top, HOUR_HEIGHT, "09:00 is one hour below the 08:00 grid start");

      const twoHours = layoutDay([ev("long", 9, 11)], day, 8, 22);
      assert.equal(twoHours[0].height, HOUR_HEIGHT * 2, "duration drives height");

      const overlapping = layoutDay(
        [ev("a", 9, 10), { ...ev("b", 9.5, 10.5) }],
        day,
        8,
        22
      );
      assert.equal(overlapping.length, 2);
      assert.equal(overlapping[0].lanes, 2);
      assert.equal(overlapping[1].lanes, 2);
      assert.deepEqual(
        overlapping.map((row) => row.lane),
        [0, 1],
        "overlapping events get side-by-side lanes"
      );

      const tiny = ev("tiny", 9, 9);
      tiny.ends_at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 10).toISOString();
      const tinyLayout = layoutDay([tiny], day, 8, 22);
      assert.equal(tinyLayout[0].height, MIN_EVENT_HEIGHT, "very short events stay clickable");

      // A multi-day event is clipped to this day and marked as a continuation.
      const overnight: CalendarEvent = {
        ...ev("overnight", 0, 1),
        starts_at: new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1, 23).toISOString(),
        ends_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 1).toISOString(),
      };
      const clipped = layoutDay([overnight], day, 0, 23);
      assert.equal(clipped[0].height, HOUR_HEIGHT);
      assert.equal(clipped[0].startsHere, false);
      assert.equal(clipped[0].endsHere, true);
    });

    await runStep("Weekly schedule expansion keeps local time across DST", () => {
      const parsed = parseRecurrence({
        until: "2026-04-01",
        weekdays: [3, 1, 3],
        timezone: "Europe/Tallinn",
      });
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;
      assert.deepEqual(parsed.recurrence.weekdays, [1, 3], "weekdays are deduplicated and sorted");

      const expanded = expandRecurrence(
        "2026-03-23T07:00:00.000Z", // Monday 09:00 in Tallinn (UTC+2)
        "2026-03-23T08:00:00.000Z",
        parsed.recurrence
      );
      assert.equal(expanded.ok, true);
      if (!expanded.ok) return;
      assert.equal(expanded.occurrences.length, 4);
      assert.equal(expanded.occurrences[0].starts_at, "2026-03-23T07:00:00.000Z");
      assert.equal(expanded.occurrences[1].starts_at, "2026-03-25T07:00:00.000Z");
      assert.equal(
        expanded.occurrences[3].starts_at,
        "2026-04-01T06:00:00.000Z",
        "after the DST switch the lesson is still 09:00 local"
      );

      assert.equal(parseRecurrence({ until: "2026-04-01", weekdays: [], timezone: "UTC" }).ok, false);
      assert.equal(parseRecurrence({ until: "2026-13-01", weekdays: [1] }).ok, false);
      const backwards = expandRecurrence(
        "2026-03-23T07:00:00.000Z",
        "2026-03-23T08:00:00.000Z",
        { until: "2026-03-01", weekdays: [1], timezone: "UTC" }
      );
      assert.equal(backwards.ok, false);
      const tooLong = expandRecurrence(
        "2026-03-23T07:00:00.000Z",
        "2026-03-23T08:00:00.000Z",
        { until: "2027-03-23", weekdays: [1], timezone: "UTC" }
      );
      assert.equal(tooLong.ok, false);
      assert.equal(tooLong.ok === false && tooLong.code, "RECURRENCE_TOO_LONG");
    });

    await runStep("All-day reminders are anchored to the morning of the event's zone", () => {
      assert.equal(
        reminderAnchorMs("2027-03-14T00:00:00.000Z", 0),
        Date.parse("2027-03-14T00:00:00.000Z"),
        "a timed event keeps its own instant"
      );
      assert.equal(
        reminderAnchorMs("2027-03-14T00:00:00.000Z", 1),
        Date.parse("2027-03-14T09:00:00.000Z"),
        "without a zone an all-day item is anchored at 09:00 UTC"
      );
      assert.equal(
        reminderAnchorMs("2027-03-14T00:00:00.000Z", 1, "Europe/Tallinn"),
        Date.parse("2027-03-14T07:00:00.000Z"),
        "winter time in Tallinn is UTC+2"
      );
      assert.equal(
        reminderAnchorMs("2027-07-14T00:00:00.000Z", 1, "Europe/Tallinn"),
        Date.parse("2027-07-14T06:00:00.000Z"),
        "summer time in Tallinn is UTC+3, and the reminder follows it"
      );
      assert.equal(
        reminderAnchorMs("2027-03-14T00:00:00.000Z", true, "Not/AZone"),
        Date.parse("2027-03-14T09:00:00.000Z"),
        "an unknown zone falls back to UTC instead of throwing"
      );
      assert.equal(
        reminderAnchorMs("2027-03-14T00:00:00.000Z", 1, "America/Los_Angeles"),
        Date.parse("2027-03-14T16:00:00.000Z"),
        "a zone west of UTC moves the anchor later, not to the previous day"
      );
      assert.equal(
        normalizeEventTimezone("Europe/Tallinn"),
        "Europe/Tallinn",
        "a valid zone is kept"
      );
      assert.equal(normalizeEventTimezone("Not/AZone"), null, "an invalid zone is rejected");
      assert.equal(normalizeEventTimezone(undefined), undefined, "missing means unchanged");
      assert.equal(normalizeEventTimezone("   "), null, "a blank zone is not a zone");
    });

    await runStep("Pushes describe an all-day item without a midnight clock", () => {
      assert.equal(
        describeEventStart("2026-03-14T00:00:00.000Z", 1),
        "14.03.2026 · весь день",
        "an all-day push names the day"
      );
      assert.equal(
        describeEventStart("2026-03-14T00:00:00.000Z", true),
        "14.03.2026 · весь день"
      );
      assert.equal(
        describeEventStart("2026-03-14T09:30:00.000Z", 0),
        "2026-03-14 09:30 UTC",
        "a timed push keeps the exact minute"
      );
      assert.equal(
        describeEventStart("not-a-date", 1),
        "not-a-date · весь день",
        "a broken timestamp degrades instead of throwing"
      );
    });

    await runStep("Yearly recurrence keeps the anchor date, leap days and its bounds", () => {
      const parsed = parseRecurrence({
        until: "2030-03-14",
        weekdays: [],
        timezone: "UTC",
        frequency: "yearly",
      });
      assert.equal(parsed.ok, true, "a yearly rule needs no weekdays");
      if (!parsed.ok) return;
      assert.equal(parsed.recurrence.frequency, "yearly");

      const expanded = expandRecurrence(
        "2026-03-14T00:00:00.000Z",
        "2026-03-15T00:00:00.000Z",
        parsed.recurrence
      );
      assert.equal(expanded.ok, true);
      if (!expanded.ok) return;
      assert.deepEqual(
        expanded.occurrences.map((occurrence) => occurrence.starts_at),
        [
          "2026-03-14T00:00:00.000Z",
          "2027-03-14T00:00:00.000Z",
          "2028-03-14T00:00:00.000Z",
          "2029-03-14T00:00:00.000Z",
          "2030-03-14T00:00:00.000Z",
        ],
        "the anchor year comes first and every year keeps 14 March"
      );
      assert.equal(
        expanded.occurrences[1].ends_at,
        "2027-03-15T00:00:00.000Z",
        "the length of the first occurrence is reused"
      );

      // 29 February exists once every four years; the series must stay usable.
      const leap = expandRecurrence(
        "2028-02-29T00:00:00.000Z",
        "2028-03-01T00:00:00.000Z",
        { frequency: "yearly", until: "2032-02-29", weekdays: [], timezone: "UTC" }
      );
      assert.equal(leap.ok, true);
      if (!leap.ok) return;
      assert.deepEqual(
        leap.occurrences.map((occurrence) => occurrence.starts_at.slice(0, 10)),
        ["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"],
        "a leap-day celebration falls back to 28 February"
      );

      // Bounds: a yearly series may run for years, but not forever.
      const backwards = expandRecurrence(
        "2026-03-14T00:00:00.000Z",
        "2026-03-15T00:00:00.000Z",
        { frequency: "yearly", until: "2026-03-01", weekdays: [], timezone: "UTC" }
      );
      assert.equal(backwards.ok, false);
      const forever = expandRecurrence(
        "2026-03-14T00:00:00.000Z",
        "2026-03-15T00:00:00.000Z",
        { frequency: "yearly", until: "2126-03-14", weekdays: [], timezone: "UTC" }
      );
      assert.equal(forever.ok, false);
      assert.equal(forever.ok === false && forever.code, "RECURRENCE_TOO_LONG");

      // The weekly rules from before keep asking for weekdays.
      assert.equal(
        parseRecurrence({ until: "2026-04-01", weekdays: [], timezone: "UTC" }).ok,
        false
      );
      assert.equal(
        parseRecurrence({ until: "2026-04-01", weekdays: [1], timezone: "UTC", frequency: "monthly" })
          .ok,
        false,
        "unknown frequencies are rejected instead of silently behaving like weekly"
      );
      assert.equal(
        parseRecurrence({
          until: "2026-04-01",
          weekdays: [1],
          timezone: "UTC",
          frequency: "weekly",
          interval: 2,
        }).ok,
        false,
        "unknown recurrence fields are still refused"
      );
    });

    await runStep("Schedule CSV accepts RU headers, semicolons and quoted titles", () => {
      const parsed = parseScheduleCsv(
        [
          "Дата;Начало;Конец;Название",
          "14.12.2026;09:00;09:45;Алгебра",
          '15.12.2026;10:00;10:45;"Физика, лабораторная"',
        ].join("\r\n")
      );
      assert.equal(parsed.errors.length, 0);
      assert.equal(parsed.rows.length, 2);
      assert.equal(parsed.rows[0].title, "Алгебра");
      assert.equal(parsed.rows[0].date, "2026-12-14");
      assert.equal(parsed.rows[1].title, "Физика, лабораторная");
      assert.ok(new Date(parsed.rows[0].ends_at) > new Date(parsed.rows[0].starts_at));

      const bad = parseScheduleCsv(
        ["date,start,end,title", "2026-12-14,10:00,09:00,Опоздание", "not-a-date,09:00,10:00,X"].join("\n")
      );
      assert.equal(bad.rows.length, 0);
      assert.equal(bad.errors.length, 2);
      assert.match(bad.errors[0], /Строка 2/);

      const tooMany = parseScheduleCsv(
        ["date,start,end,title"]
          .concat(Array.from({ length: MAX_CSV_ROWS + 1 }, () => "2026-12-14,09:00,09:45,Урок"))
          .join("\n")
      );
      assert.equal(tooMany.rows.length, 0);
      assert.match(tooMany.errors[0], /300/);
    });

    await runStep("Repository has no AI-studio traces and uses the Workspace brand", () => {
      const root = path.resolve(import.meta.dirname, "..");
      const skipped = new Set(["node_modules", ".git", "dist", "data", "coverage"]);
      const banned = [
        ["ge", "mini"].join(""),
        ["google", "ai", "studio"].join(" "),
      ];
      const extensions = new Set([
        ".ts",
        ".tsx",
        ".js",
        ".json",
        ".md",
        ".html",
        ".css",
        ".sh",
        ".example",
        ".yml",
        ".yaml",
        "",
      ]);

      const walk = (dir: string): string[] => {
        const found: string[] = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (skipped.has(entry.name)) continue;
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            found.push(...walk(fullPath));
          } else if (extensions.has(path.extname(entry.name)) || entry.name === ".env.example") {
            found.push(fullPath);
          }
        }
        return found;
      };

      for (const file of walk(root)) {
        const content = fs.readFileSync(file, "utf8").toLowerCase();
        for (const needle of banned) {
          assert.equal(
            content.includes(needle),
            false,
            `${path.relative(root, file)} still contains an AI-studio trace`
          );
        }
      }

      // A real site icon must be linked and shipped, otherwise browsers fall
      // back to the generic globe/document placeholder.
      const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
      for (const iconHref of [
        "favicon.svg",
        "favicon-32x32.png",
        "favicon.ico",
        "apple-touch-icon.png",
      ]) {
        assert.ok(indexHtml.includes(iconHref), `index.html must link ${iconHref}`);
        const iconPath = path.join(root, "public", iconHref);
        assert.ok(fs.existsSync(iconPath), `public/${iconHref} must exist`);
        assert.ok(fs.statSync(iconPath).size > 100, `public/${iconHref} must not be empty`);
      }
      const faviconSvg = fs.readFileSync(path.join(root, "public", "favicon.svg"), "utf8");
      assert.ok(faviconSvg.includes("<svg") && faviconSvg.includes("#18181b"));
      assert.equal(
        fs.readFileSync(path.join(root, "public", "favicon-32x32.png")).subarray(1, 4).toString(),
        "PNG"
      );
      assert.deepEqual(
        [...fs.readFileSync(path.join(root, "public", "favicon.ico")).subarray(0, 4)],
        [0, 0, 1, 0]
      );

      assert.equal(translationDict.ru.app_title, "Рабочее пространство");
      assert.equal(translationDict.en.app_title, "Workspace");
      for (const lang of ["ru", "en"] as const) {
        assert.equal(translationDict[lang].footer_text.includes("Школьный календарь"), false);
        const copy = Object.values(translationDict[lang]).join(" ").toLowerCase();
        // "Контрольная" is the requested event-type label, so it is the one
        // school-specific word allowed in the UI copy; the rest stay banned to
        // keep the product's generic Workspace branding.
        for (const schoolWord of ["школ", "ученик", "учебн", "олимпиад", "school", "student", "classroom"]) {
          assert.equal(
            copy.includes(schoolWord),
            false,
            `${lang} UI copy still contains school-specific wording: ${schoolWord}`
          );
        }
      }
    });

    await runStep("PWA manifest and service worker deliver sound notifications", () => {
      const root = path.resolve(import.meta.dirname, "..");
      const manifest = JSON.parse(
        fs.readFileSync(path.join(root, "public", "manifest.webmanifest"), "utf8")
      ) as { icons: Array<{ sizes: string; src: string }>; display: string };
      assert.equal(manifest.display, "standalone");
      const sizes = manifest.icons.map((icon) => icon.sizes);
      assert.ok(sizes.includes("192x192"));
      assert.ok(sizes.includes("512x512"));
      for (const icon of manifest.icons) {
        assert.equal(fs.existsSync(path.join(root, "public", icon.src.replace(/^\//, ""))), true);
      }

      const sw = fs.readFileSync(path.join(root, "public", "sw.js"), "utf8");
      assert.ok(sw.includes("showNotification"));
      assert.ok(sw.includes("silent: false"), "notifications must not be muted by policy");
      assert.ok(sw.includes("notificationclick"));
      assert.ok(sw.includes("push-notification"));
      assert.ok(sw.includes("postMessage"));

      const index = fs.readFileSync(path.join(root, "index.html"), "utf8");
      assert.ok(index.includes('rel="manifest"'));
      assert.ok(index.includes("apple-mobile-web-app-capable"));

      const windowUi = fs.readFileSync(
        path.join(root, "src", "components", "NotificationWindow.tsx"),
        "utf8"
      );
      for (const capability of ["startDrag", "resize", "toggleMinimized", "hide"]) {
        assert.ok(windowUi.includes(capability), `notification window must support ${capability}`);
      }

      const reactions = fs.readFileSync(
        path.join(root, "src", "components", "chat", "ReactionBar.tsx"),
        "utf8"
      );
      assert.equal(
        (reactions.match(/code: "/g) || []).length,
        6,
        "exactly six reactions are exposed for now"
      );
    });

    await runStep("All seven languages ship complete, distinct dictionaries", async () => {
      const referenceKeys = Object.keys(translationDict.ru).sort();
      assert.equal(referenceKeys.length, 721);

      for (const code of LANGUAGE_CODES) {
        const dict = translationDict[code];
        assert.deepEqual(Object.keys(dict).sort(), referenceKeys, `${code} key set must match ru`);
        for (const key of referenceKeys) {
          assert.equal(
            typeof (dict as unknown as Record<string, string>)[key],
            "string",
            `${code}.${key} must be a string`
          );
          assert.ok(
            (dict as unknown as Record<string, string>)[key].trim().length > 0,
            `${code}.${key} must not be empty`
          );
        }
      }

      // Placeholder dictionaries are rejected: core copy must actually be translated.
      for (const code of ["ko", "ja", "zh", "fr", "ar"] as const) {
        assert.notEqual(translationDict[code].app_title, translationDict.en.app_title, code);
        assert.notEqual(
          translationDict[code].chat_placeholder,
          translationDict.en.chat_placeholder,
          code
        );
        assert.notEqual(translationDict[code].choose_language, translationDict.en.choose_language, code);
        const identical = referenceKeys.filter(
          (key) =>
            (translationDict[code] as unknown as Record<string, string>)[key] ===
            (translationDict.en as unknown as Record<string, string>)[key]
        );
        assert.ok(
          identical.length < 12,
          `${code} still looks like an English placeholder (${identical.length} identical strings)`
        );
      }

      assert.deepEqual(
        LANGUAGE_OPTIONS.map((option) => option.code),
        ["ru", "en", "ko", "ja", "zh", "fr", "ar"]
      );
      assert.deepEqual(
        LANGUAGE_OPTIONS.map((option) => option.native),
        ["Русский", "English", "한국어", "日本語", "中文", "Français", "العربية"]
      );
      assert.equal(localeFor("ru"), "ru-RU");
      assert.equal(localeFor("ar"), "ar-EG");
      assert.equal(isRtlLanguage("ar"), true);
      assert.equal(isRtlLanguage("fr"), false);

      assert.equal(resolveLanguage("ko", ["en-US"]), "ko");
      assert.equal(resolveLanguage(null, ["fr-CA", "en-US"]), "fr");
      assert.equal(resolveLanguage("nope", ["ja-JP"]), "ja");
      assert.equal(resolveLanguage(null, ["unknown"]), "ru");
      assert.equal(resolveLanguage(undefined, []), "ru");
    });

    await runStep("Analog clock geometry maps pointer positions to hands", async () => {
      const center = { x: 100, y: 100 };
      assert.equal(pointToClockAngle({ x: 100, y: 0 }, center), 0);
      assert.equal(pointToClockAngle({ x: 200, y: 100 }, center), 90);
      assert.equal(pointToClockAngle({ x: 100, y: 200 }, center), 180);
      assert.equal(pointToClockAngle({ x: 0, y: 100 }, center), 270);
      assert.equal(pointToClockAngle({ x: 100, y: 10 }, center), 0);

      assert.equal(angleToHour12(0), 12);
      assert.equal(angleToHour12(29), 1);
      assert.equal(angleToHour12(90), 3);
      assert.equal(angleToHour12(359), 12);
      assert.equal(angleToMinute(0), 0);
      assert.equal(angleToMinute(90), 15);
      assert.equal(angleToMinute(359), 0);

      assert.equal(hour12ForHour(0), 12);
      assert.equal(hour12ForHour(13), 1);
      assert.equal(periodForHour(11), "AM");
      assert.equal(periodForHour(12), "PM");
      assert.equal(hourFrom12(12, "AM"), 0);
      assert.equal(hourFrom12(12, "PM"), 12);
      assert.equal(hourFrom12(3, "PM"), 15);
      assert.equal(hourToAngle(3, 30), 105);
      assert.equal(minuteToAngle(30), 180);
      assert.equal(formatClockTime(7, 5), "07:05");

      assert.equal(angleToHour24(0), 0);
      assert.equal(angleToHour24(15), 1);
      assert.equal(angleToHour24(90), 6);
      assert.equal(angleToHour24(359), 0);
      assert.equal(hourToAngle24(18, 30), 277.5);
      assert.equal(hourToAngle24(0, 0), 0);
    });

    console.log("\n2. Health, Security Headers, JSON 404 & Auth Config");

    await runStep("Health endpoints & security headers", async () => {
      const h = await apiRequest(srv.baseUrl, "GET", "/api/health");
      assert.equal(h.status, 200);
      assert.equal(h.data.status, "healthy");
      assert.equal(h.res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(h.res.headers.get("x-frame-options"), "SAMEORIGIN");
      assert.equal(h.res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.equal(h.res.headers.get("x-powered-by"), null);
      assert.equal(h.res.headers.get("cross-origin-opener-policy"), "same-origin");
      assert.equal(h.res.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.equal(h.res.headers.get("x-permitted-cross-domain-policies"), "none");
      assert.match(h.res.headers.get("content-security-policy") || "", /frame-ancestors 'self'/);
      assert.equal(h.res.headers.get("cache-control"), "no-store, max-age=0");

      const hdb = await apiRequest(srv.baseUrl, "GET", "/api/health/db");
      assert.equal(hdb.status, 200);
      assert.equal(hdb.data.connection, "ok");

      // RFC 9116 contact file is served explicitly, not as the SPA fallback.
      for (const securityPath of ["/security.txt", "/.well-known/security.txt"]) {
        const sec = await apiRequest(srv.baseUrl, "GET", securityPath);
        assert.equal(sec.status, 200, securityPath);
        assert.match(String(sec.data), /^Contact: https:\/\//m, securityPath);
        assert.match(String(sec.data), /^Expires: /m, securityPath);
        assert.match(String(sec.data), /^Preferred-Languages: /m, securityPath);
        assert.match(sec.res.headers.get("content-type") || "", /text\/plain/, securityPath);
        assert.equal(sec.res.headers.get("cache-control"), "public, max-age=3600");
      }

      const cfg = await apiRequest(srv.baseUrl, "GET", "/api/auth/config");
      assert.equal(cfg.status, 200);
      assert.equal(typeof cfg.data.smtp_configured, "boolean");

      // No CORS reflection: cross-origin reads and preflights are rejected.
      const evilRead = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        headers: { Origin: "https://evil-attacker.example" },
      });
      assert.equal(evilRead.status, 403);
      assert.equal(evilRead.data.code, "CORS_REJECTED");
      assert.equal(evilRead.res.headers.get("access-control-allow-origin"), null);

      const caseBypass = await apiRequest(srv.baseUrl, "POST", "/API/auth/login", {
        headers: { Origin: "https://evil-attacker.example" },
        body: { username: "ownerteacher", password: "CorrectHorseBattery42!" },
      });
      assert.equal(caseBypass.status, 403);
      assert.equal(caseBypass.data.code, "CORS_REJECTED");

      // The legacy `/push` alias is the same cookie-authenticated API surface as
      // `/api/push`; it must not be reachable from another origin either.
      const evilPush = await apiRequest(srv.baseUrl, "GET", "/push/public-key", {
        headers: { Origin: "https://evil-attacker.example" },
      });
      assert.equal(evilPush.status, 403);
      assert.equal(evilPush.data.code, "CORS_REJECTED");
      assert.equal(isApiPath("/PUSH/subscribe"), true);
      assert.equal(isRateLimitedApiPath("/ics/token.ics"), true);
      assert.equal(isLargeJsonUploadPath("/API/Classrooms/cr_1/Chat/Messages/"), true);
      assert.equal(isLargeJsonUploadPath("/classrooms/cr_1/schedule"), true);
      assert.equal(isLargeJsonUploadPath("/classrooms/cr_1/schedule/2026-01-01"), false);

      const evilPreflight = await apiRequest(srv.baseUrl, "OPTIONS", "/api/auth/me", {
        headers: {
          Origin: "https://evil-attacker.example",
          "Access-Control-Request-Method": "GET",
        },
      });
      assert.equal(evilPreflight.status, 403);
      assert.equal(evilPreflight.data.code, "CORS_REJECTED");
      assert.equal(evilPreflight.res.headers.get("access-control-allow-origin"), null);

      const sameOriginPreflight = await apiRequest(srv.baseUrl, "OPTIONS", "/api/auth/me", {
        headers: { Origin: srv.baseUrl, "Access-Control-Request-Method": "GET" },
      });
      assert.equal(sameOriginPreflight.status, 204);
      assert.equal(sameOriginPreflight.res.headers.get("access-control-allow-origin"), null);

      // The production static guard must hide server code, maps and dotfiles.
      for (const blockedPath of [
        "/server.cjs",
        "/SERVER.CJS",
        "/server.cjs.map",
        "/assets/../server.cjs",
        "/..%2Fserver.cjs",
        "/.env",
        "/config.json",
        "/package.json",
        "/assets/index.js.map",
      ]) {
        assert.equal(isSensitiveStaticPath(blockedPath), true, blockedPath);
      }
      for (const publicPath of ["/", "/assets/index.js", "/favicon.svg", "/index.html"]) {
        assert.equal(isSensitiveStaticPath(publicPath), false, publicPath);
      }
      const rootIndex = fs.readFileSync(
        path.resolve(import.meta.dirname, "..", "index.html"),
        "utf8"
      );
      assert.equal(/\son[a-z]+\s*=/.test(rootIndex), false, "index.html must not use inline handlers");
      assert.equal(rootIndex.includes('id="google-fonts"'), true);

      const packageJson = JSON.parse(
        fs.readFileSync(path.resolve(import.meta.dirname, "..", "package.json"), "utf8")
      ) as { scripts: Record<string, string> };
      assert.equal(
        packageJson.scripts.build.includes("--sourcemap"),
        false,
        "production server bundle must not ship a source map"
      );
    });

    await runStep("Unknown /api/* path returns JSON 404 (not HTML)", async () => {
      const notFound = await apiRequest(srv.baseUrl, "GET", "/api/does-not-exist");
      assert.equal(notFound.status, 404);
      assert.equal(notFound.data.code, "NOT_FOUND");
    });

    console.log("\n3. Authentication, Cookie Hardening, CSRF & Uniqueness");

    const ownerJar = new CookieJar();
    const adminJar = new CookieJar();
    const memberJar = new CookieJar();
    const outsiderJar = new CookieJar();

    let ownerId = "";
    let memberUserId = "";

    await runStep("New-password policy (10..128 chars, weak passwords rejected)", async () => {
      const shortRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "shortpwd", password: "123" },
      });
      assert.equal(shortRes.status, 400);
      assert.equal(shortRes.data.code, "PASSWORD_TOO_SHORT");

      const longRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "longpwd", password: "a".repeat(129) },
      });
      assert.equal(longRes.status, 400);
      assert.equal(longRes.data.code, "PASSWORD_TOO_LONG");

      for (const [username, password] of [
        ["weak_common", "password123"],
        ["weak_sequence", "qwertyuiop"],
        ["weak_digits", "1234567890"],
        ["weak_repeat", "aaaaaaaaaa"],
      ]) {
        const weakRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: { username, password },
        });
        assert.equal(weakRes.status, 400, `${password} must be rejected`);
        assert.equal(weakRes.data.code, "PASSWORD_TOO_WEAK");
        assert.match(String(weakRes.data.detail || ""), /простой|просто/i);
      }
    });

    await runStep("Registration & case-insensitive username/email uniqueness", async () => {
      const r1 = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "OwnerTeacher", password: "CorrectHorseBattery42!", email: "Owner@School.RU" },
      });
      assert.equal(r1.status, 201);
      ownerId = r1.data.id;

      // Case-insensitive username duplicate
      const dupUser = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "ownerteacher", password: "CorrectHorseBattery42!" },
      });
      assert.equal(dupUser.status, 400);
      assert.equal(dupUser.data.code, "USERNAME_TAKEN");

      // Case-insensitive email duplicate
      const dupEmail = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "different_user", password: "CorrectHorseBattery42!", email: "owner@school.ru" },
      });
      assert.equal(dupEmail.status, 400);
      assert.equal(dupEmail.data.code, "EMAIL_TAKEN");

      // The address is not trusted on sight: until its owner opens the letter it
      // waits in `pending_email`, stored in the canonical lower case.
      const pending = srv.db
        .prepare("SELECT email, email_verified_at, pending_email FROM users WHERE id = ?")
        .get(ownerId) as {
        email: string | null;
        email_verified_at: string | null;
        pending_email: string | null;
      };
      assert.equal(pending.email, null, "an unconfirmed address is not the recovery address yet");
      assert.equal(pending.email_verified_at, null);
      assert.equal(pending.pending_email, "owner@school.ru");
      assert.equal(r1.data.email, undefined);
      assert.equal(r1.data.pending_email, "owner@school.ru");
      assert.equal(r1.data.email_verified, false);
      assert.equal(r1.data.email_verification_sent, true);

      // One click on the link from that letter confirms the address.
      const ownerLetter = latestEmailCode("owner@school.ru");
      assert.ok(ownerLetter, "registration requests a confirmation letter");
      assert.match(ownerLetter!.code, /^\d{6}$/);
      assert.match(ownerLetter!.link, /\?verify_email=[a-f0-9]{64}$/);
      const confirmedByLink = await confirmAddressByLink("owner@school.ru");
      assert.equal(confirmedByLink.status, 200);
      assert.equal(confirmedByLink.data.email, "owner@school.ru");

      const confirmedRow = srv.db
        .prepare("SELECT email, email_verified_at, pending_email FROM users WHERE id = ?")
        .get(ownerId) as {
        email: string | null;
        email_verified_at: string | null;
        pending_email: string | null;
      };
      assert.equal(confirmedRow.email, "owner@school.ru", "confirmed address is canonical");
      assert.ok(confirmedRow.email_verified_at);
      assert.equal(confirmedRow.pending_email, null);

      // The same link cannot be replayed.
      const replayedLink = await confirmAddressByLink("owner@school.ru");
      assert.equal(replayedLink.status, 400);
      assert.equal(replayedLink.data.code, "INVALID_EMAIL_CODE");

      const r2 = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "class_admin", password: "CorrectHorseBattery42!", email: "admin@school.ru" },
      });
      assert.equal(r2.status, 201);
      // Password recovery tests below need a confirmed address on this account.
      assert.equal((await confirmAddressByLink("admin@school.ru")).status, 200);

      const r3 = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "student_one", password: "CorrectHorseBattery42!" },
      });
      assert.equal(r3.status, 201);
      memberUserId = r3.data.id;

      const r4 = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "outsider_student", password: "CorrectHorseBattery42!" },
      });
      assert.equal(r4.status, 201);
    });

    await runStep(
      "Login sets HttpOnly SameSite=Strict cookie, never leaks session_token, rejects X-Session-Token",
      async () => {
        const loginHttp = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
          jar: ownerJar,
          body: { username: "ownerteacher", password: "CorrectHorseBattery42!" }, // case-insensitive login
        });
        assert.equal(loginHttp.status, 200);
        assert.equal(loginHttp.data.id, ownerId);
        assert.equal("session_token" in loginHttp.data, false);

        const setCookie = ownerJar.lastSetCookieHeaders.join("; ");
        assert.ok(setCookie.includes("HttpOnly"));
        assert.ok(setCookie.includes("SameSite=Strict"));
        assert.equal(setCookie.includes("SameSite=None"), false);
        assert.equal(setCookie.includes("Secure"), false);

        const sessionCookieVal = ownerJar.get("session_id");
        assert.ok(sessionCookieVal && sessionCookieVal.startsWith("sess_"));

        // The raw cookie token must never be stored in SQLite.
        const storedSession = srv.db
          .prepare("SELECT session_id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
          .get(ownerId) as { session_id: string } | undefined;
        assert.ok(storedSession);
        assert.notEqual(storedSession.session_id, sessionCookieVal);
        assert.ok(storedSession.session_id.startsWith("sha256$"));

        // Sessions created before token hashing are upgraded on first use.
        const legacyToken = "sess_legacy_session_token_for_upgrade_test";
        const future = new Date(Date.now() + 60_000).toISOString();
        srv.db
          .prepare(
            "INSERT INTO sessions (id, session_id, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)"
          )
          .run("sid_legacy_upgrade", legacyToken, ownerId, new Date().toISOString(), future);
        const legacyMe = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
          headers: { Cookie: `session_id=${legacyToken}` },
        });
        assert.equal(legacyMe.status, 200);
        const upgraded = srv.db
          .prepare("SELECT session_id FROM sessions WHERE id = ?")
          .get("sid_legacy_upgrade") as { session_id: string };
        assert.notEqual(upgraded.session_id, legacyToken);
        assert.ok(upgraded.session_id.startsWith("sha256$"));

        // Verify X-Session-Token header is NOT accepted without cookie
        const headerOnly = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
          headers: { "X-Session-Token": sessionCookieVal },
        });
        assert.equal(headerOnly.status, 401);

        // Verify HTTPS behind proxy adds Secure while preserving SameSite=Strict
        const httpsJar = new CookieJar();
        const loginHttps = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
          jar: httpsJar,
          headers: { "X-Forwarded-Proto": "https" },
          body: { username: "class_admin", password: "CorrectHorseBattery42!" },
        });
        assert.equal(loginHttps.status, 200);
        const httpsCookie = httpsJar.lastSetCookieHeaders.join("; ");
        assert.ok(httpsCookie.includes("HttpOnly"));
        assert.ok(httpsCookie.includes("SameSite=Strict"));
        assert.ok(httpsCookie.includes("Secure"));

        // Normal logins for other accounts
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
              jar: adminJar,
              body: { username: "class_admin", password: "CorrectHorseBattery42!" },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
              jar: memberJar,
              body: { username: "student_one", password: "CorrectHorseBattery42!" },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
              jar: outsiderJar,
              body: { username: "outsider_student", password: "CorrectHorseBattery42!" },
            })
          ).status,
          200
        );
      }
    );

    await runStep("Successful login upgrades an old 100k hash without changing the password", async () => {
      const legacyPassword = "123456";
      const salt = crypto.randomBytes(16).toString("hex");
      const digest = crypto
        .pbkdf2Sync(legacyPassword, salt, 100_000, 64, "sha256")
        .toString("hex");
      const legacyHash = `pbkdf2_sha256$100000$${salt}$${digest}`;
      srv.db
        .prepare(
          "INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run(
          "usr_legacy_password",
          "legacy_password_user",
          null,
          legacyHash,
          new Date().toISOString()
        );

      const login = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        body: { username: "legacy_password_user", password: legacyPassword },
      });
      assert.equal(login.status, 200, "old short password must still be accepted");

      const stored = srv.db
        .prepare("SELECT password_hash FROM users WHERE id = ?")
        .get("usr_legacy_password") as { password_hash: string };
      assert.ok(
        stored.password_hash.startsWith(
          `pbkdf2_sha256$${PASSWORD_HASH_ITERATIONS}$`
        ),
        "the old hash is replaced with current work-factor parameters"
      );
      assert.equal(passwordHashNeedsRehash(stored.password_hash), false);
      assert.equal(await verifyPassword(legacyPassword, stored.password_hash), true);

      const secondLogin = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        body: { username: "legacy_password_user", password: legacyPassword },
      });
      assert.equal(secondLogin.status, 200, "the same password keeps working after rehash");
    });

    await runStep("Same-origin policy blocks cross-origin reads, preflights and mutations", async () => {
      const evilRes = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: ownerJar,
        headers: { Origin: "https://evil-attacker.example" },
        body: { name: "Hijacked Class" },
      });
      assert.equal(evilRes.status, 403);
      assert.equal(evilRes.data.code, "CORS_REJECTED");

      const evilReferer = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: ownerJar,
        headers: { Referer: "https://evil-attacker.example/csrf.html" },
        body: { name: "Hijacked Class 2" },
      });
      assert.equal(evilReferer.status, 403);
      assert.equal(evilReferer.data.code, "CSRF_REJECTED");
    });

    await runStep("Logout revokes server-side session", async () => {
      const tempJar = new CookieJar();
      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: tempJar,
        body: { username: "student_one", password: "CorrectHorseBattery42!" },
      });
      const stolenCookie = tempJar.header();
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: tempJar })).status,
        200
      );

      const out = await apiRequest(srv.baseUrl, "POST", "/api/auth/logout", { jar: tempJar });
      assert.equal(out.status, 200);

      // Even replaying the old cookie header must fail
      const replay = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        headers: { Cookie: stolenCookie },
      });
      assert.equal(replay.status, 401);
    });

    console.log("\n4. Classrooms, Partial PATCH, Closure, Capacity & Full RBAC Matrix");

    let classroomId = "";
    let subgroupId = "";
    let inviteCode = "";
    let adminMembershipId = "";
    let memberMembershipId = "";
    let ownerMembershipId = "";
    let ownerNoteId = "";
    let memberDateId = "";
    let adminEventId = "";

    await runStep("A session with an unparsable expiry is rejected, not trusted", async () => {
      // Legacy rows migrated from calendar_db.json may carry a non-ISO date.
      // `NaN < Date.now()` is false, so the old comparison treated such a row
      // as an immortal session.
      const token = "sess_" + crypto.randomBytes(32).toString("hex");
      srv.db
        .prepare(
          "INSERT INTO sessions (id, session_id, user_id, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)"
        )
        .run("sid_bad_expiry", hashSessionToken(token), ownerId, new Date().toISOString(), "not-a-date");
      const res = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        headers: { Cookie: `session_id=${token}` },
      });
      assert.equal(res.status, 401);
      assert.equal(res.data.code, "SESSION_EXPIRED");
      srv.db.prepare("DELETE FROM sessions WHERE id = ?").run("sid_bad_expiry");
    });

    await runStep("Hostile JSON and SQL-shaped input is rejected without leaks", async () => {
    const probeJar = new CookieJar();
    const reg = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
      jar: probeJar,
      body: { username: "hostile_probe", password: "CorrectHorseBattery42!" },
    });
    assert.equal(reg.status, 201);
    const group = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
      jar: probeJar,
      body: { name: "Hostile probe group" },
    });
    assert.equal(group.status, 201);
    const classroomId = group.data.id as string;

    // Prototype pollution must never reach Object.prototype, whatever the parser does.
    const polluted = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"__proto__":{"polluted":true},"username":"hostile_probe","password":"nope"}',
    });
    assert.ok(
      polluted.status === 400 || polluted.status === 401,
      `polluted login answered ${polluted.status}`
    );
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const ctorPollution = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
      jar: probeJar,
      body: { name: "x", constructor: { prototype: { polluted: true } } },
    });
    assert.equal(ctorPollution.status, 400, "unknown fields are rejected");
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    // Wrong types are validation errors, never crashes.
    const badName = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
      jar: probeJar,
      body: { name: { $ne: null } },
    });
    assert.equal(badName.status, 400);

    // SQL-shaped identifiers are bound as parameters, so they just do not match.
    const injectedId = await apiRequest(
      srv.baseUrl,
      "GET",
      `/api/classrooms/${encodeURIComponent("cr_x' OR '1'='1")}/events`,
      { jar: probeJar }
    );
    assert.ok(
      injectedId.status >= 400 && injectedId.status < 500,
      `injected classroom id answered ${injectedId.status}`
    );
    assert.equal(injectedId.data.code === "INTERNAL_ERROR", false);
    assert.equal(/sqlite|sql syntax/i.test(JSON.stringify(injectedId.data)), false);

    const injectedSearch = await apiRequest(
      srv.baseUrl,
      "GET",
      `/api/classrooms?search=${encodeURIComponent("' OR 1=1 --")}`,
      { jar: probeJar }
    );
    assert.equal(injectedSearch.status, 200);
    assert.ok(Array.isArray(injectedSearch.data));
    assert.equal(
      (injectedSearch.data as Array<{ id: string }>).every((room) => room.id === classroomId),
      true,
      "search must not widen the result set"
    );
  });

  await runStep("Classroom creation, non-member isolation & invite joining", async () => {
      const createRes = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: ownerJar,
        headers: { Origin: srv.baseUrl },
        body: { name: "10 «А» Физика", description: "Основное расписание" },
      });
      assert.equal(createRes.status, 201);
      classroomId = createRes.data.id;
      inviteCode = createRes.data.invite_code;
      assert.equal(createRes.data.user_role, "owner");
      assert.equal(createRes.data.member_count, 1);
      assert.equal(inviteCode.length, 6);

      // Non-member cannot read classroom or events
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}`, { jar: memberJar }))
          .status,
        403
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events`, {
            jar: memberJar,
          })
        ).status,
        403
      );

      // Unknown classroom -> 404
      const missingCr = await apiRequest(srv.baseUrl, "GET", "/api/classrooms/cr_nonexistent", {
        jar: ownerJar,
      });
      assert.equal(missingCr.status, 404);
      assert.equal(missingCr.data.code, "CLASSROOM_NOT_FOUND");

      // Invalid invite code -> 404
      const badJoin = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: memberJar,
        body: { invite_code: "ZZZZZZ" },
      });
      assert.equal(badJoin.status, 404);
      assert.equal(badJoin.data.code, "CLASSROOM_NOT_FOUND");

      // Join using lowercase invite code
      const joinOk = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: memberJar,
        body: { invite_code: inviteCode.toLowerCase() },
      });
      assert.equal(joinOk.status, 200);
      assert.equal(joinOk.data.user_role, "member");
      assert.equal(joinOk.data.member_count, 2);
    });

    await runStep("Partial PATCH for is_closed & max_members enforces join/add limits", async () => {
      // Partial PATCH: only is_closed = true must preserve name & description
      const closeRes = await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
        jar: ownerJar,
        body: { is_closed: true },
      });
      assert.equal(closeRes.status, 200);
      assert.equal(closeRes.data.is_closed, true);
      assert.equal(closeRes.data.name, "10 «А» Физика");
      assert.equal(closeRes.data.description, "Основное расписание");

      // Outsider blocked while closed
      const joinClosed = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: outsiderJar,
        body: { invite_code: inviteCode },
      });
      assert.equal(joinClosed.status, 403);
      assert.equal(joinClosed.data.code, "CLASSROOM_CLOSED");

      // Open classroom but set max_members = 2 (already 2 members enrolled)
      const capRes = await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
        jar: ownerJar,
        body: { is_closed: false, max_members: 2 },
      });
      assert.equal(capRes.status, 200);
      assert.equal(capRes.data.max_members, 2);

      // Outsider blocked by capacity limit on invite join
      const joinFull = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: outsiderJar,
        body: { invite_code: inviteCode },
      });
      assert.equal(joinFull.status, 403);
      assert.equal(joinFull.data.code, "CLASSROOM_FULL");
      assert.equal(joinFull.data.max_members, 2);

      // Manual add by owner also blocked by capacity limit
      const addFull = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/members`,
        {
          jar: ownerJar,
          body: { username: "class_admin", role: "admin" },
        }
      );
      assert.equal(addFull.status, 403);
      assert.equal(addFull.data.code, "CLASSROOM_FULL");

      // Remove capacity limit (0 = unlimited)
      const uncapRes = await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
        jar: ownerJar,
        body: { max_members: 0 },
      });
      assert.equal(uncapRes.status, 200);
      assert.equal(uncapRes.data.max_members, 0);
    });

    await runStep("RBAC hierarchy: owner vs admin vs member & self-leave", async () => {
      // Owner adds class_admin as admin
      const addAdmin = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/members`,
        {
          jar: ownerJar,
          body: { username: "class_admin", role: "admin" },
        }
      );
      assert.equal(addAdmin.status, 201);
      adminMembershipId = addAdmin.data.id;

      // List members to collect IDs
      const listMem = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/members`,
        { jar: ownerJar }
      );
      assert.equal(listMem.status, 200);
      assert.equal(listMem.data.length, 3);
      ownerMembershipId = listMem.data.find((m: any) => m.user_id === ownerId).id;
      memberMembershipId = listMem.data.find((m: any) => m.user_id === memberUserId).id;

      // Member CANNOT create event or change settings
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
            jar: memberJar,
            body: {
              title: "Unauthorized",
              starts_at: "2026-12-01T10:00:00.000Z",
              ends_at: "2026-12-01T11:00:00.000Z",
            },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
            jar: memberJar,
            body: { name: "Hacked" },
          })
        ).status,
        403
      );

      // Admin CANNOT update classroom settings, delete classroom, promote roles, or add admin
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
            jar: adminJar,
            body: { name: "Admin Rename" },
          })
        ).status,
        403
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "DELETE", `/api/classrooms/${classroomId}`, {
            jar: adminJar,
          })
        ).status,
        403
      );
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "PATCH",
            `/api/classrooms/${classroomId}/members/${memberMembershipId}`,
            { jar: adminJar, body: { role: "admin" } }
          )
        ).status,
        403
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/members`, {
            jar: adminJar,
            body: { username: "outsider_student", role: "admin" },
          })
        ).status,
        403
      );

      // Admin CAN add a regular member and remove a regular member
      const adminAddMem = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/members`,
        {
          jar: adminJar,
          body: { username: "outsider_student", role: "member" },
        }
      );
      assert.equal(adminAddMem.status, 201);
      const outsiderMemId = adminAddMem.data.id;

      // Admin CANNOT remove owner
      const rmOwner = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/members/${ownerMembershipId}`,
        { jar: adminJar }
      );
      assert.equal(rmOwner.status, 400);
      assert.equal(rmOwner.data.code, "OWNER_IMMUTABLE");

      // Owner CANNOT self-leave either
      const ownerSelfLeave = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/members/${ownerMembershipId}`,
        { jar: ownerJar }
      );
      assert.equal(ownerSelfLeave.status, 400);
      assert.equal(ownerSelfLeave.data.code, "OWNER_IMMUTABLE");

      // Admin CAN remove regular member (outsider)
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/members/${outsiderMemId}`,
            { jar: adminJar }
          )
        ).status,
        200
      );

      // Member CAN self-leave, then loses access
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/members/${memberMembershipId}`,
            { jar: memberJar }
          )
        ).status,
        200
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}`, { jar: memberJar }))
          .status,
        403
      );

      // Owner can demote admin -> member, and demoted admin loses event write access
      const demoteRes = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${adminMembershipId}`,
        { jar: ownerJar, body: { role: "member" } }
      );
      assert.equal(demoteRes.status, 200);
      assert.equal(demoteRes.data.role, "member");

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
            jar: adminJar,
            body: {
              title: "After Demotion",
              starts_at: "2026-12-01T10:00:00.000Z",
              ends_at: "2026-12-01T11:00:00.000Z",
            },
          })
        ).status,
        403
      );

      // Promote back to admin for event tests
      const promoteRes = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${adminMembershipId}`,
        { jar: ownerJar, body: { role: "admin" } }
      );
      assert.equal(promoteRes.status, 200);
      assert.equal(promoteRes.data.role, "admin");
    });

    console.log("\n5. Events CRUD, SQL Sorting, Partial PATCH, Date Filtering & 404 Checks");

    let ev1Id = "";
    let ev2Id = "";

    await runStep("Private member notes stay with their author", async () => {
      const notesOwnerJar = new CookieJar();
      const notesPeerJar = new CookieJar();
      const notesOutsiderJar = new CookieJar();

      const notesOwner = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: notesOwnerJar,
        body: { username: "notes_owner", password: "CorrectHorseBattery42!" },
      });
      assert.equal(notesOwner.status, 201);
      const notesPeer = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: notesPeerJar,
        body: { username: "notes_peer", password: "CorrectHorseBattery42!" },
      });
      assert.equal(notesPeer.status, 201);
      const notesOutsider = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: notesOutsiderJar,
        body: { username: "notes_outsider", password: "CorrectHorseBattery42!" },
      });
      assert.equal(notesOutsider.status, 201);

      const notesGroup = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: notesOwnerJar,
        body: { name: "Notes group" },
      });
      assert.equal(notesGroup.status, 201);
      const notesClassId = notesGroup.data.id as string;

      const joinedNotes = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: notesPeerJar,
        body: { invite_code: notesGroup.data.invite_code },
      });
      assert.equal(joinedNotes.status, 200);

      const roster = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${notesClassId}/members`, {
        jar: notesOwnerJar,
      });
      assert.equal(roster.status, 200);
      const peerMember = (roster.data as Array<{ id: string; user_id: string; username: string }>).find(
        (member) => member.username === "notes_peer"
      );
      const ownerMember = (roster.data as Array<{ id: string; user_id: string; username: string }>).find(
        (member) => member.username === "notes_owner"
      );
      assert.ok(peerMember && ownerMember, "both members are in the roster");

      // 1. Nothing is stored before the first save.
      const emptyNote = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar }
      );
      assert.equal(emptyNote.status, 200);
      assert.equal(emptyNote.data.note, null);
      assert.equal(emptyNote.data.updated_at, null);

      // 2. The author saves a note and reads exactly that text back.
      const savedNote = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: "  Сидит у окна, помогает с олимпиадами  " } }
      );
      assert.equal(savedNote.status, 200);
      assert.equal(savedNote.data.note, "Сидит у окна, помогает с олимпиадами", "note is trimmed");
      assert.ok(savedNote.data.updated_at);

      const readBack = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar }
      );
      assert.equal(readBack.data.note, "Сидит у окна, помогает с олимпиадами");

      // 3. The target of the note sees nothing: his own note about the owner is
      //    a separate row, and the owner's text never leaks into it.
      const peerReadsAboutSelf = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesPeerJar }
      );
      assert.equal(peerReadsAboutSelf.status, 200);
      assert.equal(peerReadsAboutSelf.data.note, null, "a note belongs to its author only");

      const peerWritesAboutOwner = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${ownerMember!.id}/notes`,
        { jar: notesPeerJar, body: { note: "Владелец группы" } }
      );
      assert.equal(peerWritesAboutOwner.status, 200);
      assert.equal(peerWritesAboutOwner.data.note, "Владелец группы");

      const ownerStillSeesOwnNote = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar }
      );
      assert.equal(ownerStillSeesOwnNote.data.note, "Сидит у окна, помогает с олимпиадами");

      const rowsInDb = (
        srv.db.prepare("SELECT COUNT(*) AS c FROM member_notes WHERE classroom_id = ?").get(notesClassId) as {
          c: number;
        }
      ).c;
      assert.equal(rowsInDb, 2, "one row per author and target");

      // 4. Outsiders never reach the classroom at all.
      const outsiderRead = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOutsiderJar }
      );
      assert.ok(
        outsiderRead.status === 403 || outsiderRead.status === 404,
        `outsider got ${outsiderRead.status}`
      );
      assert.equal(
        outsiderRead.data.note,
        undefined,
        "no note text is returned to a non-member"
      );

      // 5. Validation: unknown fields, wrong types and oversized notes.
      const unknownField = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: "ok", visible_to_target: true } }
      );
      assert.equal(unknownField.status, 400);

      const wrongType = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: { text: "нет" } } }
      );
      assert.equal(wrongType.status, 400);

      const tooLong = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: "я".repeat(2001) } }
      );
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.data.code, "NOTE_TOO_LONG");

      // 6. Clearing the field deletes the row; DELETE does the same.
      const cleared = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: "   " } }
      );
      assert.equal(cleared.status, 200);
      assert.equal(cleared.data.note, null);

      await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar, body: { note: "снова" } }
      );
      const removed = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar }
      );
      assert.equal(removed.status, 200);
      assert.equal(removed.data.note, null);
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM member_notes WHERE classroom_id = ?")
            .get(notesClassId) as { c: number }
        ).c,
        1,
        "only the peer's own note about the owner remains"
      );

      // 7. A removed member is no longer a valid target.
      const kick = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}`,
        { jar: notesOwnerJar }
      );
      assert.equal(kick.status, 200);
      const afterKick = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${notesClassId}/members/${peerMember!.id}/notes`,
        { jar: notesOwnerJar }
      );
      assert.equal(afterKick.status, 404);
      assert.equal(afterKick.data.code, "MEMBER_NOT_FOUND");
    });

    await runStep("All-day celebrations repeat every year and keep their dates", async () => {
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: "allday_owner", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);
      const group = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar,
        body: { name: "All-day group" },
      });
      assert.equal(group.status, 201);
      const classId = group.data.id as string;

      const created = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/events`, {
        jar,
        body: {
          title: "День рождения группы",
          description: "Торт и чай",
          starts_at: "2026-03-14T00:00:00.000Z",
          ends_at: "2026-03-15T00:00:00.000Z",
          all_day: true,
          // The browser sends its own zone; an all-day series must stay on the
          // calendar day, so the server pins it to UTC.
          recurrence: { frequency: "yearly", until: "2029-03-14", timezone: "Europe/Tallinn" },
        },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.all_day, true);
      assert.equal(created.data.series_count, 4, "one occurrence per year");
      assert.ok(created.data.series_id);
      const seriesId = created.data.series_id as string;

      const listed = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classId}/events?from=2026-01-01T00:00:00.000Z&to=2030-12-31T00:00:00.000Z`,
        { jar }
      );
      assert.equal(listed.status, 200);
      const occurrences = (listed.data as Array<{ starts_at: string; all_day: boolean; series_id?: string }>)
        .filter((event) => event.series_id === seriesId);
      assert.deepEqual(
        occurrences.map((event) => event.starts_at),
        [
          "2026-03-14T00:00:00.000Z",
          "2027-03-14T00:00:00.000Z",
          "2028-03-14T00:00:00.000Z",
          "2029-03-14T00:00:00.000Z",
        ],
        "every year stays on 14 March at UTC midnight"
      );
      assert.equal(
        occurrences.every((event) => event.all_day === true),
        true,
        "each occurrence of the series is all-day"
      );

      // A timed range with all_day is normalised to whole days, so a client
      // cannot store an all-day event that starts at 15:00.
      const normalised = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/events`, {
        jar,
        body: {
          title: "Праздник",
          starts_at: "2026-05-01T15:00:00.000Z",
          ends_at: "2026-05-01T18:00:00.000Z",
          all_day: true,
        },
      });
      assert.equal(normalised.status, 201);
      assert.equal(normalised.data.starts_at, "2026-05-01T00:00:00.000Z");
      assert.equal(normalised.data.ends_at, "2026-05-02T00:00:00.000Z", "the end is exclusive");
      assert.equal(normalised.data.all_day, true);

      const badFlag = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/events`, {
        jar,
        body: {
          title: "Странный флаг",
          starts_at: "2026-05-02T10:00:00.000Z",
          ends_at: "2026-05-02T11:00:00.000Z",
          all_day: "maybe",
        },
      });
      assert.equal(badFlag.status, 400);
      assert.equal(badFlag.data.code, "INVALID_ALL_DAY");

      const timedEventId = normalised.data.id as string;
      const toTimed = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classId}/events/${timedEventId}`,
        {
          jar,
          body: {
            all_day: false,
            starts_at: "2026-05-01T15:00:00.000Z",
            ends_at: "2026-05-01T18:00:00.000Z",
          },
        }
      );
      assert.equal(toTimed.status, 200);
      assert.equal(toTimed.data.all_day, false);
      assert.equal(toTimed.data.starts_at, "2026-05-01T15:00:00.000Z");

      const backToAllDay = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classId}/events/${timedEventId}`,
        { jar, body: { all_day: true } }
      );
      assert.equal(backToAllDay.status, 200);
      assert.equal(backToAllDay.data.all_day, true);
      assert.equal(backToAllDay.data.starts_at, "2026-05-01T00:00:00.000Z");
      assert.equal(backToAllDay.data.ends_at, "2026-05-02T00:00:00.000Z");

      // The personal calendar is where most people look: the class event must
      // arrive there as an all-day item, not as a timed one at midnight.
      const myCalendar = await apiRequest(
        srv.baseUrl,
        "GET",
        "/api/my/events?from=2026-03-01T00:00:00.000Z&to=2026-04-01T00:00:00.000Z",
        { jar }
      );
      assert.equal(myCalendar.status, 200);
      const item = (myCalendar.data.items as Array<{ id: string; all_day: boolean; kind: string }>).find(
        (entry) => entry.kind === "class" && entry.id === created.data.id
      );
      assert.ok(item, "the series is in the personal calendar");
      assert.equal(item!.all_day, true, "an all-day class event is not shown as a timed one");

      // The exported feed follows the ICS convention: VALUE=DATE without a time.
      const feedCreated = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", { jar });
      assert.equal(feedCreated.status, 201);
      const feed = await apiRequest(srv.baseUrl, "GET", feedCreated.data.path);
      assert.equal(feed.status, 200);
      assert.ok(feed.data.includes("DTSTART;VALUE=DATE:20260314"));
      assert.ok(feed.data.includes("DTEND;VALUE=DATE:20260315"));
      assert.ok(!feed.data.includes("DTSTART:20260314T000000Z"), "no midnight timestamp for all-day");

      // ...and importing that feed back keeps the celebration all-day.
      const reimported = parseIcsCalendar(feed.data as string);
      const importedEvent = reimported.events.find((event) => event.summary.includes("День рождения группы"));
      assert.ok(importedEvent, "the all-day series survives a round trip");
      assert.equal(importedEvent!.allDay, true);
      const reimportedDates = expandIcsEvent(
        importedEvent!,
        Date.parse("2026-01-01T00:00:00Z"),
        Date.parse("2030-12-31T00:00:00Z")
      ).map((occurrence) => occurrence.start.toISOString().slice(0, 10));
      for (const date of reimportedDates) {
        assert.equal(date.slice(5), "03-14", "the imported celebration keeps its day");
      }
    });

    await runStep("Personal celebrations repeat every year on their own day", async () => {
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: "annual_person", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);

      const created = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Годовщина",
          all_day: true,
          starts_at: "2026-06-12T00:00:00.000Z",
          ends_at: "2026-06-13T00:00:00.000Z",
          recurrence: { frequency: "yearly", until: "2030-06-12", timezone: "Europe/Tallinn" },
        },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.series_count, 5, "five years are materialised");
      assert.equal(created.data.all_day, true);
      assert.equal(created.data.starts_at, "2026-06-12T00:00:00.000Z");

      // The calendar list refuses a window wider than 400 days on purpose, so
      // the five years are checked one June at a time.
      const anniversary: Array<{ starts_at: string; all_day: boolean }> = [];
      for (const year of [2026, 2027, 2028, 2029, 2030]) {
        const listed = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/my/events?from=${year}-06-01T00:00:00.000Z&to=${year}-06-30T00:00:00.000Z`,
          { jar }
        );
        assert.equal(listed.status, 200);
        const found = (listed.data.items as Array<{
          kind: string;
          title: string;
          starts_at: string;
          all_day: boolean;
        }>).filter((item) => item.kind === "personal" && item.title === "Годовщина");
        assert.equal(found.length, 1, `the ${year} anniversary is in the list`);
        anniversary.push(...found.map((item) => ({ starts_at: item.starts_at, all_day: item.all_day })));
      }
      assert.deepEqual(
        anniversary.map((item) => item.starts_at),
        [
          "2026-06-12T00:00:00.000Z",
          "2027-06-12T00:00:00.000Z",
          "2028-06-12T00:00:00.000Z",
          "2029-06-12T00:00:00.000Z",
          "2030-06-12T00:00:00.000Z",
        ],
        "the same date every year, all-day"
      );
      assert.ok(
        anniversary.every((item) => item.all_day === true),
        "the occurrences stay all-day"
      );

      // A single timed celebration works too: the clock is kept every year.
      const timed = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Торт в шесть",
          starts_at: "2026-07-01T15:00:00.000Z",
          ends_at: "2026-07-01T16:00:00.000Z",
          recurrence: { frequency: "yearly", until: "2028-07-01", timezone: "UTC" },
        },
      });
      assert.equal(timed.status, 201);
      assert.equal(timed.data.series_count, 3);
      assert.equal(timed.data.all_day, false);

      // Weekly is a timetable idea: a personal note repeats yearly or not at all.
      const weekly = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Каждую неделю",
          starts_at: "2026-08-03T09:00:00.000Z",
          ends_at: "2026-08-03T10:00:00.000Z",
          recurrence: { frequency: "weekly", until: "2026-09-01", timezone: "UTC", weekdays: [1] },
        },
      });
      assert.equal(weekly.status, 400);
      assert.equal(weekly.data.code, "INVALID_RECURRENCE");

      const backwards = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Задним числом",
          starts_at: "2026-09-10T09:00:00.000Z",
          ends_at: "2026-09-10T10:00:00.000Z",
          recurrence: { frequency: "yearly", until: "2026-09-01", timezone: "UTC" },
        },
      });
      assert.equal(backwards.status, 400);

      const unknownField = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Лишнее поле",
          starts_at: "2026-09-11T09:00:00.000Z",
          ends_at: "2026-09-11T10:00:00.000Z",
          recurrence: { frequency: "yearly", until: "2027-09-11", timezone: "UTC", interval: 2 },
        },
      });
      assert.equal(unknownField.status, 400);
      assert.equal(unknownField.data.code, "UNKNOWN_FIELD");

      // The feed exports every materialised occurrence, so a subscription in
      // another calendar shows the celebration once a year.
      const feedCreated = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", { jar });
      assert.equal(feedCreated.status, 201);
      const feed = await apiRequest(srv.baseUrl, "GET", feedCreated.data.path);
      assert.equal(feed.status, 200);
      const feedDates = Array.from(
        (feed.data as string).matchAll(/DTSTART;VALUE=DATE:(\d{8})/g)
      ).map((match) => match[1]);
      for (const year of ["2026", "2027", "2028", "2029", "2030"]) {
        assert.ok(
          feedDates.includes(`${year}0612`),
          `the feed carries the ${year} anniversary`
        );
      }
    });

    await runStep("An imported annual celebration becomes a yearly series", async () => {
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: "annual_import", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);

      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:imported-birthday",
        "DTSTART;VALUE=DATE:20261231",
        "DTEND;VALUE=DATE:20270101",
        "SUMMARY:День рождения друга",
        "RRULE:FREQ=YEARLY",
        "CATEGORIES:Birthday",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");

      const imported = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar,
        body: { ics },
      });
      assert.equal(imported.status, 201);
      assert.ok(
        imported.data.imported >= 5,
        `an annual event imports as a series, got ${imported.data.imported}`
      );
      assert.equal(imported.data.skipped, 0);

      // Importing the very same file again doubles nothing.
      const again = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar,
        body: { ics },
      });
      assert.equal(again.status, 201);
      assert.equal(again.data.imported, 0);
      assert.equal(again.data.skipped, imported.data.imported);

      const nextYears = await apiRequest(
        srv.baseUrl,
        "GET",
        "/api/my/events?from=2030-12-01T00:00:00.000Z&to=2030-12-31T00:00:00.000Z",
        { jar }
      );
      assert.equal(nextYears.status, 200);
      const found = (
        nextYears.data.items as Array<{ title: string; starts_at: string; all_day: boolean }>
      ).filter((item) => item.title === "День рождения друга");
      assert.equal(found.length, 1, "the celebration exists in 2030");
      assert.equal(found[0].starts_at, "2030-12-31T00:00:00.000Z");
      assert.equal(found[0].all_day, true, "the imported celebration stays all-day");

      // Weekly series keep their previous behaviour: one explicit row.
      const weeklyIcs = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:imported-weekly",
        "DTSTART:20270111T090000Z",
        "DTEND:20270111T100000Z",
        "SUMMARY:Еженедельная встреча",
        "RRULE:FREQ=WEEKLY;COUNT=6",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
      const weeklyImport = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar,
        body: { ics: weeklyIcs },
      });
      assert.equal(weeklyImport.status, 201);
      assert.equal(weeklyImport.data.imported, 1, "a weekly import stays one row");
    });

    await runStep("An all-day reminder fires in the morning of the event's own zone", async () => {
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: "zone_owner", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);
      const group = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar,
        body: { name: "Zone group" },
      });
      assert.equal(group.status, 201);

      const tallinn = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${group.data.id}/events`,
        {
          jar,
          body: {
            title: "Праздник в Таллинне",
            starts_at: "2027-03-14T00:00:00.000Z",
            ends_at: "2027-03-15T00:00:00.000Z",
            all_day: true,
            timezone: "Europe/Tallinn",
            reminder_minutes: 1440,
            reminder_channels: ["push"],
          },
        }
      );
      assert.equal(tallinn.status, 201);
      assert.equal(tallinn.data.timezone, "Europe/Tallinn", "the zone is stored and echoed");
      assert.equal(tallinn.data.all_day, true);

      const utc = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${group.data.id}/events`, {
        jar,
        body: {
          title: "Праздник по UTC",
          starts_at: "2027-03-14T00:00:00.000Z",
          ends_at: "2027-03-15T00:00:00.000Z",
          all_day: true,
          reminder_minutes: 1440,
          reminder_channels: ["push"],
        },
      });
      assert.equal(utc.status, 201);
      assert.equal(utc.data.timezone, null, "no zone means UTC");

      const deliveries = (eventId: string) =>
        (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM event_reminder_deliveries WHERE event_id = ?")
            .get(eventId) as { c: number }
        ).c;

      // 08:59 in Tallinn on the day before: nothing is due yet.
      await runDueReminders(srv.db, Date.parse("2027-03-13T06:59:00.000Z"));
      assert.equal(deliveries(tallinn.data.id), 0, "a day early in the morning is too soon");

      // 09:00 in Tallinn (07:00 UTC): the Tallinn reminder fires, the UTC one
      // is still waiting for its own 09:00.
      await runDueReminders(srv.db, Date.parse("2027-03-13T07:00:00.000Z"));
      assert.ok(deliveries(tallinn.data.id) >= 1, "09:00 local delivers");
      assert.equal(deliveries(utc.data.id), 0, "the UTC event keeps waiting for 09:00 UTC");

      await runDueReminders(srv.db, Date.parse("2027-03-13T09:00:00.000Z"));
      assert.ok(deliveries(utc.data.id) >= 1, "the UTC event fires at 09:00 UTC");

      // A timed event ignores the zone entirely.
      const timed = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${group.data.id}/events`, {
        jar,
        body: {
          title: "Созвон",
          starts_at: "2027-03-14T12:00:00.000Z",
          ends_at: "2027-03-14T13:00:00.000Z",
          timezone: "Europe/Tallinn",
          reminder_minutes: 60,
          reminder_channels: ["push"],
        },
      });
      assert.equal(timed.status, 201);
      await runDueReminders(srv.db, Date.parse("2027-03-14T10:59:00.000Z"));
      assert.equal(deliveries(timed.data.id), 0, "11:59 UTC is too early for a 12:00 event");
      await runDueReminders(srv.db, Date.parse("2027-03-14T11:00:00.000Z"));
      assert.ok(deliveries(timed.data.id) >= 1, "a timed reminder uses the event instant");

      const badZone = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${group.data.id}/events`, {
        jar,
        body: {
          title: "Кривой пояс",
          starts_at: "2027-03-14T12:00:00.000Z",
          ends_at: "2027-03-14T13:00:00.000Z",
          timezone: "Not/AZone",
        },
      });
      assert.equal(badZone.status, 400);
      assert.equal(badZone.data.code, "INVALID_TIMEZONE");
    });

    await runStep("A yearly personal series can be deleted in one go", async () => {
      const jar = new CookieJar();
      const outsiderJar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: "series_owner", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);
      const outsider = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: outsiderJar,
        body: { username: "series_outsider", password: "CorrectHorseBattery42!" },
      });
      assert.equal(outsider.status, 201);

      const createSeries = () =>
        apiRequest(srv.baseUrl, "POST", "/api/my/events", {
          jar,
          body: {
            title: "Семейный праздник",
            all_day: true,
            starts_at: "2027-04-18T00:00:00.000Z",
            ends_at: "2027-04-19T00:00:00.000Z",
            timezone: "Europe/Tallinn",
            recurrence: { frequency: "yearly", until: "2030-04-18", timezone: "UTC" },
          },
        });
      const occurrencesIn = async (year: number) => {
        const listed = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/my/events?from=${year}-04-01T00:00:00.000Z&to=${year}-04-30T00:00:00.000Z`,
          { jar }
        );
        assert.equal(listed.status, 200);
        return (
          listed.data.items as Array<{ id: string; series_id?: string | null; kind: string }>
        ).filter((item) => item.kind === "personal" && item.series_id);
      };

      const created = await createSeries();
      assert.equal(created.status, 201);
      assert.equal(created.data.series_count, 4);
      assert.ok(created.data.series_id, "the occurrences share a series id");
      const seriesId = (created.data.series_id ?? created.data.id) as string;

      const first = (await occurrencesIn(2027))[0];
      const second = (await occurrencesIn(2028))[0];
      assert.ok(first && second, "the list exposes the series id of an occurrence");
      assert.equal(first.series_id, seriesId);
      assert.equal(second.series_id, seriesId);

      // Deleting one occurrence is still a per-day decision.
      const single = await apiRequest(srv.baseUrl, "DELETE", `/api/my/events/${first.id}`, { jar });
      assert.equal(single.status, 200);
      assert.equal((await occurrencesIn(2027)).length, 0, "the 2027 row is gone");
      assert.equal((await occurrencesIn(2028)).length, 1, "the rest of the series survives");

      // The user hides an occurrence; the overlay row must disappear with it.
      const hidden = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/my/state/personal/${second.id}`,
        { jar, body: { hidden: true } }
      );
      assert.equal(hidden.status, 200);
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS c FROM calendar_item_state WHERE user_id = ? AND item_type = 'personal'"
            )
            .get(registered.data.id) as { c: number }
        ).c,
        1
      );

      // Nobody else can wipe a series they do not own.
      const foreign = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/my/events/${second.id}?scope=series`,
        { jar: outsiderJar }
      );
      assert.equal(foreign.status, 404);
      assert.equal((await occurrencesIn(2028)).length, 1, "a stranger changed nothing");

      // One request removes the whole series, overlay rows included.
      const series = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/my/events/${second.id}?scope=series`,
        { jar }
      );
      assert.equal(series.status, 200);
      assert.equal(series.data.deleted, 3, "2028, 2029 and 2030 go together");
      for (const year of [2028, 2029, 2030]) {
        assert.equal((await occurrencesIn(year)).length, 0, `no ${year} leftover`);
      }
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS c FROM calendar_item_state WHERE user_id = ? AND item_type = 'personal'"
            )
            .get(registered.data.id) as { c: number }
        ).c,
        0,
        "the overlay rows go with the series"
      );

      // A brand new series can still be created after the deletion.
      const again = await createSeries();
      assert.equal(again.status, 201);
      assert.equal(again.data.series_count, 4);
    });

    await runStep("Event validation, chronological SQL sorting & partial PATCH", async () => {
      // Invalid range (ends_at <= starts_at)
      const badEv = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: {
          title: "Bad range",
          starts_at: "2026-12-10T12:00:00.000Z",
          ends_at: "2026-12-10T11:00:00.000Z",
        },
      });
      assert.equal(badEv.status, 400);
      assert.equal(badEv.data.code, "INVALID_EVENT_RANGE");

      const badColor = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: {
          title: "Bad color",
          starts_at: "2026-12-10T12:00:00.000Z",
          ends_at: "2026-12-10T13:00:00.000Z",
          color: "neon",
        },
      });
      assert.equal(badColor.status, 400);
      assert.equal(badColor.data.code, "INVALID_EVENT_COLOR");

      // Create LATER event first, EARLIER event second
      const laterRes = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/events`,
        {
          jar: adminJar,
          body: {
            title: "Декабрьский экзамен",
            description: "Кабинет 301",
            starts_at: "2026-12-20T09:00:00.000Z",
            ends_at: "2026-12-20T11:00:00.000Z",
          },
        }
      );
      assert.equal(laterRes.status, 201);
      ev2Id = laterRes.data.id;

      const earlierRes = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/events`,
        {
          jar: ownerJar,
          body: {
            title: "Ноябрьская олимпиада",
            description: "Кабинет 105",
            starts_at: "2026-11-28T08:00:00.000Z",
            ends_at: "2026-11-28T10:00:00.000Z",
            color: "blue",
          },
        }
      );
      assert.equal(earlierRes.status, 201);
      assert.equal(laterRes.data.color, "zinc");
      assert.equal(earlierRes.data.color, "blue");
      ev1Id = earlierRes.data.id;

      // Verify ascending chronological sort
      const allEv = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
      });
      assert.equal(allEv.status, 200);
      assert.equal(allEv.data.length, 2);
      assert.equal(allEv.data[0].id, ev1Id);
      assert.equal(allEv.data[1].id, ev2Id);

      // Range filtering (?from & ?to)
      const decOnly = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/events?from=2026-12-01T00:00:00.000Z&to=2026-12-31T23:59:59.000Z`,
        { jar: adminJar }
      );
      assert.equal(decOnly.status, 200);
      assert.equal(decOnly.data.length, 1);
      assert.equal(decOnly.data[0].id, ev2Id);

      // Invalid date filter -> 400
      const badFilter = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/events?from=not-a-date`,
        { jar: adminJar }
      );
      assert.equal(badFilter.status, 400);
      assert.equal(badFilter.data.code, "INVALID_DATE_RANGE");

      // Partial PATCH preserves description & timestamps
      const patchEv = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/events/${ev1Id}`,
        {
          jar: adminJar,
          body: { title: "Ноябрьская олимпиада (обновлено)", color: "rose" },
        }
      );
      assert.equal(patchEv.status, 200);
      assert.equal(patchEv.data.title, "Ноябрьская олимпиада (обновлено)");
      assert.equal(patchEv.data.description, "Кабинет 105");
      assert.equal(patchEv.data.color, "rose");

      // Non-existent event -> 404
      const delMissing = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/events/ev_missing`,
        { jar: ownerJar }
      );
      assert.equal(delMissing.status, 404);
      assert.equal(delMissing.data.code, "EVENT_NOT_FOUND");
    });

    console.log("\n5b. Event Types, Audiences, RSVP, Reminders & ICS Subscription");

    await runStep("Event type/audience validation, subgroup visibility & RSVP counters", async () => {
      // Existing members left in the RBAC step; bring the regular member and a
      // second non-recipient back so visibility and RSVP can be exercised.
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: memberJar,
            body: { invite_code: inviteCode },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: outsiderJar,
            body: { invite_code: inviteCode },
          })
        ).status,
        200
      );

      const baseBody = {
        title: "Проверочная работа",
        starts_at: "2026-12-15T09:00:00.000Z",
        ends_at: "2026-12-15T10:00:00.000Z",
      };

      const badType = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, event_type: "party" },
      });
      assert.equal(badType.status, 400);
      assert.equal(badType.data.code, "INVALID_EVENT_TYPE");

      const badAudience = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, audience: "everyone" },
      });
      assert.equal(badAudience.status, 400);
      assert.equal(badAudience.data.code, "INVALID_EVENT_AUDIENCE");

      const emptySubgroup = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, audience: "subgroup", recipient_ids: [] },
      });
      assert.equal(emptySubgroup.status, 400);
      assert.equal(emptySubgroup.data.code, "INVALID_EVENT_RECIPIENTS");

      const unknownRecipient = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, audience: "subgroup", recipient_ids: ["usr_missing"] },
      });
      assert.equal(unknownRecipient.status, 400);
      assert.equal(unknownRecipient.data.code, "INVALID_EVENT_RECIPIENTS");

      const badReminder = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, reminder_minutes: 10081 },
      });
      assert.equal(badReminder.status, 400);
      assert.equal(badReminder.data.code, "INVALID_REMINDER");

      const badChannels = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, reminder_minutes: 30, reminder_channels: [] },
      });
      assert.equal(badChannels.status, 400);
      assert.equal(badChannels.data.code, "INVALID_REMINDER_CHANNELS");

      const badChannelName = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, reminder_minutes: 30, reminder_channels: ["sms"] },
      });
      assert.equal(badChannelName.status, 400);
      assert.equal(badChannelName.data.code, "INVALID_REMINDER_CHANNELS");

      const classWide = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: { ...baseBody, event_type: "test" },
      });
      assert.equal(classWide.status, 201);
      assert.equal(classWide.data.event_type, "test");
      assert.equal(classWide.data.color, "rose", "event type supplies its own default colour");
      assert.equal(classWide.data.audience, "class");

      const series = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: {
          ...baseBody,
          title: "Алгебра",
          starts_at: "2026-12-14T09:00:00.000Z",
          ends_at: "2026-12-14T09:45:00.000Z",
          recurrence: { until: "2026-12-28", weekdays: [1], timezone: "UTC" },
        },
      });
      assert.equal(series.status, 201);
      assert.equal(series.data.series_count, 3, "three Mondays are materialised");
      assert.ok(series.data.series_id);
      const seriesId = series.data.series_id as string;
      const seriesList = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/events`,
        { jar: adminJar }
      );
      const seriesRows = (seriesList.data as Array<{ id: string; series_id?: string }>).filter(
        (row) => row.series_id === seriesId
      );
      assert.equal(seriesRows.length, 3);
      const deletedSeries = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/events/${seriesRows[0].id}?scope=series`,
        { jar: ownerJar }
      );
      assert.equal(deletedSeries.status, 200);
      assert.equal(deletedSeries.data.deleted, 3);
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events`, {
            jar: adminJar,
          })
        ).data.filter((row: { series_id?: string }) => row.series_id === seriesId).length,
        0
      );

      const subgroup = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: adminJar,
        body: {
          ...baseBody,
          title: "Срок сдачи проекта",
          starts_at: "2026-12-16T09:00:00.000Z",
          ends_at: "2026-12-16T10:00:00.000Z",
          event_type: "deadline",
          audience: "subgroup",
          recipient_ids: [memberUserId],
          reminder_minutes: 30,
          reminder_channels: ["push", "email"],
        },
      });
      assert.equal(subgroup.status, 201);
      subgroupId = subgroup.data.id;
      assert.deepEqual(subgroup.data.recipient_ids, [memberUserId]);
      assert.equal(subgroup.data.reminder_minutes, 30);
      assert.deepEqual(subgroup.data.reminder_channels.sort(), ["email", "push"]);
      assert.equal(subgroup.data.going_count, 0);

      // The selected member sees the subgroup event; another member does not.
      const memberList = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events`, {
        jar: memberJar,
      });
      assert.equal(memberList.status, 200);
      assert.ok(memberList.data.some((event: any) => event.id === subgroupId));
      assert.ok(memberList.data.some((event: any) => event.id === classWide.data.id));

      const outsiderList = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events`, {
        jar: outsiderJar,
      });
      assert.equal(outsiderList.status, 200);
      assert.equal(
        outsiderList.data.some((event: any) => event.id === subgroupId),
        false,
        "subgroup event is hidden from non-recipients"
      );
      assert.ok(outsiderList.data.some((event: any) => event.id === classWide.data.id));

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events/${subgroupId}`, {
            jar: outsiderJar,
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${classroomId}/events/${subgroupId}`, {
            jar: memberJar,
          })
        ).status,
        200
      );

      // RSVP: going -> not_going -> retracted (null), with live counters.
      const going = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
        { jar: memberJar, body: { status: "going" } }
      );
      assert.equal(going.status, 200);
      assert.equal(going.data.my_rsvp, "going");
      assert.equal(going.data.going_count, 1);
      assert.equal(going.data.not_going_count, 0);

      const notGoing = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
        { jar: memberJar, body: { status: "not_going" } }
      );
      assert.equal(notGoing.status, 200);
      assert.equal(notGoing.data.my_rsvp, "not_going");
      assert.equal(notGoing.data.going_count, 0);
      assert.equal(notGoing.data.not_going_count, 1);

      const invalidRsvp = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
        { jar: memberJar, body: { status: "maybe" } }
      );
      assert.equal(invalidRsvp.status, 400);
      assert.equal(invalidRsvp.data.code, "INVALID_RSVP");

      const retracted = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
        { jar: memberJar, body: { status: null } }
      );
      assert.equal(retracted.status, 200);
      assert.equal(retracted.data.my_rsvp, null);
      assert.equal(retracted.data.not_going_count, 0);

      const outsiderRsvp = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
        { jar: outsiderJar, body: { status: "going" } }
      );
      assert.equal(outsiderRsvp.status, 404, "non-recipient cannot RSVP to a hidden event");
    });

    await runStep("Event extras stay complete past 500 events in one classroom", async () => {
      // A timetable produces more than 500 rows in a single school year, and an
      // earlier version silently truncated the extras query to the first 500
      // ids — the newest events lost their RSVP counters and a subgroup event
      // opened in the editor with no recipients at all. A dedicated classroom
      // keeps the bulk rows away from the other suites.
      const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: ownerJar,
        body: { name: "Объёмный класс" },
      });
      assert.equal(created.status, 201);
      const bulkClassroomId = created.data.id as string;
      const bulkInvite = created.data.invite_code as string;

      const joined = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: memberJar,
        body: { invite_code: bulkInvite },
      });
      assert.equal(joined.status, 200);

      const target = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${bulkClassroomId}/events`,
        {
          jar: ownerJar,
          body: {
            title: "Последнее событие года",
            starts_at: "2030-01-01T09:00:00.000Z",
            ends_at: "2030-01-01T10:00:00.000Z",
          },
        }
      );
      assert.equal(target.status, 201);
      const targetId = target.data.id as string;

      const insert = srv.db.prepare(
        `INSERT INTO events
           (id, classroom_id, creator_id, title, description, starts_at, ends_at,
            color, event_type, audience, sequence, reminder_minutes, reminder_channels,
            series_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, 'zinc', 'general', 'class', 0, NULL, 'push', NULL, ?, ?)`
      );
      const nowIso = new Date().toISOString();
      const baseTime = Date.UTC(2021, 0, 1);
      srv.db.transaction(() => {
        for (let i = 0; i < 620; i += 1) {
          const startMs = baseTime + i * 3_600_000;
          insert.run(
            `ev_bulk${String(i).padStart(4, "0")}`,
            bulkClassroomId,
            ownerId,
            `Занятие ${i}`,
            new Date(startMs).toISOString(),
            new Date(startMs + 1_800_000).toISOString(),
            nowIso,
            nowIso
          );
        }
      })();

      const rsvp = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${bulkClassroomId}/events/${targetId}/rsvp`,
        { jar: memberJar, body: { status: "going" } }
      );
      assert.equal(rsvp.status, 200);

      const list = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${bulkClassroomId}/events`, {
        jar: memberJar,
      });
      assert.equal(list.status, 200);
      const rows = list.data as Array<Record<string, unknown>>;
      assert.ok(rows.length > 500, `expected more than 500 events, got ${rows.length}`);
      const newest = rows.find((row) => row.id === targetId);
      assert.ok(newest, "the newest event is present in the list");
      assert.equal(newest!.going_count, 1, "RSVP counters survive beyond the 500th event");
      assert.equal(newest!.my_rsvp, "going");

      srv.db.prepare("DELETE FROM classrooms WHERE id = ?").run(bulkClassroomId);
    });

    await runStep("Removing a member purges class-scoped state and stale targeting", async () => {
      // Give the subgroup two recipients so removing one leaves a valid event.
      const addOwnerRecipient = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/events/${subgroupId}`,
        {
          jar: adminJar,
          body: { recipient_ids: [memberUserId, ownerId] },
        }
      );
      assert.equal(addOwnerRecipient.status, 200);

      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "PUT",
            `/api/classrooms/${classroomId}/events/${subgroupId}/rsvp`,
            { jar: memberJar, body: { status: "going" } }
          )
        ).status,
        200
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/chat/read`, {
            jar: memberJar,
            body: { last_read_at: new Date().toISOString() },
          })
        ).status,
        200
      );
      const muteRes = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/chat/mutes/${ownerId}`,
        { jar: memberJar, body: { muted: true } }
      );
      assert.equal(muteRes.status, 200);
      srv.db
        .prepare(
          `INSERT INTO event_reminder_deliveries
             (event_id, user_id, offset_minutes, channel, sent_at)
           VALUES (?, ?, 30, 'push', ?)`
        )
        .run(subgroupId, memberUserId, new Date().toISOString());

      const rosterBeforeRemoval = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/members`,
        { jar: ownerJar }
      );
      const memberMembership = (rosterBeforeRemoval.data as any[]).find(
        (m: any) => m.user_id === memberUserId
      );
      assert.ok(memberMembership);

      const removed = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/members/${memberMembership.id}`,
        { jar: ownerJar }
      );
      assert.equal(removed.status, 200);

      const memberScopedCounts = {
        recipients: (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM event_recipients WHERE event_id = ? AND user_id = ?")
            .get(subgroupId, memberUserId) as { c: number }
        ).c,
        rsvps: (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM event_rsvps WHERE event_id = ? AND user_id = ?")
            .get(subgroupId, memberUserId) as { c: number }
        ).c,
        reminders: (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS c FROM event_reminder_deliveries WHERE event_id = ? AND user_id = ?"
            )
            .get(subgroupId, memberUserId) as { c: number }
        ).c,
        readState: (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM chat_read_state WHERE classroom_id = ? AND user_id = ?")
            .get(classroomId, memberUserId) as { c: number }
        ).c,
        mutes: (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM class_chat_mutes WHERE classroom_id = ? AND user_id = ?")
            .get(classroomId, memberUserId) as { c: number }
        ).c,
      };
      assert.deepEqual(memberScopedCounts, {
        recipients: 0,
        rsvps: 0,
        reminders: 0,
        readState: 0,
        mutes: 0,
      });

      const afterRemoval = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/events/${subgroupId}`,
        { jar: adminJar }
      );
      assert.equal(afterRemoval.status, 200);
      assert.deepEqual(afterRemoval.data.recipient_ids, [ownerId]);
      assert.equal(afterRemoval.data.going_count, 0, "removed member no longer counts in RSVP");
      assert.equal(afterRemoval.data.not_going_count, 0);

      // The cleaned event remains editable by its remaining audience.
      const partialEdit = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/events/${subgroupId}`,
        { jar: adminJar, body: { description: "Обновлено после выхода участника" } }
      );
      assert.equal(partialEdit.status, 200);

      // Restore membership for the remaining suite. RSVP/read/mute state must
      // not silently come back with the old membership.
      const rejoin = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: memberJar,
        body: { invite_code: inviteCode },
      });
      assert.equal(rejoin.status, 200);
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS c FROM chat_read_state WHERE classroom_id = ? AND user_id = ?")
            .get(classroomId, memberUserId) as { c: number }
        ).c,
        0
      );
    });

    await runStep("Reminder engine is idempotent across repeated scheduler passes", async () => {
      const startsAt = new Date(Date.now() + 5 * 60_000);
      const endsAt = new Date(startsAt.getTime() + 60 * 60_000);
      const reminderEvent = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/events`,
        {
          jar: adminJar,
          body: {
            title: "Напоминание о собрании",
            starts_at: startsAt.toISOString(),
            ends_at: endsAt.toISOString(),
            event_type: "meeting",
            reminder_minutes: 30,
            reminder_channels: ["push"],
          },
        }
      );
      assert.equal(reminderEvent.status, 201);
      const reminderEventId = reminderEvent.data.id;

      const firstPass = await runDueReminders(srv.db);
      assert.ok(firstPass.push >= 1, "first pass delivers at least one push reminder");
      const deliveriesAfterFirst = (
        srv.db
          .prepare(
            "SELECT COUNT(*) AS count FROM event_reminder_deliveries WHERE event_id = ?"
          )
          .get(reminderEventId) as { count: number }
      ).count;
      assert.equal(deliveriesAfterFirst, 4, "one delivery row per class member");

      const secondPass = await runDueReminders(srv.db);
      assert.equal(secondPass.push, 0, "restart/re-run must not duplicate reminders");
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM event_reminder_deliveries WHERE event_id = ?"
            )
            .get(reminderEventId) as { count: number }
        ).count,
        deliveriesAfterFirst
      );

      // A different offset is a distinct reminder, not a duplicate.
      srv.db
        .prepare("UPDATE events SET reminder_minutes = 60 WHERE id = ?")
        .run(reminderEventId);
      const thirdPass = await runDueReminders(srv.db);
      assert.ok(thirdPass.push >= 1, "a changed offset schedules a fresh reminder");
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM event_reminder_deliveries WHERE event_id = ?"
            )
            .get(reminderEventId) as { count: number }
        ).count,
        deliveriesAfterFirst + 4
      );

      // Moving the event to a new time is a new reminder, not a duplicate:
      // the delivery ledger is cleared for the new schedule.
      const movedStart = new Date(Date.now() + 15 * 60_000);
      const moved = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/events/${reminderEventId}`,
        {
          jar: adminJar,
          body: {
            starts_at: movedStart.toISOString(),
            ends_at: new Date(movedStart.getTime() + 60 * 60_000).toISOString(),
          },
        }
      );
      assert.equal(moved.status, 200);
      const fourthPass = await runDueReminders(srv.db);
      assert.ok(fourthPass.push >= 1, "a rescheduled event gets a fresh reminder");
      const deliveriesAfterMove = (
        srv.db
          .prepare(
            "SELECT COUNT(*) AS count FROM event_reminder_deliveries WHERE event_id = ?"
          )
          .get(reminderEventId) as { count: number }
      ).count;
      assert.equal(
        deliveriesAfterMove,
        deliveriesAfterFirst,
        "the old schedule ledger is replaced by one delivery per member for the new time"
      );
      assert.equal((await runDueReminders(srv.db)).push, 0, "the moved reminder is also idempotent");

      // Editing only the description must not re-send an already delivered reminder.
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "PATCH",
            `/api/classrooms/${classroomId}/events/${reminderEventId}`,
            { jar: adminJar, body: { description: "Обновлённое описание" } }
          )
        ).status,
        200
      );
      assert.equal((await runDueReminders(srv.db)).push, 0);

      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/events/${reminderEventId}`,
            { jar: adminJar }
          )
        ).status,
        200
      );
    });

    await runStep("ICS feed keeps stable UIDs, rotates tokens and emits STATUS:CANCELLED", async () => {
      const initialFeed = await apiRequest(srv.baseUrl, "GET", "/api/calendar/feed", {
        jar: ownerJar,
      });
      assert.equal(initialFeed.status, 200);
      assert.equal(initialFeed.data.token, null);

      const createdFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: ownerJar,
      });
      assert.equal(createdFeed.status, 201);
      assert.ok(createdFeed.data.token);
      assert.equal(createdFeed.data.path, `/ics/${createdFeed.data.token}.ics`);

      // A copied link must carry the public HTTPS origin even when Node sits
      // behind a TLS-terminating proxy and sees plain HTTP.
      const savedPublicOrigin = process.env.PUBLIC_ORIGIN;
      process.env.PUBLIC_ORIGIN = "https://calendar.example";
      try {
        const httpsFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
          jar: ownerJar,
        });
        assert.equal(httpsFeed.status, 201);
        assert.equal(
          httpsFeed.data.url,
          `https://calendar.example/ics/${createdFeed.data.token}.ics`,
          "PUBLIC_ORIGIN is used for the copied ICS address"
        );
      } finally {
        if (savedPublicOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
        else process.env.PUBLIC_ORIGIN = savedPublicOrigin;
      }

      const feedRes = await apiRequest(srv.baseUrl, "GET", createdFeed.data.path);
      assert.equal(feedRes.status, 200);
      assert.ok(typeof feedRes.data === "string");
      assert.ok(feedRes.data.startsWith("BEGIN:VCALENDAR"));
      assert.ok(feedRes.data.includes(`UID:event-${ev1Id}@interactive-calendar`));
      assert.ok(feedRes.data.includes("STATUS:CONFIRMED"));
      assert.ok(feedRes.data.includes("DTSTART:"));

      // The same secret feed can be forced into a file download (`?download=1`)
      // while subscribed clients keep the inline calendar body.
      const downloadRes = await apiRequest(
        srv.baseUrl,
        "GET",
        `${createdFeed.data.path}?download=1`
      );
      assert.equal(downloadRes.status, 200);
      assert.match(
        downloadRes.res.headers.get("content-disposition") || "",
        /^attachment; filename="interactive-calendar\.ics"$/,
        "download=1 returns an attachment"
      );
      assert.equal(
        feedRes.res.headers.get("content-disposition"),
        'inline; filename="interactive-calendar.ics"',
        "plain feed URL stays inline for subscriptions"
      );

      // Deleting an event publishes a cancellation with the same stable UID.
      const doomed = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classroomId}/events`, {
        jar: ownerJar,
        body: {
          title: "Отменённое собрание",
          starts_at: "2026-12-18T09:00:00.000Z",
          ends_at: "2026-12-18T10:00:00.000Z",
          event_type: "meeting",
        },
      });
      assert.equal(doomed.status, 201);
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/events/${doomed.data.id}`,
            { jar: ownerJar }
          )
        ).status,
        200
      );

      const withCancellation = await apiRequest(srv.baseUrl, "GET", createdFeed.data.path);
      assert.equal(withCancellation.status, 200);
      assert.ok(withCancellation.data.includes(`UID:event-${doomed.data.id}@interactive-calendar`));
      assert.ok(withCancellation.data.includes("STATUS:CANCELLED"));
      assert.equal(
        withCancellation.res.headers.get("cache-control"),
        "no-store"
      );

      // A deleted subgroup event is cancelled only for its recipients: the
      // ICS feed must not leak its title to the rest of the class.
      const secretGroup = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/events`,
        {
          jar: ownerJar,
          body: {
            title: "Секретная подгруппа",
            starts_at: "2026-12-20T09:00:00.000Z",
            ends_at: "2026-12-20T10:00:00.000Z",
            event_type: "meeting",
            audience: "subgroup",
            recipient_ids: [memberUserId],
          },
        }
      );
      assert.equal(secretGroup.status, 201);
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/events/${secretGroup.data.id}`,
            { jar: ownerJar }
          )
        ).status,
        200
      );

      const memberFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: memberJar,
      });
      assert.equal(memberFeed.status, 201);
      const memberIcs = await apiRequest(srv.baseUrl, "GET", memberFeed.data.path);
      assert.equal(memberIcs.status, 200);
      assert.ok(
        memberIcs.data.includes(`UID:event-${secretGroup.data.id}@interactive-calendar`),
        "recipient receives the subgroup cancellation"
      );

      const outsiderFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: outsiderJar,
      });
      assert.equal(outsiderFeed.status, 201);
      const outsiderIcs = await apiRequest(srv.baseUrl, "GET", outsiderFeed.data.path);
      assert.equal(outsiderIcs.status, 200);
      assert.equal(
        outsiderIcs.data.includes(`event-${secretGroup.data.id}`),
        false,
        "non-recipient must not receive a subgroup cancellation"
      );
      assert.equal(outsiderIcs.data.includes("Секретная подгруппа"), false);

      // Long Cyrillic summaries are folded by UTF-8 octets, not JS characters.
      const longTitle = "Очень длинное название события ".repeat(4).trim();
      const longEvent = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/events`,
        {
          jar: ownerJar,
          body: {
            title: longTitle,
            starts_at: "2026-12-19T09:00:00.000Z",
            ends_at: "2026-12-19T10:00:00.000Z",
          },
        }
      );
      assert.equal(longEvent.status, 201);
      const longFeed = await apiRequest(srv.baseUrl, "GET", createdFeed.data.path);
      assert.equal(longFeed.status, 200);
      const icsLines = String(longFeed.data).split("\r\n");
      assert.ok(
        icsLines.every((line) => Buffer.byteLength(line, "utf8") <= 75),
        "every ICS line fits the 75-octet RFC limit"
      );
      assert.ok(
        icsLines.some((line) => line.startsWith(" ")),
        "long lines use RFC folding"
      );
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${classroomId}/events/${longEvent.data.id}`,
            { jar: ownerJar }
          )
        ).status,
        200
      );

      // Rotation invalidates the old secret URL.
      const rotated = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed/rotate", {
        jar: ownerJar,
      });
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.data.token, createdFeed.data.token);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", createdFeed.data.path)).status,
        404
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", rotated.data.path)).status,
        200
      );

      // Unknown tokens and users without classrooms both 404 instead of leaking data.
      assert.equal((await apiRequest(srv.baseUrl, "GET", "/ics/aaaaaaaaaaaaaaaaaaaaaaaa.ics")).status, 404);
      const lonelyJar = new CookieJar();
      const lonelyName = `feed_lonely_${Date.now()}`;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            body: { username: lonelyName, password: "CorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            jar: lonelyJar,
            body: { username: lonelyName, password: "CorrectHorseBattery42!" },
          })
        ).status,
        200
      );
      const lonelyFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: lonelyJar,
      });
      assert.equal(lonelyFeed.status, 201);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", lonelyFeed.data.path)).status,
        404
      );

      // Deleting the subscription revokes the URL immediately.
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "DELETE", "/api/calendar/feed", {
            jar: ownerJar,
          })
        ).status,
        204
      );
      assert.equal((await apiRequest(srv.baseUrl, "GET", rotated.data.path)).status, 404);
    });

    console.log("\n5c. Shared class store: list ordering, board layers & author permissions");

    await runStep("Store CRUD, ordering, permissions, validation & capacity guard", async () => {
      const boardPath = `/api/classrooms/${classroomId}/board`;

      assert.equal((await apiRequest(srv.baseUrl, "GET", boardPath)).status, 401);

      // A signed-in user outside the class cannot even discover the board.
      const strangerJar = new CookieJar();
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            jar: strangerJar,
            body: { username: "board_stranger", password: "CorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            jar: strangerJar,
            body: { username: "board_stranger", password: "CorrectHorseBattery42!" },
          })
        ).status,
        200
      );
      const strangerGet = await apiRequest(srv.baseUrl, "GET", boardPath, {
        jar: strangerJar,
      });
      assert.equal(strangerGet.status, 403);
      assert.equal(strangerGet.data.code, "NOT_A_MEMBER");
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", boardPath, {
            jar: strangerJar,
            body: { title: "Чужая карточка" },
          })
        ).status,
        403
      );

      const ownerNote = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: ownerJar,
        body: {
          kind: "note",
          title: "Конспекты и ссылки",
          body: "Полезные материалы к сессии",
          pinned: true,
          color: "violet",
          x: 40,
          y: 50,
          z: 7,
        },
      });
      assert.equal(ownerNote.status, 201);
      assert.equal(ownerNote.data.kind, "note");
      assert.equal(ownerNote.data.pinned, true);
      assert.equal(ownerNote.data.date_at, null);
      assert.equal(ownerNote.data.x, 40);
      assert.equal(ownerNote.data.y, 50);
      assert.equal(ownerNote.data.z, 7);
      assert.equal(ownerNote.data.creator_username, "OwnerTeacher");
      ownerNoteId = ownerNote.data.id;

      const memberDate = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: {
          kind: "date",
          title: "Зачёт по физике",
          date_at: "2026-12-01",
          color: "amber",
        },
      });
      assert.equal(memberDate.status, 201);
      assert.equal(memberDate.data.date_at, "2026-12-01");
      assert.equal(memberDate.data.creator_id, memberUserId);
      assert.ok(memberDate.data.x >= 0 && memberDate.data.y >= 0);
      assert.ok(memberDate.data.z >= 1);
      memberDateId = memberDate.data.id;

      const adminEvent = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: adminJar,
        body: {
          kind: "event",
          title: "Открытый семинар",
          body: "Аудитория 204",
          date_at: "2026-12-20",
        },
      });
      assert.equal(adminEvent.status, 201);
      assert.equal(adminEvent.data.color, "blue", "event kind gets its own default color");
      assert.equal(adminEvent.data.pinned, false);
      adminEventId = adminEvent.data.id;

      const memberNote = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { kind: "note", title: "Что взять на занятие" },
      });
      assert.equal(memberNote.status, 201);
      const memberNoteId = memberNote.data.id;

      // Pinned first, then dated cards chronologically, then the newest notes.
      const listed = await apiRequest(srv.baseUrl, "GET", boardPath, { jar: memberJar });
      assert.equal(listed.status, 200);
      assert.equal(listed.data.length, 4);
      assert.equal(listed.data[0].id, ownerNoteId);
      assert.equal(
        new Set(listed.data.map((item: any) => `${item.x}:${item.y}`)).size,
        4,
        "default placement gives every card its own slot"
      );
      const datedIds = listed.data.filter((item: any) => item.date_at).map((item: any) => item.id);
      assert.deepEqual(datedIds, [memberDateId, adminEventId]);
      assert.equal(listed.data[3].id, memberNoteId);

      // Authors can edit and pin their own cards.
      const ownPatch = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `${boardPath}/${memberNoteId}`,
        {
          jar: memberJar,
          body: { title: "Что взять на занятие (обновлено)", pinned: true },
        }
      );
      assert.equal(ownPatch.status, 200);
      assert.equal(ownPatch.data.title, "Что взять на занятие (обновлено)");
      assert.equal(ownPatch.data.pinned, true);

      const afterPin = await apiRequest(srv.baseUrl, "GET", boardPath, { jar: ownerJar });
      const pinnedIds = afterPin.data.filter((item: any) => item.pinned).map((item: any) => item.id);
      assert.equal(pinnedIds.length, 2);
      assert.ok(pinnedIds.includes(ownerNoteId));
      assert.ok(pinnedIds.includes(memberNoteId));
      assert.equal(pinnedIds[0], memberNoteId, "newest pinned card is listed first");

      // Layer moves renumber every card, so z stays unique even after many drags.
      const layerPath = `${boardPath}/${ownerNoteId}/layer`;
      const foreignLayer = await apiRequest(
        srv.baseUrl,
        "POST",
        `${boardPath}/${adminEventId}/layer`,
        { jar: memberJar, body: { direction: "front" } }
      );
      assert.equal(foreignLayer.status, 403);
      assert.equal(foreignLayer.data.code, "FORBIDDEN");

      const ownerFront = await apiRequest(srv.baseUrl, "POST", layerPath, {
        jar: ownerJar,
        body: { direction: "front" },
      });
      assert.equal(ownerFront.status, 200);
      const layersAfterFront = ownerFront.data
        .map((item: any) => item.z)
        .sort((a: number, b: number) => a - b);
      assert.deepEqual(layersAfterFront, [1, 2, 3, 4]);
      assert.equal(ownerFront.data.find((item: any) => item.id === ownerNoteId).z, 4);

      // The author of a lower card can still move their own card one layer down.
      const layerDown = await apiRequest(srv.baseUrl, "POST", `${boardPath}/${memberNoteId}/layer`, {
        jar: memberJar,
        body: { direction: "down" },
      });
      assert.equal(layerDown.status, 200);
      assert.equal(layerDown.data.find((item: any) => item.id === memberNoteId).z, 2);
      assert.deepEqual(
        layerDown.data.map((item: any) => item.z).sort((a: number, b: number) => a - b),
        [1, 2, 3, 4]
      );

      const badLayer = await apiRequest(srv.baseUrl, "POST", layerPath, {
        jar: ownerJar,
        body: { direction: "sideways" },
      });
      assert.equal(badLayer.status, 400);
      assert.equal(badLayer.data.code, "INVALID_BOARD_LAYER");

      const unknownLayerField = await apiRequest(srv.baseUrl, "POST", layerPath, {
        jar: ownerJar,
        body: { direction: "up", z: 999 },
      });
      assert.equal(unknownLayerField.status, 400);
      assert.equal(unknownLayerField.data.code, "UNKNOWN_FIELD");

      // Members cannot touch someone else's card; admins and owners can.
      const foreignPatch = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `${boardPath}/${adminEventId}`,
        { jar: memberJar, body: { title: "Взлом" } }
      );
      assert.equal(foreignPatch.status, 403);
      assert.equal(foreignPatch.data.code, "FORBIDDEN");

      const adminPatch = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `${boardPath}/${memberDateId}`,
        { jar: adminJar, body: { title: "Зачёт по физике (ауд. 302)", color: "rose" } }
      );
      assert.equal(adminPatch.status, 200);
      assert.equal(adminPatch.data.title, "Зачёт по физике (ауд. 302)");
      assert.equal(adminPatch.data.color, "rose");
      assert.equal(adminPatch.data.date_at, "2026-12-01");

      const foreignDelete = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `${boardPath}/${adminEventId}`,
        { jar: memberJar }
      );
      assert.equal(foreignDelete.status, 403);

      // Changing a dated card to a note clears its date; a dated kind requires one.
      const toNote = await apiRequest(srv.baseUrl, "PATCH", `${boardPath}/${memberDateId}`, {
        jar: ownerJar,
        body: { kind: "note" },
      });
      assert.equal(toNote.status, 200);
      assert.equal(toNote.data.date_at, null);

      const dateWithoutValue = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `${boardPath}/${memberDateId}`,
        { jar: ownerJar, body: { kind: "date" } }
      );
      assert.equal(dateWithoutValue.status, 400);
      assert.equal(dateWithoutValue.data.code, "INVALID_BOARD_DATE");

      const emptyPatch = await apiRequest(srv.baseUrl, "PATCH", `${boardPath}/${memberDateId}`, {
        jar: ownerJar,
        body: {},
      });
      assert.equal(emptyPatch.status, 400);
      assert.equal(emptyPatch.data.code, "NO_CHANGES");

      const missing = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `${boardPath}/bi_missing`,
        { jar: ownerJar, body: { x: 10 } }
      );
      assert.equal(missing.status, 404);
      assert.equal(missing.data.code, "BOARD_ITEM_NOT_FOUND");
      assert.equal(
        (await apiRequest(srv.baseUrl, "DELETE", `${boardPath}/bi_missing`, { jar: ownerJar })).status,
        404
      );

      const badKind = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { kind: "sticker", title: "Некорректный тип" },
      });
      assert.equal(badKind.status, 400);
      assert.equal(badKind.data.code, "INVALID_BOARD_KIND");

      const missingDate = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { kind: "date", title: "Дата без даты" },
      });
      assert.equal(missingDate.status, 400);
      assert.equal(missingDate.data.code, "INVALID_BOARD_DATE");

      const impossibleDate = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { kind: "date", title: "31 февраля", date_at: "2026-02-31" },
      });
      assert.equal(impossibleDate.status, 400);
      assert.equal(impossibleDate.data.code, "INVALID_BOARD_DATE");

      const badColor = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { title: "Плохой цвет", color: "rainbow" },
      });
      assert.equal(badColor.status, 400);
      assert.equal(badColor.data.code, "INVALID_BOARD_COLOR");

      for (const position of [-1, 5001, "left", true]) {
        const badPosition = await apiRequest(srv.baseUrl, "POST", boardPath, {
          jar: memberJar,
          body: { title: "Плохая позиция", x: position },
        });
        assert.equal(badPosition.status, 400);
        assert.equal(badPosition.data.code, "INVALID_BOARD_POSITION");
      }

      // Arrays/objects must not be coerced by Number() into valid coordinates,
      // and z is a 1-based layer (0 would end up below the board).
      for (const body of [
        { title: "Массив вместо координаты", x: [] },
        { title: "Объект вместо координаты", y: {} },
        { title: "Нулевой слой", z: 0 },
        { title: "Слишком высокий слой", z: 100_001 },
      ]) {
        const badPosition = await apiRequest(srv.baseUrl, "POST", boardPath, {
          jar: memberJar,
          body,
        });
        assert.equal(badPosition.status, 400);
        assert.equal(badPosition.data.code, "INVALID_BOARD_POSITION");
      }

      const tooLong = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { title: "x".repeat(141) },
      });
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.data.code, "INVALID_BOARD_ITEM");

      const unknownField = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { title: "Лишнее поле", role: "admin" },
      });
      assert.equal(unknownField.status, 400);
      assert.equal(unknownField.data.code, "UNKNOWN_FIELD");

      // Capacity guard: 200 cards is the ceiling, checked before the insert.
      const currentCount = (
        srv.db
          .prepare("SELECT COUNT(*) AS count FROM class_board_items WHERE classroom_id = ?")
          .get(classroomId) as { count: number }
      ).count;
      const insertFiller = srv.db.prepare(
        `INSERT INTO class_board_items
           (id, classroom_id, creator_id, kind, title, body, date_at, color,
            pinned, x, y, z, created_at, updated_at)
         VALUES (?, ?, ?, 'note', ?, NULL, NULL, 'zinc', 0, 0, 0, 1, ?, ?)`
      );
      const now = new Date().toISOString();
      srv.db.transaction(() => {
        for (let index = currentCount; index < 200; index += 1) {
          insertFiller.run(`bi_fill_${index}`, classroomId, ownerId, `Заполнитель ${index}`, now, now);
        }
      })();
      try {
        const full = await apiRequest(srv.baseUrl, "POST", boardPath, {
          jar: ownerJar,
          body: { title: "Переполнение" },
        });
        assert.equal(full.status, 400);
        assert.equal(full.data.code, "BOARD_FULL");
      } finally {
        srv.db
          .prepare("DELETE FROM class_board_items WHERE id LIKE 'bi_fill_%' AND classroom_id = ?")
          .run(classroomId);
      }

      // Owners can remove any card; the deleted card disappears for everyone.
      const ownerDelete = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `${boardPath}/${memberNoteId}`,
        { jar: ownerJar }
      );
      assert.equal(ownerDelete.status, 200);
      assert.equal(ownerDelete.data.success, true);
      const finalList = await apiRequest(srv.baseUrl, "GET", boardPath, { jar: adminJar });
      assert.equal(finalList.status, 200);
      assert.equal(finalList.data.some((item: any) => item.id === memberNoteId), false);

      // A regular member can delete a card they created themselves.
      const ownCard = await apiRequest(srv.baseUrl, "POST", boardPath, {
        jar: memberJar,
        body: { title: "Личная заметка" },
      });
      assert.equal(ownCard.status, 201);
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "DELETE", `${boardPath}/${ownCard.data.id}`, {
            jar: memberJar,
          })
        ).status,
        200
      );
    });

    await runStep("Custom statuses, invite rotation, opt-out from group adds and chat filter", async () => {
      const memberList = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/members`,
        { jar: memberJar }
      );
      assert.equal(memberList.status, 200);
      const selfRow = memberList.data.find((row: any) => row.user_id === memberUserId);
      const ownerRow = memberList.data.find((row: any) => row.user_id === ownerId);
      assert.ok(selfRow && ownerRow);

      // A participant may label themselves; the owner can label anyone.
      const selfStatus = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${selfRow.id}`,
        { jar: memberJar, body: { status_label: "староста" } }
      );
      assert.equal(selfStatus.status, 200);
      assert.equal(selfStatus.data.status_label, "староста");
      assert.equal(selfStatus.data.role, "member", "a custom status never grants admin rights");

      const foreignStatus = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${ownerRow.id}`,
        { jar: memberJar, body: { status_label: "самозванец" } }
      );
      assert.equal(foreignStatus.status, 403);
      assert.equal(foreignStatus.data.code, "FORBIDDEN_STATUS");

      const ownerStatus = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${selfRow.id}`,
        { jar: ownerJar, body: { status_label: "помощник старосты" } }
      );
      assert.equal(ownerStatus.status, 200);
      assert.equal(ownerStatus.data.status_label, "помощник старосты");

      const longStatus = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${selfRow.id}`,
        { jar: memberJar, body: { status_label: "x".repeat(41) } }
      );
      assert.equal(longStatus.status, 400);
      assert.equal(longStatus.data.code, "INVALID_STATUS");

      // A member cannot promote themselves through the same endpoint.
      const selfPromote = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}/members/${selfRow.id}`,
        { jar: memberJar, body: { role: "admin" } }
      );
      assert.equal(selfPromote.status, 403);
      assert.equal(selfPromote.data.code, "FORBIDDEN_OWNER_ONLY");

      // Regenerating the code revokes the old one immediately.
      const beforeRotate = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}`,
        { jar: ownerJar }
      );
      const oldCode = beforeRotate.data.invite_code;
      const forbiddenRotate = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/invite-code/regenerate`,
        { jar: memberJar }
      );
      assert.equal(forbiddenRotate.status, 403);
      const rotated = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/invite-code/regenerate`,
        { jar: ownerJar }
      );
      assert.equal(rotated.status, 200);
      assert.notEqual(rotated.data.invite_code, oldCode);
      assert.equal(rotated.data.invite_code.length, 6);
      assert.equal(
        srv.db.prepare("SELECT id FROM classrooms WHERE invite_code = ?").get(oldCode),
        undefined,
        "the old invite code is gone from the database"
      );

      // The profile switch stops a forced add, while joining by code is still
      // the person's own decision.
      const optOutJar = new CookieJar();
      const optOut = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: optOutJar,
        body: { username: "opt_out_user", password: "CorrectHorseBattery42!" },
      });
      assert.equal(optOut.status, 201);
      const disabled = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: optOutJar,
        body: { allow_group_add: false },
      });
      assert.equal(disabled.status, 200);
      assert.equal(disabled.data.allow_group_add, false);
      const blockedAdd = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/members`,
        { jar: ownerJar, body: { username: "opt_out_user", role: "member" } }
      );
      assert.equal(blockedAdd.status, 403);
      assert.equal(blockedAdd.data.code, "USER_ADD_DISABLED");

      const enabled = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: optOutJar,
        body: { allow_group_add: true },
      });
      assert.equal(enabled.data.allow_group_add, true);
      const allowedAdd = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/members`,
        { jar: ownerJar, body: { username: "opt_out_user", role: "member" } }
      );
      assert.equal(allowedAdd.status, 201);
      const removeGuest = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${classroomId}/members/${allowedAdd.data.id}`,
        { jar: ownerJar }
      );
      assert.equal(removeGuest.status, 200);

      // The filter is on by default, removes the words before storage and
      // reports a warning to the author.
      const filtered = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/chat/messages`,
        { jar: memberJar, body: { body: "Привет, хуйня и блядь" } }
      );
      assert.equal(filtered.status, 201);
      assert.equal(filtered.data.body, "Привет, *** и ***");
      assert.equal(filtered.data.profanity_filtered, true);
      assert.equal(filtered.data.profanity_filtered_count, 2);
      const storedBody = srv.db
        .prepare("SELECT body FROM messages WHERE id = ?")
        .get(filtered.data.id) as { body: string };
      assert.equal(storedBody.body.includes("хуй"), false, "the raw word is never stored");

      const off = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${classroomId}`,
        { jar: ownerJar, body: { profanity_filter_enabled: false } }
      );
      assert.equal(off.status, 200);
      assert.equal(off.data.profanity_filter_enabled, false);
      const unfiltered = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/chat/messages`,
        { jar: memberJar, body: { body: "Привет, хуйня" } }
      );
      assert.equal(unfiltered.status, 201);
      assert.equal(unfiltered.data.body, "Привет, хуйня");
      assert.equal(Boolean(unfiltered.data.profanity_filtered), false);
      await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${classroomId}`, {
        jar: ownerJar,
        body: { profanity_filter_enabled: true },
      });
    });

    await runStep("Board links connect two cards and disappear with either card", async () => {
      const linksPath = `/api/classrooms/${classroomId}/board/links`;
      const nonmemberJar = new CookieJar();
      await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: nonmemberJar,
        body: { username: "links_outsider", password: "CorrectHorseBattery42!" },
      });
      assert.equal((await apiRequest(srv.baseUrl, "GET", linksPath)).status, 401);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", linksPath, { jar: nonmemberJar })).status,
        403
      );
      const linkFrom = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/board`,
        { jar: ownerJar, body: { title: "Начало связки" } }
      );
      const linkTo = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/board`,
        { jar: ownerJar, body: { title: "Конец связки" } }
      );
      const linkMiddle = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classroomId}/board`,
        { jar: ownerJar, body: { title: "Удаляемая связка" } }
      );
      const created = await apiRequest(srv.baseUrl, "POST", linksPath, {
        jar: ownerJar,
        body: { from_item_id: linkFrom.data.id, to_item_id: linkTo.data.id },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.from_item_id, linkFrom.data.id);
      assert.equal(created.data.to_item_id, linkTo.data.id);

      // The same pair in reverse is the same connection, not a duplicate.
      const reversed = await apiRequest(srv.baseUrl, "POST", linksPath, {
        jar: memberJar,
        body: { from_item_id: linkTo.data.id, to_item_id: linkFrom.data.id },
      });
      assert.equal(reversed.status, 200);
      assert.equal(reversed.data.id, created.data.id);

      const selfLink = await apiRequest(srv.baseUrl, "POST", linksPath, {
        jar: ownerJar,
        body: { from_item_id: linkFrom.data.id, to_item_id: linkFrom.data.id },
      });
      assert.equal(selfLink.status, 400);
      assert.equal(selfLink.data.code, "INVALID_LINK");

      const missingLink = await apiRequest(srv.baseUrl, "POST", linksPath, {
        jar: ownerJar,
        body: { from_item_id: linkFrom.data.id, to_item_id: "bi_missing" },
      });
      assert.equal(missingLink.status, 404);

      const listedLinks = await apiRequest(srv.baseUrl, "GET", linksPath, { jar: memberJar });
      assert.equal(listedLinks.status, 200);
      assert.equal(listedLinks.data.length, 1);
      assert.equal(listedLinks.data[0].id, created.data.id);

      const removed = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `${linksPath}/${created.data.id}`,
        { jar: memberJar }
      );
      assert.equal(removed.status, 200);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", linksPath, { jar: ownerJar })).data.length,
        0
      );

      const second = await apiRequest(srv.baseUrl, "POST", linksPath, {
        jar: ownerJar,
        body: { from_item_id: linkFrom.data.id, to_item_id: linkMiddle.data.id },
      });
      assert.equal(second.status, 201);
      srv.db
        .prepare("DELETE FROM class_board_items WHERE id = ? AND classroom_id = ?")
        .run(linkMiddle.data.id, classroomId);
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", linksPath, { jar: ownerJar })
        ).data.some((link: any) => link.id === second.data.id),
        false,
        "deleting a card cascades to its connections"
      );
      for (const id of [linkFrom.data.id, linkTo.data.id]) {
        await apiRequest(srv.baseUrl, "DELETE", `/api/classrooms/${classroomId}/board/${id}`, {
          jar: ownerJar,
        });
      }
    });

    await runStep("File workspace accepts links/photos, enforces 30-day expiry and permissions", async () => {
      const filesPath = `/api/classrooms/${classroomId}/files`;
      const fileOutsiderJar = new CookieJar();
      await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: fileOutsiderJar,
        body: { username: "files_outsider", password: "CorrectHorseBattery42!" },
      });
      assert.equal((await apiRequest(srv.baseUrl, "GET", filesPath)).status, 401);

      const link = await apiRequest(srv.baseUrl, "POST", filesPath, {
        jar: memberJar,
        body: {
          kind: "link",
          title: "Полезная таблица",
          description: "С формулами",
          url: "https://example.com/table",
        },
      });
      assert.equal(link.status, 201);
      assert.equal(link.data.kind, "link");
      assert.equal(link.data.uploader_id, memberUserId);
      assert.equal(link.data.content_url, null);
      const retentionDays =
        (new Date(link.data.expires_at).getTime() - Date.now()) / 86_400_000;
      assert.ok(retentionDays > 29.9 && retentionDays <= 30.01, "the maximum lifetime is one month");

      const badUrl = await apiRequest(srv.baseUrl, "POST", filesPath, {
        jar: memberJar,
        body: { kind: "link", title: "Плохая ссылка", url: "javascript:alert(1)" },
      });
      assert.equal(badUrl.status, 400);
      assert.equal(badUrl.data.code, "INVALID_URL");

      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDsKd5/0B0gRiYifll2v0UAQEBAQEBAQEBAQEBAQGB78ABD4OceasImh4AAAAASUVORK5CYII=";
      const photo = await apiRequest(srv.baseUrl, "POST", filesPath, {
        jar: memberJar,
        body: {
          kind: "file",
          title: "Фото доски",
          description: "Что написали на уроке",
          file_name: "board.png",
          data_url: `data:image/png;base64,${pngBase64}`,
        },
      });
      assert.equal(photo.status, 201);
      assert.equal(photo.data.kind, "image");
      assert.equal(photo.data.mime_type, "image/png");
      assert.ok(photo.data.size_bytes > 0);
      assert.match(photo.data.content_url, /\/content\?inline=1$/);

      const content = await apiRequest(srv.baseUrl, "GET", photo.data.content_url, {
        jar: memberJar,
      });
      assert.equal(content.status, 200);
      assert.match(content.res.headers.get("content-type") || "", /image\/png/);
      assert.match(content.res.headers.get("content-disposition") || "", /^inline/);

      const noMemberContent = await apiRequest(srv.baseUrl, "GET", photo.data.content_url, {
        jar: fileOutsiderJar,
      });
      assert.equal(noMemberContent.status, 403);

      const deleteForeign = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `${filesPath}/${photo.data.id}`,
        { jar: adminJar }
      );
      assert.equal(deleteForeign.status, 200, "admins may clean the shared workspace");

      // Time travel one photo past its expiry: the list hides it at once and
      // the cleanup job removes the bytes and the row.
      const expiring = await apiRequest(srv.baseUrl, "POST", filesPath, {
        jar: memberJar,
        body: {
          kind: "file",
          title: "Старое фото",
          file_name: "old.png",
          data_url: `data:image/png;base64,${pngBase64}`,
        },
      });
      assert.equal(expiring.status, 201);
      const storedFile = srv.db
        .prepare("SELECT file_path FROM class_files WHERE id = ?")
        .get(expiring.data.id) as { file_path: string };
      const storedPath = path.join(tmpDir, "uploads", storedFile.file_path);
      assert.equal(fs.existsSync(storedPath), true);
      srv.db
        .prepare("UPDATE class_files SET expires_at = ? WHERE id = ?")
        .run(new Date(Date.now() - 1000).toISOString(), expiring.data.id);
      const afterExpiry = await apiRequest(srv.baseUrl, "GET", filesPath, { jar: memberJar });
      assert.equal(
        afterExpiry.data.some((file: any) => file.id === expiring.data.id),
        false,
        "an expired file disappears from the list immediately"
      );
      // The list request runs the same cleanup, so the bytes and the row are
      // already gone by the time it returns.
      assert.equal(fs.existsSync(storedPath), false);
      assert.equal(
        srv.db.prepare("SELECT id FROM class_files WHERE id = ?").get(expiring.data.id),
        undefined
      );

      const unknown = await apiRequest(srv.baseUrl, "POST", filesPath, {
        jar: memberJar,
        body: { kind: "link", title: "Лишнее", url: "https://example.com", file_path: "/etc/passwd" },
      });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.data.code, "UNKNOWN_FIELD");
    });

    await runStep("ICS import creates personal events, skips duplicates and rejects bad input", async () => {
      const icsJar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: icsJar,
        body: { username: "ics_importer", password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);
      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:ics-test-1",
        "DTSTART:20261214T090000Z",
        "DTEND:20261214T094500Z",
        "SUMMARY:Алгебра",
        "DESCRIPTION:Контрольная",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
      const imported = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar: icsJar,
        body: { ics },
      });
      assert.equal(imported.status, 201);
      assert.equal(imported.data.imported, 1);
      assert.equal(imported.data.skipped, 0);
      const duplicate = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar: icsJar,
        body: { ics },
      });
      assert.equal(duplicate.status, 201);
      assert.equal(duplicate.data.imported, 0);
      assert.equal(duplicate.data.skipped, 1);
      const personal = await apiRequest(
        srv.baseUrl,
        "GET",
        "/api/my/events?from=2026-12-13T00:00:00.000Z&to=2026-12-15T00:00:00.000Z",
        { jar: icsJar }
      );
      assert.equal(personal.status, 200);
      assert.ok(
        personal.data.items.some(
          (item: any) => item.kind === "personal" && item.title === "Алгебра"
        )
      );
      const empty = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar: icsJar,
        body: { ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" },
      });
      assert.equal(empty.status, 400);
      assert.equal(empty.data.code, "ICS_NO_EVENTS");
      const unknown = await apiRequest(srv.baseUrl, "POST", "/api/my/import/ics", {
        jar: icsJar,
        body: { ics, color: "rose" },
      });
      assert.equal(unknown.status, 400);
      assert.equal(unknown.data.code, "UNKNOWN_FIELD");
    });

    console.log("\n6. Password Reset Security (No Enumeration, OTP Lockout & Session Revocation)");

    await runStep("Production mode without SMTP returns 503 SMTP_NOT_CONFIGURED", async () => {
      const prodDbPath = path.join(tmpDir, "prod_smtp_check.sqlite");
      process.env.NODE_ENV = "production";
      const prodSrv = await startTestServer(prodDbPath, { enableRateLimit: false });
      try {
        const prodCfg = await apiRequest(prodSrv.baseUrl, "GET", "/api/auth/config");
        assert.equal(prodCfg.status, 200);
        assert.equal(prodCfg.data.smtp_configured, false);

        const reqReset = await apiRequest(
          prodSrv.baseUrl,
          "POST",
          "/api/auth/password-reset/request",
          { body: { email: "admin@school.ru" } }
        );
        assert.equal(reqReset.status, 503);
        assert.equal(reqReset.data.code, "SMTP_NOT_CONFIGURED");
      } finally {
        await prodSrv.close();
        process.env.NODE_ENV = savedEnv.NODE_ENV ?? "test";
      }
    });

    await runStep("Reset request prevents email enumeration (uniform 200 OK)", async () => {
      capturedOtps.length = 0;

      const existingRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/request", {
        body: { email: "admin@school.ru", lang: "ru" },
      });
      const unknownRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/request", {
        body: { email: "nonexistent@school.ru", lang: "ru" },
      });

      assert.equal(existingRes.status, 200);
      assert.equal(unknownRes.status, 200);
      assert.deepEqual(existingRes.data, unknownRes.data);
      assert.equal(capturedOtps.length, 1);
      assert.equal(capturedOtps[0].email, "admin@school.ru");
      assert.match(capturedOtps[0].code, /^\d{6}$/);
    });

    await runStep("OTP locks out after 5 failed attempts (brute-force protection)", async () => {
      const realCode = capturedOtps[0].code;
      const wrongCode = realCode === "000000" ? "111111" : "000000";

      for (let attempt = 1; attempt <= 4; attempt++) {
        const wrongRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/confirm", {
          body: { email: "admin@school.ru", code: wrongCode, new_password: "NewCorrectHorse999!" },
        });
        assert.equal(wrongRes.status, 400);
        assert.equal(wrongRes.data.code, "INVALID_RESET_CODE");
      }

      // 5th wrong attempt triggers lockout (429 RESET_CODE_LOCKED)
      const fifthRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/confirm", {
        body: { email: "admin@school.ru", code: wrongCode, new_password: "NewCorrectHorse999!" },
      });
      assert.equal(fifthRes.status, 429);
      assert.equal(fifthRes.data.code, "RESET_CODE_LOCKED");

      // Even the REAL code is now rejected because the OTP was invalidated on lockout
      const realAfterLock = await apiRequest(
        srv.baseUrl,
        "POST",
        "/api/auth/password-reset/confirm",
        {
          body: { email: "admin@school.ru", code: realCode, new_password: "NewCorrectHorse999!" },
        }
      );
      assert.equal(realAfterLock.status, 400);
      assert.equal(realAfterLock.data.code, "INVALID_RESET_CODE");
    });

    await runStep("Valid OTP updates password and atomically revokes all active sessions", async () => {
      // Confirm adminJar is currently authenticated
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: adminJar })).status,
        200
      );

      capturedOtps.length = 0;
      const req2 = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/request", {
        body: { email: "admin@school.ru" },
      });
      assert.equal(req2.status, 200);
      assert.equal(capturedOtps.length, 1);
      const validCode = capturedOtps[0].code;

      const weakConfirm = await apiRequest(
        srv.baseUrl,
        "POST",
        "/api/auth/password-reset/confirm",
        {
          body: { email: "admin@school.ru", code: validCode, new_password: "password123" },
        }
      );
      assert.equal(weakConfirm.status, 400);
      assert.equal(weakConfirm.data.code, "PASSWORD_TOO_WEAK");

      const confirmRes = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/confirm", {
        body: { email: "admin@school.ru", code: validCode, new_password: "BrandNewCorrectHorse2026!" },
      });
      assert.equal(confirmRes.status, 200);

      // Existing adminJar session MUST be revoked
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: adminJar })).status,
        401
      );

      // Reusing same code fails
      const reuse = await apiRequest(srv.baseUrl, "POST", "/api/auth/password-reset/confirm", {
        body: { email: "admin@school.ru", code: validCode, new_password: "AnotherCorrectHorse42!" },
      });
      assert.equal(reuse.status, 400);

      // Old password fails, new password succeeds
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "class_admin", password: "CorrectHorseBattery42!" },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            jar: adminJar,
            body: { username: "class_admin", password: "BrandNewCorrectHorse2026!" },
          })
        ).status,
        200
      );
    });


    await runStep(
      "Email confirmation keeps a typed address pending until its code is used",
      async () => {
        const letters: Array<{ email: string; code: string; link: string }> = [];
        const emailSrv = await startTestServer(path.join(tmpDir, "email_verify.sqlite"), {
          enableRateLimit: false,
          onEmailVerificationCode: (email, code, link) => letters.push({ email, code, link }),
        });
        const lastLetter = (email: string) =>
          [...letters].reverse().find((entry) => entry.email === email);
        const verify = (jar: CookieJar, code: string) =>
          apiRequest(emailSrv.baseUrl, "POST", "/api/auth/me/email/verify", { jar, body: { code } });
        const changeEmail = (jar: CookieJar, email: string) =>
          apiRequest(emailSrv.baseUrl, "PATCH", "/api/auth/me", {
            jar,
            body: { email, current_password: "CorrectHorseBattery42!" },
          });

        try {
          const jar = new CookieJar();
          const registered = await apiRequest(emailSrv.baseUrl, "POST", "/api/auth/register", {
            jar,
            body: {
              username: "alpha_student",
              password: "CorrectHorseBattery42!",
              email: "Alpha@Example.com",
            },
          });
          assert.equal(registered.status, 201);
          assert.equal(registered.data.email, undefined, "a typed address is not trusted yet");
          assert.equal(registered.data.pending_email, "alpha@example.com");
          assert.equal(registered.data.email_verified, false);
          assert.equal(registered.data.email_verification_sent, true);

          const letter = lastLetter("alpha@example.com");
          assert.ok(letter, "registration sends a confirmation letter");
          assert.match(letter!.code, /^\d{6}$/);
          assert.match(letter!.link, /^http:\/\/127\.0\.0\.1:\d+\/\?verify_email=[a-f0-9]{64}$/);

          // The pending address is reserved: nobody else may attach it meanwhile.
          const squat = await apiRequest(emailSrv.baseUrl, "POST", "/api/auth/register", {
            body: {
              username: "alpha_impostor",
              password: "CorrectHorseBattery42!",
              email: "alpha@example.com",
            },
          });
          assert.equal(squat.status, 400);
          assert.equal(squat.data.code, "EMAIL_TAKEN");

          // Availability says "taken" to strangers and "free" to the owner.
          const anonymousCheck = await apiRequest(
            emailSrv.baseUrl,
            "GET",
            "/api/auth/email-availability?email=ALPHA@example.com"
          );
          assert.equal(anonymousCheck.status, 200);
          assert.equal(anonymousCheck.data.email, "alpha@example.com");
          assert.equal(anonymousCheck.data.available, false);
          const ownerCheck = await apiRequest(
            emailSrv.baseUrl,
            "GET",
            "/api/auth/email-availability?email=alpha@example.com",
            { jar }
          );
          assert.equal(ownerCheck.data.available, true, "your own address is never 'taken'");
          const malformedCheck = await apiRequest(
            emailSrv.baseUrl,
            "GET",
            "/api/auth/email-availability?email=not-an-address"
          );
          assert.equal(malformedCheck.status, 400);
          assert.equal(malformedCheck.data.code, "INVALID_EMAIL");

          // A wrong code is rejected and counted.
          const wrongCode = letter!.code === "000000" ? "111111" : "000000";
          const rejected = await verify(jar, wrongCode);
          assert.equal(rejected.status, 400);
          assert.equal(rejected.data.code, "INVALID_EMAIL_CODE");
          const attemptRow = emailSrv.db
            .prepare("SELECT attempts FROM email_verifications WHERE user_id = ?")
            .get(registered.data.id) as { attempts: number };
          assert.equal(attemptRow.attempts, 1);

          // The real code completes the change and only then does /me show it.
          const confirmed = await verify(jar, letter!.code);
          assert.equal(confirmed.status, 200);
          assert.equal(confirmed.data.email, "alpha@example.com");
          const meConfirmed = await apiRequest(emailSrv.baseUrl, "GET", "/api/auth/me", { jar });
          assert.equal(meConfirmed.data.email, "alpha@example.com");
          assert.equal(meConfirmed.data.email_verified, true);
          assert.equal(meConfirmed.data.pending_email, undefined);

          // The same code cannot be used twice.
          assert.equal((await verify(jar, letter!.code)).status, 400);

          // Moving to a second address keeps the confirmed one active.
          const moved = await changeEmail(jar, "  Beta@Example.COM ");
          assert.equal(moved.status, 200);
          assert.equal(moved.data.email, "alpha@example.com");
          assert.equal(moved.data.pending_email, "beta@example.com");
          assert.equal(moved.data.email_verification_sent, true);
          const betaLetter = lastLetter("beta@example.com");
          assert.ok(betaLetter);

          // Saving another field with the same pending address must not re-send.
          const lettersBefore = letters.length;
          const duplicateSave = await apiRequest(emailSrv.baseUrl, "PATCH", "/api/auth/me", {
            jar,
            body: {
              email: "beta@example.com",
              bio: "Готовлюсь к контрольной",
              current_password: "CorrectHorseBattery42!",
            },
          });
          assert.equal(duplicateSave.status, 200);
          assert.equal(letters.length, lettersBefore, "no second letter for the same address");

          // Resending is throttled, then allowed after the cooldown.
          const tooSoon = await apiRequest(emailSrv.baseUrl, "POST", "/api/auth/me/email/resend", {
            jar,
            body: {},
          });
          assert.equal(tooSoon.status, 429);
          assert.equal(tooSoon.data.code, "EMAIL_VERIFICATION_TOO_SOON");
          assert.ok(Number(tooSoon.data.retry_after) >= 1);
          emailSrv.db
            .prepare("UPDATE email_verifications SET created_at = ? WHERE user_id = ?")
            .run(new Date(Date.now() - 5 * 60 * 1000).toISOString(), registered.data.id);
          const resent = await apiRequest(emailSrv.baseUrl, "POST", "/api/auth/me/email/resend", {
            jar,
            body: { lang: "en" },
          });
          assert.equal(resent.status, 200);
          assert.equal(resent.data.pending_email, "beta@example.com");
          const betaAgain = lastLetter("beta@example.com");
          assert.ok(betaAgain);
          // Only the newest letter works; the older code is closed.
          assert.equal((await verify(jar, betaLetter!.code)).status, 400);
          assert.equal((await verify(jar, betaAgain!.code)).status, 200);

          // An abandoned address can be dropped, and its letter dies with it.
          const third = await changeEmail(jar, "gamma@example.com");
          assert.equal(third.data.pending_email, "gamma@example.com");
          const gammaLetter = lastLetter("gamma@example.com");
          assert.ok(gammaLetter);
          const cancelled = await apiRequest(emailSrv.baseUrl, "POST", "/api/auth/me/email/cancel", {
            jar,
            body: {},
          });
          assert.equal(cancelled.status, 200);
          const afterCancel = await apiRequest(emailSrv.baseUrl, "GET", "/api/auth/me", { jar });
          assert.equal(afterCancel.data.pending_email, undefined);
          assert.equal(afterCancel.data.email, "beta@example.com");
          assert.equal((await verify(jar, gammaLetter!.code)).status, 400);

          // Brute force: eight wrong entries close the request.
          const fourth = await changeEmail(jar, "delta@example.com");
          assert.equal(fourth.data.pending_email, "delta@example.com");
          const deltaLetter = lastLetter("delta@example.com");
          assert.ok(deltaLetter);
          const miss = deltaLetter!.code === "123456" ? "654321" : "123456";
          let locked: { status: number; data: any } | null = null;
          for (let attempt = 0; attempt < 8; attempt += 1) {
            locked = await verify(jar, miss);
          }
          assert.equal(locked!.status, 429);
          assert.equal(locked!.data.code, "EMAIL_CODE_LOCKED");
          // Even the correct code is useless once the request is closed.
          assert.equal((await verify(jar, deltaLetter!.code)).status, 400);
        } finally {
          await emailSrv.close();
        }
      }
    );

    await runStep(
      "Password reset needs a confirmed address and an expired reservation frees the mailbox",
      async () => {
        const letters: Array<{ email: string; code: string; link: string }> = [];
        const resetCodes: Array<{ email: string; code: string }> = [];
        const guardSrv = await startTestServer(path.join(tmpDir, "email_reset_guard.sqlite"), {
          enableRateLimit: false,
          onResetCodeGenerated: (email, code) => resetCodes.push({ email, code }),
          onEmailVerificationCode: (email, code, link) => letters.push({ email, code, link }),
        });
        const tokenOf = (email: string) => {
          const entry = [...letters].reverse().find((item) => item.email === email);
          assert.ok(entry, `no letter for ${email}`);
          return new URL(entry!.link).searchParams.get("verify_email")!;
        };

        try {
          // An address that was never confirmed must not receive reset codes:
          // the code would go to whoever owns that mailbox.
          const victimJar = new CookieJar();
          const victim = await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/register", {
            jar: victimJar,
            body: {
              username: "reset_victim",
              password: "CorrectHorseBattery42!",
              email: "victim@example.com",
            },
          });
          assert.equal(victim.status, 201);
          const unconfirmedRequest = await apiRequest(
            guardSrv.baseUrl,
            "POST",
            "/api/auth/password-reset/request",
            { body: { email: "victim@example.com", lang: "ru" } }
          );
          assert.equal(unconfirmedRequest.status, 200, "the answer stays uniform");
          assert.equal(resetCodes.length, 0, "no code is sent to an unconfirmed address");
          const unconfirmedConfirm = await apiRequest(
            guardSrv.baseUrl,
            "POST",
            "/api/auth/password-reset/confirm",
            { body: { email: "victim@example.com", code: "123456", new_password: "BrandNewCorrectHorse2026!" } }
          );
          assert.equal(unconfirmedConfirm.status, 400);
          assert.equal(unconfirmedConfirm.data.code, "INVALID_RESET_CODE");

          // After the confirmation the same request delivers a code.
          const confirmedLink = await apiRequest(
            guardSrv.baseUrl,
            "POST",
            "/api/auth/email/verify-link",
            { body: { token: tokenOf("victim@example.com") } }
          );
          assert.equal(confirmedLink.status, 200);
          assert.equal(confirmedLink.data.verified, true);
          await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/password-reset/request", {
            body: { email: "victim@example.com", lang: "ru" },
          });
          assert.equal(resetCodes.length, 1);
          assert.equal(resetCodes[0].email, "victim@example.com");

          // While a replacement address waits for its code the confirmed one
          // keeps working: a typo in the new address must not lock the person out.
          const movedOn = await apiRequest(guardSrv.baseUrl, "PATCH", "/api/auth/me", {
            jar: victimJar,
            body: { email: "victim2@example.com", current_password: "CorrectHorseBattery42!" },
          });
          assert.equal(movedOn.status, 200);
          assert.equal(movedOn.data.email, "victim@example.com");
          assert.equal(movedOn.data.pending_email, "victim2@example.com");
          resetCodes.length = 0;
          await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/password-reset/request", {
            body: { email: "victim@example.com", lang: "ru" },
          });
          await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/password-reset/request", {
            body: { email: "victim2@example.com", lang: "ru" },
          });
          assert.deepEqual(
            resetCodes.map((entry) => entry.email),
            ["victim@example.com"],
            "only the confirmed address receives recovery codes"
          );

          // A malformed link is rejected without touching any account.
          const garbageLink = await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/email/verify-link", {
            body: { token: "not-a-token" },
          });
          assert.equal(garbageLink.status, 400);
          assert.equal(garbageLink.data.code, "INVALID_EMAIL_CODE");

          // A typo reserves the address only while its letter is alive; once it
          // expires the real owner can register normally.
          const typo = await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/register", {
            body: {
              username: "typo_owner",
              password: "CorrectHorseBattery42!",
              email: "late@example.com",
            },
          });
          assert.equal(typo.status, 201);
          guardSrv.db
            .prepare("UPDATE email_verifications SET expires_at = ? WHERE user_id = ?")
            .run(new Date(Date.now() - 60_000).toISOString(), typo.data.id);
          const expiredLink = await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/email/verify-link", {
            body: { token: tokenOf("late@example.com") },
          });
          assert.equal(expiredLink.status, 400);
          assert.equal(expiredLink.data.code, "EMAIL_CODE_EXPIRED");

          const realOwner = await apiRequest(guardSrv.baseUrl, "POST", "/api/auth/register", {
            body: {
              username: "late_owner",
              password: "CorrectHorseBattery42!",
              email: "late@example.com",
            },
          });
          assert.equal(realOwner.status, 201, "an expired reservation no longer blocks the mailbox");
          assert.equal(realOwner.data.pending_email, "late@example.com");
        } finally {
          await guardSrv.close();
        }
      }
    );
    console.log("\n7. SQLite WAL Persistence, Cleanup Hygiene & Cascade FK Delete");

    await runStep("Expired session & OTP cleanup removes stale records only", () => {
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      srv.db
        .prepare(
          "INSERT INTO sessions (id, session_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run("sid_expired", "sess_expired", ownerId, pastIso, pastIso);

      // A letter that can no longer be confirmed is dead weight as well.
      srv.db
        .prepare(
          `INSERT INTO email_verifications
             (id, user_id, email, code_hash, token_hash, attempts, created_at, expires_at, used_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)`
        )
        .run(
          "emv_expired",
          ownerId,
          "expired@school.ru",
          "0".repeat(64),
          "f".repeat(64),
          pastIso,
          pastIso
        );

      const { deletedSessions, deletedResetCodes, deletedEmailVerifications } =
        cleanupExpiredAuthRecords(srv.db);
      assert.ok(deletedSessions >= 1);
      assert.ok(deletedResetCodes >= 1);
      assert.ok(deletedEmailVerifications >= 1);

      const expiredGone = srv.db
        .prepare("SELECT id FROM sessions WHERE id = 'sid_expired'")
        .get();
      assert.equal(expiredGone, undefined);
      assert.equal(
        srv.db.prepare("SELECT id FROM email_verifications WHERE id = 'emv_expired'").get(),
        undefined
      );
    });

    await runStep("WAL persistence survives full server restart", async () => {
      await srv.close();
      srv = await startTestServer(dbPath, { enableRateLimit: false });

      // Owner session & classroom data survived restart
      const me = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: ownerJar });
      assert.equal(me.status, 200);
      assert.equal(me.data.id, ownerId);

      const eventsAfterRestart = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/events`,
        { jar: ownerJar }
      );
      assert.equal(eventsAfterRestart.status, 200);
      assert.equal(eventsAfterRestart.data.length, 4);

      const boardAfterRestart = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classroomId}/board`,
        { jar: ownerJar }
      );
      assert.equal(boardAfterRestart.status, 200);
      assert.equal(boardAfterRestart.data.length, 3);
    });

    await runStep("Deleting classroom cascades to every class-scoped row via SQLite FK", async () => {
      const adminUserId = (
        srv.db.prepare("SELECT id FROM users WHERE username = 'class_admin'").get() as {
          id: string;
        }
      ).id;
      const nowIso = new Date().toISOString();
      const cascadeEventId = "ev_cascade_check";
      const cascadeMessageId = "msg_cascade_check";

      // Seed one row in every class-scoped child table, including tables that
      // are easy to forget because they are not touched by the delete route
      // (reactions, cancellation tombstones, RSVP/reminder ledgers).
      srv.db.transaction(() => {
        srv.db
          .prepare(
            `INSERT INTO events
               (id, classroom_id, creator_id, title, starts_at, ends_at, created_at, updated_at,
                color, event_type, audience, sequence, reminder_minutes, reminder_channels)
             VALUES (?, ?, ?, 'Каскадная проверка', ?, ?, ?, ?, 'zinc', 'general', 'class', 0, NULL, 'push')`
          )
          .run(
            cascadeEventId,
            classroomId,
            ownerId,
            "2027-01-10T09:00:00.000Z",
            "2027-01-10T10:00:00.000Z",
            nowIso,
            nowIso
          );
        srv.db
          .prepare(
            "INSERT INTO event_recipients (event_id, user_id, created_at) VALUES (?, ?, ?)"
          )
          .run(cascadeEventId, adminUserId, nowIso);
        srv.db
          .prepare(
            "INSERT INTO event_rsvps (event_id, user_id, status, updated_at) VALUES (?, ?, 'going', ?)"
          )
          .run(cascadeEventId, adminUserId, nowIso);
        srv.db
          .prepare(
            `INSERT INTO event_reminder_deliveries
               (event_id, user_id, offset_minutes, channel, sent_at)
             VALUES (?, ?, 30, 'push', ?)`
          )
          .run(cascadeEventId, adminUserId, nowIso);
        srv.db
          .prepare(
            `INSERT INTO event_cancellations
               (uid, classroom_id, title, starts_at, ends_at, sequence, audience, recipient_ids, canceled_at)
             VALUES ('event-cascade@test', ?, 'Отменённое', ?, ?, 1, 'class', '', ?)`
          )
          .run(
            classroomId,
            "2027-01-10T09:00:00.000Z",
            "2027-01-10T10:00:00.000Z",
            nowIso
          );
        srv.db
          .prepare(
            "INSERT INTO messages (id, classroom_id, sender_id, body, created_at) VALUES (?, ?, ?, 'История', ?)"
          )
          .run(cascadeMessageId, classroomId, ownerId, nowIso);
        srv.db
          .prepare(
            "INSERT INTO class_message_reactions (message_id, user_id, reaction, created_at) VALUES (?, ?, 'like', ?)"
          )
          .run(cascadeMessageId, adminUserId, nowIso);
        srv.db
          .prepare(
            "INSERT INTO chat_read_state (user_id, classroom_id, last_read_at) VALUES (?, ?, ?)"
          )
          .run(adminUserId, classroomId, nowIso);
        srv.db
          .prepare(
            "INSERT INTO class_chat_mutes (user_id, classroom_id, sender_id, created_at) VALUES (?, ?, ?, ?)"
          )
          .run(adminUserId, classroomId, ownerId, nowIso);
        srv.db
          .prepare(
            `INSERT INTO class_board_items
               (id, classroom_id, creator_id, kind, title, body, date_at, color, pinned, x, y, z, created_at, updated_at)
             VALUES ('bi_cascade_check', ?, ?, 'note', 'Каскад', NULL, NULL, 'zinc', 0, 24, 24, 50, ?, ?)`
          )
          .run(classroomId, ownerId, nowIso, nowIso);
      })();

      const ownerFeed = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: ownerJar,
      });
      assert.equal(ownerFeed.status, 201);
      assert.equal((await apiRequest(srv.baseUrl, "GET", ownerFeed.data.path)).status, 200);

      const delRes = await apiRequest(srv.baseUrl, "DELETE", `/api/classrooms/${classroomId}`, {
        jar: ownerJar,
      });
      assert.equal(delRes.status, 200);

      // The feed token is user-scoped and survives, but with no classrooms left
      // there is nothing to publish: subscribers get 404, not cancellations.
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", ownerFeed.data.path)).status,
        404
      );

      const count = (sql: string, ...params: unknown[]) =>
        (srv.db.prepare(sql).get(...params) as { c: number }).c;
      assert.equal(count("SELECT COUNT(*) AS c FROM classrooms WHERE id = ?", classroomId), 0);
      assert.equal(count("SELECT COUNT(*) AS c FROM members WHERE classroom_id = ?", classroomId), 0);
      assert.equal(count("SELECT COUNT(*) AS c FROM events WHERE classroom_id = ?", classroomId), 0);
      assert.equal(count("SELECT COUNT(*) AS c FROM event_recipients WHERE event_id = ?", cascadeEventId), 0);
      assert.equal(count("SELECT COUNT(*) AS c FROM event_rsvps WHERE event_id = ?", cascadeEventId), 0);
      assert.equal(
        count("SELECT COUNT(*) AS c FROM event_reminder_deliveries WHERE event_id = ?", cascadeEventId),
        0
      );
      assert.equal(
        count("SELECT COUNT(*) AS c FROM event_cancellations WHERE classroom_id = ?", classroomId),
        0
      );
      assert.equal(count("SELECT COUNT(*) AS c FROM messages WHERE classroom_id = ?", classroomId), 0);
      assert.equal(
        count("SELECT COUNT(*) AS c FROM class_message_reactions WHERE message_id = ?", cascadeMessageId),
        0
      );
      assert.equal(count("SELECT COUNT(*) AS c FROM chat_read_state WHERE classroom_id = ?", classroomId), 0);
      assert.equal(count("SELECT COUNT(*) AS c FROM class_chat_mutes WHERE classroom_id = ?", classroomId), 0);
      assert.equal(
        count("SELECT COUNT(*) AS c FROM class_board_items WHERE classroom_id = ?", classroomId),
        0
      );
      // User-scoped data must survive: deleting a class is not account deletion.
      assert.ok(count("SELECT COUNT(*) AS c FROM users WHERE id = ?", ownerId) > 0);
    });

    console.log("\n8. Rate Limiting Protection");

    await runStep("Sliding-window rate limiter enforces 429 RATE_LIMITED on login flood", async () => {
      const rlDbPath = path.join(tmpDir, "rl_test.sqlite");
      const rlSrv = await startTestServer(rlDbPath, { enableRateLimit: true });
      try {
        let got429 = false;
        let retryAfter: string | null = null;
        for (let i = 0; i < 25; i++) {
          const r = await apiRequest(rlSrv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "nobody", password: "wrongpassword" },
          });
          if (r.status === 429) {
            assert.equal(r.data.code, "RATE_LIMITED");
            retryAfter = r.res.headers.get("retry-after");
            got429 = true;
            break;
          }
        }
        assert.equal(got429, true, "Expected 429 RATE_LIMITED after exceeding login burst limit");
        assert.ok(retryAfter && Number(retryAfter) > 0, "Expected positive Retry-After header");
      } finally {
        await rlSrv.close();
      }

      // Credential stuffing with a fresh username on every attempt must also be
      // stopped: failures are budgeted per IP, independently of the username.
      // Small overridden budgets keep this test fast. The production defaults
      // are deliberately NAT-friendly (200 failures / 600 attempts per 15 min).
      const failDbPath = path.join(tmpDir, "failed_login_ip_test.sqlite");
      const failSrv = await startTestServer(failDbPath, {
        enableRateLimit: true,
        rateLimitOverrides: {
          loginFailure: { windowMs: 15 * 60 * 1000, max: 4 },
          login: { windowMs: 15 * 60 * 1000, max: 1000 },
        },
      });
      try {
        await apiRequest(failSrv.baseUrl, "POST", "/api/auth/register", {
          body: { username: "rate_victim", password: "CorrectHorseBattery42!" },
        });

        let failure429 = false;
        let failureRetryAfter: string | null = null;
        for (let i = 0; i < 8; i++) {
          const r = await apiRequest(failSrv.baseUrl, "POST", "/api/auth/login", {
            body: { username: `credential_${i}`, password: "wrongpassword" },
          });
          if (r.status === 429) {
            assert.equal(r.data.code, "RATE_LIMITED");
            failureRetryAfter = r.res.headers.get("retry-after");
            failure429 = true;
            break;
          }
          assert.equal(r.status, 401);
        }
        assert.equal(
          failure429,
          true,
          "Expected 429 after the per-IP failed-credential budget was exhausted"
        );
        assert.ok(
          failureRetryAfter && Number(failureRetryAfter) > 0,
          "Expected positive Retry-After on the failure lockout"
        );

        // Soft NAT policy: only wrong passwords exhaust the budget. A correct
        // password from a shared school IP must still sign in even when other
        // people on that IP have been guessing.
        const correctWhileLocked = await apiRequest(failSrv.baseUrl, "POST", "/api/auth/login", {
          body: { username: "rate_victim", password: "CorrectHorseBattery42!" },
        });
        assert.equal(correctWhileLocked.status, 200);
      } finally {
        await failSrv.close();
      }
    });

    console.log("\n9. Proxy Trust, HSTS, Payload Limits, Schema & NAT-friendly Rate Limits");

    await runStep("HSTS and Secure cookies only behind a trusted HTTPS proxy", async () => {
      const proxyDbPath = path.join(tmpDir, "proxy_test.sqlite");
      const savedTrustProxy = process.env.TRUST_PROXY;

      process.env.TRUST_PROXY = "1";
      const proxySrv = await startTestServer(proxyDbPath, { enableRateLimit: false });
      try {
        // Registrations do not need cookies, but login exposes cookie flags.
        await apiRequest(proxySrv.baseUrl, "POST", "/api/auth/register", {
          body: { username: "proxy_user", password: "CorrectHorseBattery42!" },
        });
        const login = await apiRequest(proxySrv.baseUrl, "POST", "/api/auth/login", {
          body: { username: "proxy_user", password: "CorrectHorseBattery42!" },
          headers: { "X-Forwarded-Proto": "https" },
        });
        assert.equal(login.status, 200);
        const setCookie = login.res.headers.getSetCookie().join("; ");
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /Secure/i);

        const httpsHealth = await apiRequest(proxySrv.baseUrl, "GET", "/api/health", {
          headers: { "X-Forwarded-Proto": "https" },
        });
        assert.match(
          httpsHealth.res.headers.get("strict-transport-security") || "",
          /max-age=\d+/i
        );
        const httpHealth = await apiRequest(proxySrv.baseUrl, "GET", "/api/health");
        assert.equal(httpHealth.res.headers.get("strict-transport-security"), null);

        // The same-origin check compares scheme + full Host, so an HTTPS
        // Origin is accepted only when the trusted proxy says the request is HTTPS.
        const httpsOrigin = proxySrv.baseUrl.replace("http:", "https:");
        const securePreflight = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: { Origin: httpsOrigin, "X-Forwarded-Proto": "https" },
        });
        assert.equal(securePreflight.status, 204);
        // TLS may terminate on a front proxy while Node receives plain HTTP.
        // An HTTPS Origin for the same Host must be accepted, otherwise every
        // API call behind such a proxy fails with CORS_REJECTED.
        const tlsTerminated = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: { Origin: httpsOrigin },
        });
        assert.equal(tlsTerminated.status, 204);

        // The allowance is one-way: an HTTP Origin must not reach an API that
        // the proxy reports as HTTPS (no downgrade bypass).
        const downgrade = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: { Origin: proxySrv.baseUrl, "X-Forwarded-Proto": "https" },
        });
        assert.equal(downgrade.status, 403);
        assert.equal(downgrade.data.code, "CORS_REJECTED");

        // When the proxy rewrites Host for the upstream, X-Forwarded-Host
        // restores the public host used by the browser's Origin.
        const forwardedHost = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: {
            Origin: "https://calendar.example",
            "X-Forwarded-Host": "calendar.example",
            "X-Forwarded-Proto": "https",
          },
        });
        assert.equal(forwardedHost.status, 204);

        // The same rule must cover real mutations, not only OPTIONS preflights.
        const tlsTerminatedLogin = await apiRequest(proxySrv.baseUrl, "POST", "/api/auth/login", {
          headers: { Origin: httpsOrigin },
          body: { username: "proxy_user", password: "CorrectHorseBattery42!" },
        });
        assert.equal(tlsTerminatedLogin.status, 200);

        // Exact allowlist entries cover deployments where a shared proxy
        // rewrites Host and the public origin cannot be inferred.
        process.env.ALLOWED_ORIGINS = "https://calendar.example, https://sub.calendar.example/";
        const allowlisted = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: { Origin: "https://sub.calendar.example" },
        });
        assert.equal(allowlisted.status, 204);
        const notAllowlisted = await apiRequest(proxySrv.baseUrl, "OPTIONS", "/api/auth/me", {
          headers: { Origin: "https://evil-attacker.example" },
        });
        assert.equal(notAllowlisted.status, 403);
        delete process.env.ALLOWED_ORIGINS;
      } finally {
        await proxySrv.close();
      }

      // Directly exposed port: spoofed X-Forwarded-* headers must be ignored.
      process.env.TRUST_PROXY = "0";
      const directSrv = await startTestServer(path.join(tmpDir, "direct_test.sqlite"), {
        enableRateLimit: false,
      });
      try {
        await apiRequest(directSrv.baseUrl, "POST", "/api/auth/register", {
          body: { username: "direct_user", password: "CorrectHorseBattery42!" },
        });
        const spoofed = await apiRequest(directSrv.baseUrl, "POST", "/api/auth/login", {
          body: { username: "direct_user", password: "CorrectHorseBattery42!" },
          headers: { "X-Forwarded-Proto": "https" },
        });
        assert.equal(spoofed.status, 200);
        assert.doesNotMatch(spoofed.res.headers.getSetCookie().join("; "), /Secure/i);
        const spoofedHealth = await apiRequest(directSrv.baseUrl, "GET", "/api/health", {
          headers: { "X-Forwarded-Proto": "https" },
        });
        assert.equal(spoofedHealth.res.headers.get("strict-transport-security"), null);

        // Direct HTTP with an upstream TLS terminator and TRUST_PROXY=0: the
        // public page is HTTPS, Node sees HTTP. Same-host upgrade must pass
        // even though X-Forwarded-Proto is deliberately ignored for cookies.
        const directTlsTerminated = await apiRequest(
          directSrv.baseUrl,
          "OPTIONS",
          "/api/auth/me",
          { headers: { Origin: directSrv.baseUrl.replace("http:", "https:") } }
        );
        assert.equal(directTlsTerminated.status, 204);

        // But a cross-host Origin is still rejected.
        const directCrossHost = await apiRequest(
          directSrv.baseUrl,
          "OPTIONS",
          "/api/auth/me",
          { headers: { Origin: "https://evil-attacker.example" } }
        );
        assert.equal(directCrossHost.status, 403);

        // An X-Forwarded-Host value must not override Host when proxy trust is
        // off; otherwise a direct client could spoof the expected origin.
        const spoofedForwardedHost = await apiRequest(
          directSrv.baseUrl,
          "OPTIONS",
          "/api/auth/me",
          {
            headers: {
              Origin: "https://calendar.example",
              "X-Forwarded-Host": "calendar.example",
              "X-Forwarded-Proto": "https",
            },
          }
        );
        assert.equal(spoofedForwardedHost.status, 403);
        assert.equal(spoofedForwardedHost.data.code, "CORS_REJECTED");
      } finally {
        await directSrv.close();
        if (savedTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = savedTrustProxy;
      }
    });

    await runStep(
      "PUBLIC_ORIGIN=https marks the session Secure when the edge terminates TLS",
      async () => {
        // Tunnel or provider proxy: the browser speaks HTTPS to the edge, the
        // edge forwards plain HTTP and may not send X-Forwarded-Proto at all.
        // PUBLIC_ORIGIN is the operator's statement that the public address is
        // https, so the cookie must be Secure and HSTS may be advertised.
        const edgeDbPath = path.join(tmpDir, "edge_tls_test.sqlite");
        const savedTrustProxy = process.env.TRUST_PROXY;
        const savedPublicOrigin = process.env.PUBLIC_ORIGIN;
        process.env.TRUST_PROXY = "1";
        process.env.PUBLIC_ORIGIN = "https://edge.calendar.example";
        const edgeSrv = await startTestServer(edgeDbPath, { enableRateLimit: false });
        try {
          await apiRequest(edgeSrv.baseUrl, "POST", "/api/auth/register", {
            body: { username: "edge_user", password: "CorrectHorseBattery42!" },
          });
          const login = await apiRequest(edgeSrv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "edge_user", password: "CorrectHorseBattery42!" },
          });
          assert.equal(login.status, 200);
          const setCookie = login.res.headers.getSetCookie().join("; ");
          assert.match(setCookie, /HttpOnly/i);
          assert.match(setCookie, /Secure/i);
          assert.match(setCookie, /SameSite=Strict/i);

          // No X-Forwarded-Proto: the declaration alone must be enough.
          const health = await apiRequest(edgeSrv.baseUrl, "GET", "/api/health");
          assert.match(
            health.res.headers.get("strict-transport-security") || "",
            /max-age=\d+/i
          );

          // An http public origin must not be escalated to Secure cookies.
          process.env.PUBLIC_ORIGIN = "http://edge.calendar.example";
          const plainSrv = await startTestServer(
            path.join(tmpDir, "edge_plain_test.sqlite"),
            { enableRateLimit: false }
          );
          try {
            const healthPlain = await apiRequest(plainSrv.baseUrl, "GET", "/api/health");
            assert.equal(healthPlain.res.headers.get("strict-transport-security"), null);
          } finally {
            await plainSrv.close();
          }
        } finally {
          await edgeSrv.close();
          if (savedTrustProxy === undefined) delete process.env.TRUST_PROXY;
          else process.env.TRUST_PROXY = savedTrustProxy;
          if (savedPublicOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
          else process.env.PUBLIC_ORIGIN = savedPublicOrigin;
        }
      }
    );

    await runStep("TRUST_PROXY rejects values that would break client IPs", () => {
      // Fail closed on the documented forms…
      const savedEnv = process.env.TRUST_PROXY;
      delete process.env.TRUST_PROXY;
      assert.equal(resolveTrustProxy(), false, "an unset variable disables proxy trust");
      if (savedEnv === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = savedEnv;
      assert.equal(resolveTrustProxy(""), false);
      assert.equal(resolveTrustProxy("0"), false);
      assert.equal(resolveTrustProxy("false"), false);
      assert.equal(resolveTrustProxy("1"), 1);
      assert.equal(resolveTrustProxy("true"), 1);
      assert.equal(resolveTrustProxy("3"), 3);
      assert.equal(resolveTrustProxy("loopback"), "loopback");
      assert.equal(resolveTrustProxy("172.16.0.0/12, 10.0.0.0/8"), "172.16.0.0/12,10.0.0.0/8");
      assert.equal(resolveTrustProxy("::1/128"), "::1/128");

      // …and refuse anything else instead of passing it to Express as-is.
      for (const broken of [
        "2 proxies",
        "yes please",
        "on maybe",
        "127.0.0.0/99",
        "10.0.0.0/8, nope",
        "0.0.0.0/0",
        "::/0",
        "abc",
      ]) {
        assert.throws(
          () => resolveTrustProxy(broken),
          /TRUST_PROXY/,
          `${broken} must not silently degrade IP detection`
        );
      }
    });

    await runStep("Invite codes are handed out only to managers", async () => {
      const inviteSrv = await startTestServer(path.join(tmpDir, "invite_visibility.sqlite"), {
        enableRateLimit: false,
      });
      const register = async (jar: CookieJar, username: string) => {
        const res = await apiRequest(inviteSrv.baseUrl, "POST", "/api/auth/register", {
          jar,
          body: { username, password: "CorrectHorseBattery42!" },
        });
        assert.equal(res.status, 201);
      };
      try {
        const ownerJar = new CookieJar();
        const memberJar = new CookieJar();
        const adminJar = new CookieJar();
        await register(ownerJar, "invite_owner");
        await register(memberJar, "invite_member");
        await register(adminJar, "invite_admin");

        const created = await apiRequest(inviteSrv.baseUrl, "POST", "/api/classrooms", {
          jar: ownerJar,
          body: { name: "Видимость кода" },
        });
        assert.equal(created.status, 201);
        const classroomId = created.data.id as string;
        const inviteCode = created.data.invite_code as string;
        assert.match(inviteCode, /^[A-Z0-9]{6}$/, "the owner gets the code");

        for (const jar of [memberJar, adminJar]) {
          const joined = await apiRequest(inviteSrv.baseUrl, "POST", "/api/classrooms/join", {
            jar,
            body: { invite_code: inviteCode },
          });
          assert.equal(joined.status, 200);
          assert.equal(joined.data.invite_code, undefined, "a joiner is not handed the key");
        }

        // Promote the third account: a manager may pass the code on.
        const members = await apiRequest(
          inviteSrv.baseUrl,
          "GET",
          `/api/classrooms/${classroomId}/members`,
          { jar: ownerJar }
        );
        const ownerId = (
          inviteSrv.db.prepare("SELECT id FROM users WHERE username = ?").get("invite_owner") as {
            id: string;
          }
        ).id;
        const rows = members.data as Array<{ id: string; user_id: string; username: string }>;
        const adminRow = rows.find((row) => row.username === "invite_admin");
        assert.ok(adminRow, "the joined member is listed");
        assert.ok(rows.some((row) => row.user_id === ownerId), "the owner is listed too");
        const promoted = await apiRequest(
          inviteSrv.baseUrl,
          "PATCH",
          `/api/classrooms/${classroomId}/members/${adminRow!.id}`,
          { jar: ownerJar, body: { role: "admin" } }
        );
        assert.equal(promoted.status, 200);

        const ownerView = await apiRequest(
          inviteSrv.baseUrl,
          "GET",
          `/api/classrooms/${classroomId}`,
          { jar: ownerJar }
        );
        assert.equal(ownerView.data.invite_code, inviteCode);

        const memberView = await apiRequest(
          inviteSrv.baseUrl,
          "GET",
          `/api/classrooms/${classroomId}`,
          { jar: memberJar }
        );
        assert.equal(memberView.status, 200);
        assert.equal(memberView.data.invite_code, undefined, "a member cannot read the key");
        assert.equal(memberView.data.user_role, "member");

        const memberList = await apiRequest(inviteSrv.baseUrl, "GET", "/api/classrooms", {
          jar: memberJar,
        });
        const listedForMember = (memberList.data as Array<{ invite_code?: string }>)[0];
        assert.equal(listedForMember.invite_code, undefined, "the list must not leak it either");

        const ownerList = await apiRequest(inviteSrv.baseUrl, "GET", "/api/classrooms", {
          jar: ownerJar,
        });
        assert.equal((ownerList.data as Array<{ invite_code?: string }>)[0].invite_code, inviteCode);
      } finally {
        await inviteSrv.close();
      }
    });

    await runStep("A rejected email change leaves the rest of the profile untouched", async () => {
      const txSrv = await startTestServer(path.join(tmpDir, "profile_tx.sqlite"), {
        enableRateLimit: false,
        onEmailVerificationCode: () => {},
      });
      try {
        const jar = new CookieJar();
        await apiRequest(txSrv.baseUrl, "POST", "/api/auth/register", {
          jar,
          body: { username: "tx_user", password: "CorrectHorseBattery42!" },
        });

        // Make the pending-email write fail exactly where a race would: the
        // profile row is updated, then the unique slot turns out to be taken.
        txSrv.db.exec(`
          CREATE TRIGGER test_pending_conflict BEFORE UPDATE OF pending_email ON users
          WHEN NEW.pending_email = 'blocked@example.com'
          BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: users.pending_email'); END;
        `);

        const res = await apiRequest(txSrv.baseUrl, "PATCH", "/api/auth/me", {
          jar,
          body: {
            display_name: "Новое имя",
            email: "blocked@example.com",
            current_password: "CorrectHorseBattery42!",
          },
        });
        assert.equal(res.status, 400);
        assert.equal(res.data.code, "EMAIL_TAKEN");

        const row = txSrv.db
          .prepare("SELECT display_name, email, pending_email FROM users WHERE username = ?")
          .get("tx_user") as {
          display_name: string | null;
          email: string | null;
          pending_email: string | null;
        };
        assert.notEqual(row.display_name, "Новое имя", "the rejected request must not be half-applied");
        assert.equal(row.email, null);
        assert.equal(row.pending_email, null);
      } finally {
        await txSrv.close();
      }
    });

    await runStep("Wrong feed tokens are logged once per address and never printed", async () => {
      const warnings: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        warnings.push(args.map((value) => String(value)).join(" "));
      };
      const feedSrv = await startTestServer(path.join(tmpDir, "feed_log.sqlite"), {
        enableRateLimit: false,
      });
      try {
        // A wrong token is worth one line in the journal…
        const guess = "A".repeat(24);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const res = await apiRequest(feedSrv.baseUrl, "GET", `/ics/${guess}${attempt}.ics`);
          assert.equal(res.status, 404);
        }

        // …but a scanner must not be able to turn every guess into a log line.
        const logger = createFeedMissLogger(60_000);
        warnings.length = 0;
        logger.note("203.0.113.9", "тест", 1_000);
        logger.note("203.0.113.9", "тест", 2_000);
        logger.note("203.0.113.9", "тест", 30_000);
        assert.equal(warnings.length, 1, "one line per address per minute");
        logger.note("203.0.113.9", "тест", 61_000);
        assert.equal(warnings.length, 2, "the next window logs again");
        logger.note("198.51.100.7", "тест", 61_000);
        assert.equal(warnings.length, 3, "another address has its own budget");

        // The token is the secret: it must never appear in the log line.
        assert.ok(
          warnings.every((line) => !line.includes(guess)),
          "the token itself must never reach the log"
        );
        assert.ok(
          warnings.every((line) => line.startsWith("[ICS]")),
          "the line is greppable"
        );

        // The bounded map must not grow without limit.
        const bounded = createFeedMissLogger(60_000, 3);
        for (let i = 0; i < 10; i += 1) bounded.note(`10.0.0.${i}`, "тест", i * 90_000);
        assert.ok(bounded.size() <= 3, "the throttle map is bounded");
      } finally {
        console.warn = originalWarn;
        await feedSrv.close();
      }
    });

    await runStep("Oversized JSON bodies return 413 PAYLOAD_TOO_LARGE", async () => {
      const bigDbPath = path.join(tmpDir, "body_limit_test.sqlite");
      const bigSrv = await startTestServer(bigDbPath, { enableRateLimit: false });
      try {
        const big = await apiRequest(bigSrv.baseUrl, "POST", "/api/auth/login", {
          body: { username: "x".repeat(300_000), password: "y" },
        });
        assert.equal(big.status, 413);
        assert.equal(big.data.code, "PAYLOAD_TOO_LARGE");

        // Compressed request bodies are rejected instead of inflated: gzip
        // bombs must not turn into CPU amplification before rate limiting.
        const compressed = await apiRequest(bigSrv.baseUrl, "POST", "/api/auth/login", {
          headers: { "Content-Encoding": "gzip" },
          body: { username: "compressed_user", password: "CorrectHorseBattery42!" },
        });
        assert.equal(compressed.status, 415);
        assert.equal(compressed.data.code, "UNSUPPORTED_ENCODING");
      } finally {
        await bigSrv.close();
      }
    });

    await runStep("SQLite CHECK constraint rejects invalid member roles", async () => {
      const schemaDbPath = path.join(tmpDir, "schema_test.sqlite");
      const schemaSrv = await startTestServer(schemaDbPath, { enableRateLimit: false });
      try {
        const now = new Date().toISOString();
        schemaSrv.db
          .prepare(
            "INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .run("usr_schema_owner", "schema_owner", null, "x", now);
        schemaSrv.db
          .prepare(
            "INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .run("usr_schema_member", "schema_member", null, "x", now);
        schemaSrv.db
          .prepare(
            `INSERT INTO classrooms (id, name, description, owner_id, invite_code, is_closed, max_members, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`
          )
          .run("cr_schema", "Schema", null, "usr_schema_owner", "SCH001", now, now);

        assert.throws(() => {
          schemaSrv.db
            .prepare(
              "INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, ?, ?)"
            )
            .run("mem_x", "usr_schema_member", "cr_schema", "superadmin", now);
        }, /CHECK constraint failed/i);
      } finally {
        await schemaSrv.close();
      }
    });

    await runStep("Login rate limit is per username (school NAT friendly)", async () => {
      const natDbPath = path.join(tmpDir, "nat_rate_limit_test.sqlite");
      const natSrv = await startTestServer(natDbPath, { enableRateLimit: true });
      try {
        // 30 different students behind one public IP must not block each other.
        for (let i = 0; i < 30; i++) {
          const r = await apiRequest(natSrv.baseUrl, "POST", "/api/auth/login", {
            body: { username: `student_${i}`, password: "wrongpassword" },
          });
          assert.equal(r.status, 401, `student_${i} should not be rate limited by others`);
        }

        // A single account is still protected against brute force.
        let blocked = false;
        for (let i = 0; i < 25; i++) {
          const r = await apiRequest(natSrv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "student_0", password: "wrongpassword" },
          });
          if (r.status === 429) {
            assert.equal(r.data.code, "RATE_LIMITED");
            blocked = true;
            break;
          }
        }
        assert.equal(blocked, true, "Repeated attempts against one username must be limited");
      } finally {
        await natSrv.close();
      }
    });

    await runStep("Per-route budgets refuse only the flooded endpoint", async () => {
      const routeSrv = await startTestServer(path.join(tmpDir, "route_limits.sqlite"), {
        enableRateLimit: true,
        rateLimitOverrides: {
          apiRouteRead: { windowMs: 60_000, max: 2 },
          apiRouteWrite: { windowMs: 60_000, max: 2 },
          apiTotal: { windowMs: 60_000, max: 1000 },
          trafficTotal: { windowMs: 60_000, max: 2000 },
          apiAccount: { windowMs: 60_000, max: 500 },
          apiUpload: { windowMs: 15 * 60_000, max: 50 },
        },
      });
      try {
        for (let i = 0; i < 2; i++) {
          const ok = await apiRequest(routeSrv.baseUrl, "GET", "/api/health");
          assert.equal(ok.status, 200);
        }
        const blockedRead = await apiRequest(routeSrv.baseUrl, "GET", "/api/health");
        assert.equal(blockedRead.status, 429);
        assert.equal(blockedRead.data.code, "RATE_LIMITED");
        assert.ok(Number(blockedRead.res.headers.get("retry-after")) > 0);
        assert.equal(blockedRead.res.headers.get("cache-control"), "no-store");

        // Another endpoint, even the sibling legacy health URL, keeps working.
        assert.equal(
          (await apiRequest(routeSrv.baseUrl, "GET", "/api/auth/config")).status,
          200
        );
        assert.equal(
          (await apiRequest(routeSrv.baseUrl, "GET", "/api/auth/config")).status,
          200
        );
        const blockedConfig = await apiRequest(routeSrv.baseUrl, "GET", "/api/auth/config");
        assert.equal(blockedConfig.status, 429, "each GET route gets its own bucket");
        assert.equal((await apiRequest(routeSrv.baseUrl, "GET", "/health")).status, 200);

        // A write flood is isolated in exactly the same way.
        for (let i = 0; i < 2; i++) {
          assert.equal(
            (await apiRequest(routeSrv.baseUrl, "POST", "/api/auth/logout")).status,
            200
          );
        }
        const blockedWrite = await apiRequest(routeSrv.baseUrl, "POST", "/api/auth/logout");
        assert.equal(blockedWrite.status, 429);
        assert.equal(blockedWrite.data.code, "RATE_LIMITED");
        const loginStillWorks = await apiRequest(routeSrv.baseUrl, "POST", "/api/auth/login", {
          body: { username: "nobody_here", password: "wrongpassword" },
        });
        assert.equal(loginStillWorks.status, 401, "login is not punished for a logout flood");
      } finally {
        await routeSrv.close();
      }
    });

    await runStep("Global API budget stops cross-endpoint floods before JSON parsing", async () => {
      const totalSrv = await startTestServer(path.join(tmpDir, "api_total_limits.sqlite"), {
        enableRateLimit: true,
        rateLimitOverrides: {
          apiTotal: { windowMs: 60_000, max: 3 },
          apiRouteRead: { windowMs: 60_000, max: 100 },
          apiRouteWrite: { windowMs: 60_000, max: 100 },
          apiAccount: { windowMs: 60_000, max: 100 },
          trafficTotal: { windowMs: 60_000, max: 5 },
        },
      });
      try {
        assert.equal((await apiRequest(totalSrv.baseUrl, "GET", "/api/health")).status, 200);
        assert.equal((await apiRequest(totalSrv.baseUrl, "GET", "/api/auth/config")).status, 200);
        assert.equal((await apiRequest(totalSrv.baseUrl, "GET", "/api/health/db")).status, 200);

        const blocked = await apiRequest(totalSrv.baseUrl, "GET", "/api/auth/me");
        assert.equal(blocked.status, 429);
        assert.equal(blocked.data.code, "RATE_LIMITED");

        // The API-wide map does not throttle one non-API request...
        const spa = await apiRequest(totalSrv.baseUrl, "GET", "/");
        assert.equal(spa.status, 404, "no frontend is attached in this test server");
        // ...but the all-traffic ceiling still catches a static-file flood.
        const staticFlood = await apiRequest(totalSrv.baseUrl, "GET", "/");
        assert.equal(staticFlood.status, 429);
        assert.equal(staticFlood.data.code, "RATE_LIMITED");
      } finally {
        await totalSrv.close();
      }
    });

    await runStep("Large upload bodies are throttled before authentication and parsing", async () => {
      const uploadSrv = await startTestServer(path.join(tmpDir, "upload_limits.sqlite"), {
        enableRateLimit: true,
        rateLimitOverrides: {
          apiUpload: { windowMs: 15 * 60_000, max: 1 },
          apiTotal: { windowMs: 60_000, max: 1000 },
          apiRouteRead: { windowMs: 60_000, max: 100 },
          apiRouteWrite: { windowMs: 60_000, max: 100 },
          apiAccount: { windowMs: 60_000, max: 100 },
          trafficTotal: { windowMs: 60_000, max: 2000 },
        },
      });
      try {
        const first = await apiRequest(
          uploadSrv.baseUrl,
          "POST",
          "/api/classrooms/cr_missing/chat/messages",
          { body: { body: "probe" } }
        );
        assert.equal(first.status, 401, "the first probe reaches authentication");

        const blocked = await apiRequest(
          uploadSrv.baseUrl,
          "POST",
          "/api/classrooms/cr_missing/chat/messages",
          { body: { body: "probe" } }
        );
        assert.equal(blocked.status, 429);
        assert.equal(blocked.data.code, "RATE_LIMITED");

        const otherUploadPath = await apiRequest(
          uploadSrv.baseUrl,
          "POST",
          "/api/classrooms/cr_missing/schedule",
          { body: { date_at: "2026-01-01" } }
        );
        assert.equal(otherUploadPath.status, 429, "the 6 MB parser guard is shared per IP");

        assert.equal((await apiRequest(uploadSrv.baseUrl, "GET", "/api/health")).status, 200);
      } finally {
        await uploadSrv.close();
      }
    });

    await runStep("Per-account budget survives IP rotation and leaves anonymous APIs alone", async () => {
      const savedTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = "1";
      const accountSrv = await startTestServer(path.join(tmpDir, "account_limits.sqlite"), {
        enableRateLimit: true,
        rateLimitOverrides: {
          apiAccount: { windowMs: 60_000, max: 2 },
          apiRouteRead: { windowMs: 60_000, max: 100 },
          apiRouteWrite: { windowMs: 60_000, max: 100 },
          apiTotal: { windowMs: 60_000, max: 1000 },
          trafficTotal: { windowMs: 60_000, max: 2000 },
        },
      });
      try {
        const jar = new CookieJar();
        const registered = await apiRequest(accountSrv.baseUrl, "POST", "/api/auth/register", {
          jar,
          headers: { "X-Forwarded-For": "198.51.100.10" },
          body: { username: "account_budget_user", password: "CorrectHorseBattery42!" },
        });
        assert.equal(registered.status, 201);

        const first = await apiRequest(accountSrv.baseUrl, "GET", "/api/auth/me", {
          jar,
          headers: { "X-Forwarded-For": "198.51.100.10" },
        });
        assert.equal(first.status, 200);
        const second = await apiRequest(accountSrv.baseUrl, "GET", "/api/auth/me/key-dates", {
          jar,
          headers: { "X-Forwarded-For": "198.51.100.11" },
        });
        assert.equal(second.status, 200, "a different IP still sees the same account budget");

        const blocked = await apiRequest(accountSrv.baseUrl, "GET", "/api/auth/me", {
          jar,
          headers: { "X-Forwarded-For": "198.51.100.12" },
        });
        assert.equal(blocked.status, 429, "rotating the IP must not reset the account budget");
        assert.equal(blocked.data.code, "RATE_LIMITED");
        assert.equal(
          (await apiRequest(accountSrv.baseUrl, "GET", "/api/health")).status,
          200,
          "anonymous endpoints are unaffected by an account lockout"
        );
      } finally {
        await accountSrv.close();
        if (savedTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = savedTrustProxy;
      }
    });

    console.log("\n10. Registration Hardening, Account Settings, Avatars & Classroom Chat");

    await runStep("Unknown registration fields are rejected and role is never persisted", async () => {
      const attempt = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: {
          username: "role_attempt",
          password: "CorrectHorseBattery42!",
          email: "role_attempt@example.com",
          role: "admin",
          is_admin: true,
        },
      });
      assert.equal(attempt.status, 400);
      assert.equal(attempt.data.code, "UNKNOWN_FIELD");
      assert.ok(Array.isArray(attempt.data.fields));
      assert.ok(attempt.data.fields.includes("role"));
      assert.equal(attempt.data.fields.includes("is_admin"), true);

      const row = srv.db.prepare("SELECT * FROM users WHERE username = ?").get("role_attempt");
      assert.equal(row, undefined);

      const columns = (srv.db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>).map(
        (column) => column.name
      );
      assert.equal(columns.includes("role"), false);
      assert.equal(columns.includes("is_admin"), false);

      // The same protection applies to member management and chat writes.
      const memberJarLocal = new CookieJar();
      await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "field_guard_user", password: "CorrectHorseBattery42!" },
      });
      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: memberJarLocal,
        body: { username: "field_guard_user", password: "CorrectHorseBattery42!" },
      });
      const classCreate = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: memberJarLocal,
        body: { name: "Field Guard Class" },
      });
      assert.equal(classCreate.status, 201);
      const addWithRole = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classCreate.data.id}/members`,
        { jar: memberJarLocal, body: { username: "field_guard_user", role: "admin", extra: 1 } }
      );
      assert.equal(addWithRole.status, 400);
      assert.equal(addWithRole.data.code, "UNKNOWN_FIELD");
    });

    await runStep("Registration modes close open signup and gate invite mode", async () => {
      const previousMode = process.env.REGISTRATION_MODE;
      const previousCode = process.env.REGISTRATION_INVITE_CODE;

      try {
        process.env.REGISTRATION_MODE = "closed";
        delete process.env.REGISTRATION_INVITE_CODE;
        const closed = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: { username: "mode_closed_user", password: "CorrectHorseBattery42!" },
        });
        assert.equal(closed.status, 403);
        assert.equal(closed.data.code, "REGISTRATION_CLOSED");

        process.env.REGISTRATION_MODE = "invite";
        process.env.REGISTRATION_INVITE_CODE = "school-invite-2026";
        const missing = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: { username: "mode_invite_user", password: "CorrectHorseBattery42!" },
        });
        assert.equal(missing.status, 400);
        assert.equal(missing.data.code, "INVALID_INVITE_CODE");

        const wrong = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: {
            username: "mode_invite_user",
            password: "CorrectHorseBattery42!",
            invite_code: "wrong-code",
          },
        });
        assert.equal(wrong.status, 400);
        assert.equal(wrong.data.code, "INVALID_INVITE_CODE");

        const accepted = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: {
            username: "mode_invite_user",
            password: "CorrectHorseBattery42!",
            invite_code: "school-invite-2026",
          },
        });
        assert.equal(accepted.status, 201);
        assert.equal(accepted.data.username, "mode_invite_user");

        const config = await apiRequest(srv.baseUrl, "GET", "/api/auth/config");
        assert.equal(config.data.registration_mode, "invite");
        assert.equal(config.data.registration_requires_invite, true);
        assert.equal(config.data.registration_available, true);
      } finally {
        if (previousMode === undefined) delete process.env.REGISTRATION_MODE;
        else process.env.REGISTRATION_MODE = previousMode;
        if (previousCode === undefined) delete process.env.REGISTRATION_INVITE_CODE;
        else process.env.REGISTRATION_INVITE_CODE = previousCode;
      }
    });

    await runStep("Avatar upload, username change and password change are authenticated", async () => {
      const profileJar = new CookieJar();
      const secondJar = new CookieJar();
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDsKd5/0B0gRiYifll2v0UAQEBAQEBAQEBAQEBAQGB78ABD4OceasImh4AAAAASUVORK5CYII=";

      const reg = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        body: { username: "profile_user", password: "OldCorrectHorseBattery42!" },
      });
      assert.equal(reg.status, 201);
      assert.equal(reg.data.avatar_url, null);
      assert.equal(reg.data.display_name, "profile_user");

      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: profileJar,
        body: { username: "profile_user", password: "OldCorrectHorseBattery42!" },
      });
      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: secondJar,
        body: { username: "profile_user", password: "OldCorrectHorseBattery42!" },
      });

      const invalidAvatar = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/avatar", {
        jar: profileJar,
        body: { image: "data:image/png;base64,bm90LWFuLWltYWdl" },
      });
      assert.equal(invalidAvatar.status, 400);
      assert.equal(invalidAvatar.data.code, "INVALID_IMAGE");

      const avatar = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/avatar", {
        jar: profileJar,
        body: { image: `data:image/png;base64,${pngBase64}` },
      });
      assert.equal(avatar.status, 200);
      assert.match(avatar.data.avatar_url, /^\/api\/auth\/avatar\/usr_/);

      const avatarFile = await fetch(`${srv.baseUrl}${avatar.data.avatar_url}`, {
        headers: { Cookie: profileJar.header() },
      });
      assert.equal(avatarFile.status, 200);
      assert.equal(avatarFile.headers.get("content-type"), "image/png");
      const firstAvatarBytes = (await avatarFile.arrayBuffer()).byteLength;
      assert.ok(firstAvatarBytes > 50);

      const anonymousAvatar = await fetch(`${srv.baseUrl}${avatar.data.avatar_url}`);
      assert.equal(anonymousAvatar.status, 401);

      // Authenticated is not enough: a user outside the profile owner's groups
      // must not be able to use the avatar endpoint as an account directory.
      const strangerAvatar = await fetch(`${srv.baseUrl}${avatar.data.avatar_url}`, {
        headers: { Cookie: ownerJar.header() },
      });
      assert.equal(strangerAvatar.status, 404);

      const shortDisplayName = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: profileJar,
        body: { display_name: "ab" },
      });
      assert.equal(shortDisplayName.status, 400);
      assert.equal(shortDisplayName.data.code, "INVALID_DISPLAY_NAME");

      // A visible name is not a credential: it can be changed without the
      // password, while the login handle stays exactly the same.
      const displayOnly = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: profileJar,
        body: { display_name: "  Profile   Person  " },
      });
      assert.equal(displayOnly.status, 200);
      assert.equal(displayOnly.data.username, "profile_user");
      assert.equal(displayOnly.data.display_name, "Profile Person");
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: profileJar })).data
          .display_name,
        "Profile Person"
      );

      // Display names are visible labels, not identifiers: two accounts may
      // share one, while the login handles stay unique.
      const otherProfileJar = new CookieJar();
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            body: { username: "profile_other", password: "OldCorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            jar: otherProfileJar,
            body: { username: "profile_other", password: "OldCorrectHorseBattery42!" },
          })
        ).status,
        200
      );
      const sameVisibleName = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: otherProfileJar,
        body: { display_name: "Profile Person" },
      });
      assert.equal(sameVisibleName.status, 200);
      assert.equal(sameVisibleName.data.username, "profile_other");
      assert.equal(sameVisibleName.data.display_name, "Profile Person");

      const wrongRename = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: profileJar,
        body: { username: "profile_renamed", current_password: "wrong-password" },
      });
      assert.equal(wrongRename.status, 400);
      assert.equal(wrongRename.data.code, "INVALID_CURRENT_PASSWORD");

      const rename = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: profileJar,
        body: { username: "profile_renamed", current_password: "OldCorrectHorseBattery42!" },
      });
      assert.equal(rename.status, 200);
      assert.equal(rename.data.username, "profile_renamed");
      assert.equal(rename.data.display_name, "Profile Person");
      assert.match(rename.data.avatar_url, /^\/api\/auth\/avatar\/usr_/);

      const displayClass = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: profileJar,
        body: { name: "Display names class" },
      });
      assert.equal(displayClass.status, 201);
      assert.equal(displayClass.data.owner_username, "profile_renamed");
      assert.equal(displayClass.data.owner_display_name, "Profile Person");

      const classList = await apiRequest(srv.baseUrl, "GET", "/api/classrooms", {
        jar: profileJar,
      });
      const listedClass = (classList.data as Array<{ id: string; owner_display_name: string }>).find(
        (item) => item.id === displayClass.data.id
      );
      assert.equal(listedClass?.owner_display_name, "Profile Person");

      const displayMembers = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${displayClass.data.id}/members`,
        { jar: profileJar }
      );
      assert.equal(displayMembers.data[0].username, "profile_renamed");
      assert.equal(displayMembers.data[0].display_name, "Profile Person");

      // A member of a shared classroom may view the avatar.
      const joinDisplayClass = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: ownerJar,
        body: { invite_code: displayClass.data.invite_code },
      });
      assert.equal(joinDisplayClass.status, 200);
      const sharedAvatar = await fetch(`${srv.baseUrl}${avatar.data.avatar_url}`, {
        headers: { Cookie: ownerJar.header() },
      });
      assert.equal(sharedAvatar.status, 200);

      const start = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      const displayEvent = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${displayClass.data.id}/events`,
        { jar: profileJar, body: { title: "Display event", starts_at: start, ends_at: end } }
      );
      assert.equal(displayEvent.status, 201);
      assert.equal(displayEvent.data.creator_display_name, "Profile Person");

      const displayMessage = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${displayClass.data.id}/chat/messages`,
        { jar: profileJar, body: { body: "Visible name check" } }
      );
      assert.equal(displayMessage.status, 201);
      assert.equal(displayMessage.data.sender_display_name, "Profile Person");

      const oldLogin = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        body: { username: "profile_user", password: "OldCorrectHorseBattery42!" },
      });
      assert.equal(oldLogin.status, 401);
      const newLogin = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        body: { username: "profile_renamed", password: "OldCorrectHorseBattery42!" },
      });
      assert.equal(newLogin.status, 200);

      const weakChange = await apiRequest(srv.baseUrl, "POST", "/api/auth/change-password", {
        jar: profileJar,
        body: { current_password: "OldCorrectHorseBattery42!", new_password: "password123" },
      });
      assert.equal(weakChange.status, 400);
      assert.equal(weakChange.data.code, "PASSWORD_TOO_WEAK");
      // A rejected new password must not revoke sessions or change the login.
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: profileJar })).status,
        200
      );

      const change = await apiRequest(srv.baseUrl, "POST", "/api/auth/change-password", {
        jar: profileJar,
        body: { current_password: "OldCorrectHorseBattery42!", new_password: "NewCorrectHorse42!" },
      });
      assert.equal(change.status, 200);

      // The current session survives; every other session is revoked.
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: profileJar })).status,
        200
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: secondJar })).status,
        401
      );

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "profile_renamed", password: "OldCorrectHorseBattery42!" },
          })
        ).status,
        401
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "profile_renamed", password: "NewCorrectHorse42!" },
          })
        ).status,
        200
      );

      // Uploading a new photo must move the URL to the next revision, delete
      // the old revision from disk, and stop serving it. A cached old URL is
      // expected to fail instead of quietly returning the new (or old) face.
      const beforeSecond = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        jar: profileJar,
      });
      const firstAvatarUrl = beforeSecond.data.avatar_url as string;
      assert.match(firstAvatarUrl, /\/api\/auth\/avatar\/usr_[^/]+\/1$/);

      const secondPngBase64 = Buffer.concat([
        Buffer.from(pngBase64, "base64"),
        Buffer.from([0x00, 0x01, 0x02, 0x03]),
      ]).toString("base64");
      const secondAvatar = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/avatar", {
        jar: profileJar,
        body: { image: `data:image/png;base64,${secondPngBase64}` },
      });
      assert.equal(secondAvatar.status, 200);
      assert.match(secondAvatar.data.avatar_url, /\/api\/auth\/avatar\/usr_[^/]+\/2$/);
      assert.notEqual(secondAvatar.data.avatar_url, firstAvatarUrl);

      const staleAvatar = await fetch(`${srv.baseUrl}${firstAvatarUrl}`, {
        headers: { Cookie: profileJar.header() },
      });
      assert.equal(staleAvatar.status, 404, "the previous revision cannot be served");

      const freshAvatar = await fetch(`${srv.baseUrl}${secondAvatar.data.avatar_url}`, {
        headers: { Cookie: ownerJar.header() },
      });
      assert.equal(freshAvatar.status, 200);
      assert.ok(
        (await freshAvatar.arrayBuffer()).byteLength > firstAvatarBytes,
        "the response contains the newly uploaded bytes"
      );

      const afterSecond = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        jar: profileJar,
      });
      assert.equal(afterSecond.data.avatar_url, secondAvatar.data.avatar_url);
    });

    await runStep("Account deletion requires the password, cascades data and removes files", async () => {
      const deleteJar = new CookieJar();
      const memberJar = new CookieJar();
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDsKd5/0B0gRiYifll2v0UAQEBAQEBAQEBAQEBAQGB78ABD4OceasImh4AAAAASUVORK5CYII=";
      const image = `data:image/png;base64,${pngBase64}`;

      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: deleteJar,
        body: { username: "delete_me_user", password: "DeleteMeCorrectHorse42!" },
      });
      assert.equal(registered.status, 201);
      const deletedUserId = registered.data.id as string;

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            body: { username: "delete_survivor", password: "CorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            jar: memberJar,
            body: { username: "delete_survivor", password: "CorrectHorseBattery42!" },
          })
        ).status,
        200
      );

      const group = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: deleteJar,
        body: { name: "Account deletion group" },
      });
      assert.equal(group.status, 201);
      const groupId = group.data.id as string;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: memberJar,
            body: { invite_code: group.data.invite_code },
          })
        ).status,
        200
      );

      const avatar = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/avatar", {
        jar: deleteJar,
        body: { image },
      });
      assert.equal(avatar.status, 200);
      const avatarDir = path.join(path.dirname(dbPath), "avatars");
      const avatarFile = fs
        .readdirSync(avatarDir)
        .find((entry) => entry.startsWith(`${deletedUserId}-`));
      assert.ok(avatarFile, "avatar bytes are written before deletion");

      const sent = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${groupId}/chat/messages`, {
        jar: deleteJar,
        body: { image },
      });
      assert.equal(sent.status, 201);
      const chatRow = srv.db
        .prepare("SELECT image_path FROM messages WHERE sender_id = ?")
        .get(deletedUserId) as { image_path: string } | undefined;
      assert.ok(chatRow?.image_path);
      const uploadDir = path.join(path.dirname(dbPath), "uploads");
      assert.ok(fs.existsSync(path.join(uploadDir, chatRow.image_path)));

      const wrong = await apiRequest(srv.baseUrl, "DELETE", "/api/auth/me", {
        jar: deleteJar,
        body: { password: "WrongPassword123!" },
      });
      assert.equal(wrong.status, 400);
      assert.equal(wrong.data.code, "INVALID_CURRENT_PASSWORD");
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: deleteJar })).status,
        200,
        "a wrong password leaves the session and account untouched"
      );

      const missing = await apiRequest(srv.baseUrl, "DELETE", "/api/auth/me", {
        jar: deleteJar,
        body: {},
      });
      assert.equal(missing.status, 400);
      assert.equal(missing.data.code, "INVALID_CURRENT_PASSWORD");

      const unknownField = await apiRequest(srv.baseUrl, "DELETE", "/api/auth/me", {
        jar: deleteJar,
        body: { password: "DeleteMeCorrectHorse42!", force: true },
      });
      assert.equal(unknownField.status, 400);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: deleteJar })).status,
        200
      );

      const deleted = await apiRequest(srv.baseUrl, "DELETE", "/api/auth/me", {
        jar: deleteJar,
        body: { password: "DeleteMeCorrectHorse42!" },
      });
      assert.equal(deleted.status, 200);
      assert.equal(deleted.data.success, true);
      assert.equal(deleteJar.get("session_id"), undefined);

      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: deleteJar })).status,
        401
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "delete_me_user", password: "DeleteMeCorrectHorse42!" },
          })
        ).status,
        401,
        "deleted credentials can no longer sign in"
      );

      assert.equal(
        (srv.db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(deletedUserId) as { n: number }).n,
        0
      );
      assert.equal(
        (srv.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?").get(deletedUserId) as { n: number }).n,
        0
      );
      assert.equal(
        (srv.db.prepare("SELECT COUNT(*) AS n FROM classrooms WHERE id = ?").get(groupId) as { n: number }).n,
        0,
        "groups owned by the deleted account are removed"
      );
      assert.equal(
        (srv.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE sender_id = ?").get(deletedUserId) as { n: number }).n,
        0
      );

      assert.equal(fs.existsSync(path.join(avatarDir, avatarFile!)), false);
      assert.equal(fs.existsSync(path.join(uploadDir, chatRow.image_path)), false);

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
            body: { username: "delete_survivor", password: "CorrectHorseBattery42!" },
          })
        ).status,
        200,
        "other accounts are unaffected"
      );
    });

    await runStep("Owner denylist blocks every re-entry path until unbanned", async () => {
      const banOwnerJar = new CookieJar();
      const banTargetJar = new CookieJar();
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            body: { username: "ban_owner", password: "CorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
            body: { username: "ban_target", password: "CorrectHorseBattery42!" },
          })
        ).status,
        201
      );
      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: banOwnerJar,
        body: { username: "ban_owner", password: "CorrectHorseBattery42!" },
      });
      await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
        jar: banTargetJar,
        body: { username: "ban_target", password: "CorrectHorseBattery42!" },
      });

      const group = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: banOwnerJar,
        body: { name: "Denylist group" },
      });
      assert.equal(group.status, 201);
      const groupId = group.data.id as string;
      const inviteCode = group.data.invite_code as string;

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: banTargetJar,
            body: { invite_code: inviteCode },
          })
        ).status,
        200
      );

      const emptyBans = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${groupId}/bans`, {
        jar: banOwnerJar,
      });
      assert.equal(emptyBans.status, 200);
      assert.deepEqual(emptyBans.data, []);

      const memberCannotRead = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${groupId}/bans`,
        { jar: banTargetJar }
      );
      assert.equal(memberCannotRead.status, 403);

      const selfBan = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${groupId}/bans`, {
        jar: banOwnerJar,
        body: { username: "ban_owner" },
      });
      assert.equal(selfBan.status, 400);
      assert.equal(selfBan.data.code, "OWNER_IMMUTABLE");

      const banned = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${groupId}/bans`, {
        jar: banOwnerJar,
        body: { username: "BAN_TARGET" },
      });
      assert.equal(banned.status, 200);
      assert.equal(banned.data.username, "ban_target");

      const roster = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${groupId}/members`, {
        jar: banOwnerJar,
      });
      assert.equal(roster.status, 200);
      assert.equal(
        (roster.data as Array<{ username: string }>).some((m) => m.username === "ban_target"),
        false,
        "blocking also removes the current membership"
      );

      const accessAfterBan = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${groupId}`,
        { jar: banTargetJar }
      );
      assert.equal(accessAfterBan.status, 403);

      const rejoin = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: banTargetJar,
        body: { invite_code: inviteCode },
      });
      assert.equal(rejoin.status, 403);
      assert.equal(rejoin.data.code, "CLASSROOM_BANNED");

      const forceAdd = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${groupId}/members`,
        { jar: banOwnerJar, body: { username: "ban_target", role: "member" } }
      );
      assert.equal(forceAdd.status, 403);
      assert.equal(forceAdd.data.code, "CLASSROOM_BANNED");

      const stillBanned = await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${groupId}/bans`, {
        jar: banOwnerJar,
      });
      assert.equal(stillBanned.data.length, 1);
      const bannedUserId = stillBanned.data[0].user_id as string;

      const missingUnban = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${groupId}/bans/usr_missing`,
        { jar: banOwnerJar }
      );
      assert.equal(missingUnban.status, 404);

      const unbanned = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/classrooms/${groupId}/bans/${bannedUserId}`,
        { jar: banOwnerJar }
      );
      assert.equal(unbanned.status, 200);

      const rejoinAfterUnban = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: banTargetJar,
        body: { invite_code: inviteCode },
      });
      assert.equal(rejoinAfterUnban.status, 200);
    });

    await runStep("Class chat permissions, pagination, read state and owner toggle", async () => {
      const chatOwnerJar = new CookieJar();
      const chatMemberJar = new CookieJar();
      const chatOutsiderJar = new CookieJar();

      for (const [name, jar] of [
        ["chat_owner", chatOwnerJar],
        ["chat_member", chatMemberJar],
        ["chat_outsider", chatOutsiderJar],
      ] as Array<[string, CookieJar]>) {
        await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: { username: name, password: "CorrectHorseBattery42!" },
        });
        await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
          jar,
          body: { username: name, password: "CorrectHorseBattery42!" },
        });
      }

      const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: chatOwnerJar,
        body: { name: "Chat Class" },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.chat_enabled, true);
      const chatClassId = created.data.id;

      const joined = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: chatMemberJar,
        body: { invite_code: created.data.invite_code },
      });
      assert.equal(joined.status, 200);

      const outsiderRead = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatOutsiderJar }
      );
      assert.equal(outsiderRead.status, 403);
      assert.equal(outsiderRead.data.code, "NOT_A_MEMBER");

      const outsiderWrite = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatOutsiderJar, body: { body: "intrusion" } }
      );
      assert.equal(outsiderWrite.status, 403);

      const first = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatMemberJar, body: { body: "Привет <b>мир</b>" } }
      );
      assert.equal(first.status, 201);
      assert.equal(first.data.body, "Привет <b>мир</b>");

      const invalidMessage = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatMemberJar, body: { body: "x".repeat(2001) } }
      );
      assert.equal(invalidMessage.status, 400);
      assert.equal(invalidMessage.data.code, "INVALID_MESSAGE");

      const unknownMessageField = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatMemberJar, body: { body: "role injection", role: "admin" } }
      );
      assert.equal(unknownMessageField.status, 400);
      assert.equal(unknownMessageField.data.code, "UNKNOWN_FIELD");

      const ownerSummary = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/summary`,
        { jar: chatOwnerJar }
      );
      assert.equal(ownerSummary.status, 200);
      assert.equal(ownerSummary.data.unread_count, 1);
      assert.equal(ownerSummary.data.chat_enabled, true);

      await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${chatClassId}/chat/read`, {
        jar: chatOwnerJar,
        body: {},
      });
      const readSummary = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/summary`,
        { jar: chatOwnerJar }
      );
      assert.equal(readSummary.data.unread_count, 0);

      const memberDisable = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${chatClassId}/chat`,
        { jar: chatMemberJar, body: { enabled: false } }
      );
      assert.equal(memberDisable.status, 403);

      const ownerDisable = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${chatClassId}/chat`,
        { jar: chatOwnerJar, body: { enabled: false } }
      );
      assert.equal(ownerDisable.status, 200);
      assert.equal(ownerDisable.data.chat_enabled, false);

      const disabledRead = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/messages`,
        { jar: chatMemberJar }
      );
      assert.equal(disabledRead.status, 403);
      assert.equal(disabledRead.data.code, "CHAT_DISABLED");

      await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${chatClassId}/chat`, {
        jar: chatOwnerJar,
        body: { enabled: true },
      });

      for (const text of ["second", "third", "fourth"]) {
        const sent = await apiRequest(
          srv.baseUrl,
          "POST",
          `/api/classrooms/${chatClassId}/chat/messages`,
          { jar: chatOwnerJar, body: { body: text } }
        );
        assert.equal(sent.status, 201);
      }

      const page = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/messages?limit=2`,
        { jar: chatMemberJar }
      );
      assert.equal(page.status, 200);
      assert.equal(page.data.messages.length, 2);
      assert.equal(page.data.has_more, true);
      const older = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/messages?limit=2&before=${encodeURIComponent(page.data.next_before)}`,
        { jar: chatMemberJar }
      );
      assert.equal(older.status, 200);
      assert.ok(older.data.messages.length >= 2);
      assert.ok(
        older.data.messages.every((message: any) => message.id !== page.data.next_before)
      );

      // A cursor that points at a message soft-deleted after the client loaded
      // it must still be usable; the page query itself hides deleted messages.
      srv.db
        .prepare("UPDATE messages SET deleted_at = ? WHERE id = ?")
        .run(new Date().toISOString(), first.data.id);
      const afterDeletedCursor = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${chatClassId}/chat/messages?after=${encodeURIComponent(first.data.id)}`,
        { jar: chatMemberJar }
      );
      assert.equal(afterDeletedCursor.status, 200);
      assert.equal(
        afterDeletedCursor.data.messages.some((message: any) => message.id === first.data.id),
        false
      );
      assert.equal(afterDeletedCursor.data.messages.length, 3);
    });

    await runStep("Registration auto-signs in; bio, birthday and key dates persist", async () => {
      const jar = new CookieJar();
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDsKd5/0B0gRiYifll2v0UAQEBAQEBAQEBAQEBAQGB78ABD4OceasImh4AAAAASUVORK5CYII=";

      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: {
          username: "onboarding_user",
          password: "CorrectHorseBattery42!",
          telegram_username: "@onboarding_tg",
        },
      });
      assert.equal(registered.status, 201);
      assert.equal(registered.data.onboarding_completed, false);
      assert.equal(registered.data.telegram_username, "onboarding_tg");

      // No second login call: the registration response establishes a session.
      const me = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar });
      assert.equal(me.status, 200);
      assert.equal(me.data.username, "onboarding_user");
      assert.equal(me.data.bio, null);
      assert.equal(me.data.birth_date, null);
      assert.equal(me.data.birthday_visible, true);
      assert.equal(me.data.telegram_username, "onboarding_tg");
      assert.equal(me.data.onboarding_completed, false);

      const updated = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { bio: "  Люблю математику и походы.  ", birth_date: "2000-02-29" },
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.data.bio, "Люблю математику и походы.");
      assert.equal(updated.data.birth_date, "2000-02-29");
      assert.equal(updated.data.onboarding_completed, false);

      const tooLongBio = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { bio: "x".repeat(601) },
      });
      assert.equal(tooLongBio.status, 400);
      assert.equal(tooLongBio.data.code, "INVALID_BIO");

      const invalidTelegram = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { telegram_username: "ab" },
      });
      assert.equal(invalidTelegram.status, 400);
      assert.equal(invalidTelegram.data.code, "INVALID_TELEGRAM_USERNAME");

      const changedTelegram = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { telegram_username: "@new_handle" },
      });
      assert.equal(changedTelegram.status, 200);
      assert.equal(changedTelegram.data.telegram_username, "new_handle");

      // The profile screen shows and edits the account email. Changing it is
      // password-confirmed because the same address drives password recovery.
      assert.equal(me.data.email, undefined, "registration without email leaves it empty");

      const emailWithoutPassword = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { email: "onboarding@school.ru" },
      });
      assert.equal(emailWithoutPassword.status, 400);
      assert.equal(emailWithoutPassword.data.code, "INVALID_CURRENT_PASSWORD");

      const invalidEmail = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { email: "not-an-email", current_password: "CorrectHorseBattery42!" },
      });
      assert.equal(invalidEmail.status, 400);
      assert.equal(invalidEmail.data.code, "INVALID_EMAIL");

      const changedEmail = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { email: "  Onboarding@School.RU  ", current_password: "CorrectHorseBattery42!" },
      });
      assert.equal(changedEmail.status, 200);
      assert.equal(changedEmail.data.email, "onboarding@school.ru", "email is trimmed and lower-cased");

      const meWithEmail = await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar });
      assert.equal(meWithEmail.data.email, "onboarding@school.ru");

      const neighbourJar = new CookieJar();
      const neighbour = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: neighbourJar,
        body: {
          username: "email_neighbour",
          password: "CorrectHorseBattery42!",
          email: "taken@school.ru",
          telegram_username: "@neighbour",
        },
      });
      assert.equal(neighbour.status, 201);

      const takenEmail = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { email: "TAKEN@school.ru", current_password: "CorrectHorseBattery42!" },
      });
      assert.equal(takenEmail.status, 400);
      assert.equal(takenEmail.data.code, "EMAIL_TAKEN");

      const clearedEmail = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { email: "", current_password: "CorrectHorseBattery42!" },
      });
      assert.equal(clearedEmail.status, 200);
      assert.equal(clearedEmail.data.email, undefined);

      const invalidVisibility = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { birthday_visible: "yes" },
      });
      assert.equal(invalidVisibility.status, 400);
      assert.equal(invalidVisibility.data.code, "INVALID_BIRTHDAY_VISIBILITY");

      const futureBirthday = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { birth_date: "2999-01-01" },
      });
      assert.equal(futureBirthday.status, 400);
      assert.equal(futureBirthday.data.code, "INVALID_BIRTH_DATE");

      const completed = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/onboarding", {
        jar,
      });
      assert.equal(completed.status, 200);
      assert.equal(completed.data.onboarding_completed, true);

      const keyDate = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/key-dates", {
        jar,
        body: { title: "  Первый экзамен  ", date_at: "2027-06-01", recurring: true },
      });
      assert.equal(keyDate.status, 201);
      assert.equal(keyDate.data.title, "Первый экзамен");
      assert.equal(keyDate.data.recurring, true);
      const keyDateId = keyDate.data.id;

      const keyDates = await apiRequest(srv.baseUrl, "GET", "/api/auth/me/key-dates", { jar });
      assert.equal(keyDates.status, 200);
      assert.equal(keyDates.data.length, 1);
      assert.equal(keyDates.data[0].id, keyDateId);

      const changedDate = await apiRequest(srv.baseUrl, "PATCH", `/api/auth/me/key-dates/${keyDateId}`, {
        jar,
        body: { title: "Выпускной", date_at: "2027-06-20", recurring: false },
      });
      assert.equal(changedDate.status, 200);
      assert.equal(changedDate.data.title, "Выпускной");
      assert.equal(changedDate.data.recurring, false);

      const badDate = await apiRequest(srv.baseUrl, "POST", "/api/auth/me/key-dates", {
        jar,
        body: { title: "Плохая дата", date_at: "2027-02-30", recurring: true },
      });
      assert.equal(badDate.status, 400);
      assert.equal(badDate.data.code, "INVALID_KEY_DATE");

      const removedDate = await apiRequest(srv.baseUrl, "DELETE", `/api/auth/me/key-dates/${keyDateId}`, {
        jar,
      });
      assert.equal(removedDate.status, 200);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me/key-dates", { jar })).data.length,
        0
      );

      // A member of a shared class sees the bio and, because visibility is on
      // by default, the day and month — never the birth year.
      const classCreated = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar,
        body: { name: "Profile class" },
      });
      assert.equal(classCreated.status, 201);
      const viewerJar = new CookieJar();
      await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: viewerJar,
        body: { username: "profile_viewer", password: "CorrectHorseBattery42!" },
      });
      const joined = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: viewerJar,
        body: { invite_code: classCreated.data.invite_code },
      });
      assert.equal(joined.status, 200);
      const members = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classCreated.data.id}/members`,
        { jar: viewerJar }
      );
      assert.equal(members.status, 200);
      const seen = (
        members.data as Array<{
          username: string;
          bio?: string;
          birth_date?: string;
          birthday?: string | null;
        }>
      ).find((member) => member.username === "onboarding_user");
      assert.equal(seen?.bio, "Люблю математику и походы.");
      assert.equal(seen?.birth_date, undefined);
      assert.equal(seen?.birthday, "02-29");

      const birthdays = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classCreated.data.id}/birthdays?from=2027-02-01&to=2027-03-02`,
        { jar: viewerJar }
      );
      assert.equal(birthdays.status, 200);
      assert.equal(birthdays.data.length, 1);
      assert.equal(birthdays.data[0].user_id, registered.data.id);
      assert.equal(birthdays.data[0].month_day, "02-29");
      // 2027 is not a leap year, so Feb 29 falls back to Feb 28.
      assert.equal(birthdays.data[0].date_at, "2027-02-28");

      const tooWideRange = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classCreated.data.id}/birthdays?from=2027-01-01&to=2028-06-01`,
        { jar: viewerJar }
      );
      assert.equal(tooWideRange.status, 400);
      assert.equal(tooWideRange.data.code, "DATE_RANGE_TOO_LARGE");

      const feedCreated = await apiRequest(srv.baseUrl, "POST", "/api/calendar/feed", {
        jar: viewerJar,
      });
      assert.equal(feedCreated.status, 201);
      const birthdayFeed = await apiRequest(srv.baseUrl, "GET", feedCreated.data.path);
      assert.equal(birthdayFeed.status, 200);
      assert.ok(birthdayFeed.data.includes("UID:birthday-"));
      assert.ok(birthdayFeed.data.includes("RRULE:FREQ=YEARLY"));
      assert.ok(birthdayFeed.data.includes("CATEGORIES:Birthday"));
      assert.ok(!birthdayFeed.data.includes("DTSTART;VALUE=DATE:20000229"));

      // The feed says "every year", so importing our own export back must land
      // on the same day of the year - a celebration is not a 1st of the month.
      const reimported = parseIcsCalendar(birthdayFeed.data as string);
      const birthdayEvent = reimported.events.find((event) => event.uid.startsWith("birthday-"));
      assert.ok(birthdayEvent, "the feed carries the birthday event");
      const reimportedOccurrences = expandIcsEvent(
        birthdayEvent!,
        Date.parse("2026-01-01T00:00:00Z"),
        Date.parse("2030-12-31T00:00:00Z")
      );
      assert.ok(reimportedOccurrences.length >= 4, "one occurrence per year");
      const firstMonthDay = reimportedOccurrences[0].start.toISOString().slice(5, 10);
      for (const occurrence of reimportedOccurrences) {
        assert.equal(
          occurrence.start.toISOString().slice(5, 10),
          firstMonthDay,
          "every re-imported birthday stays on its own day"
        );
      }

      const hiddenBirthday = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar,
        body: { birthday_visible: false },
      });
      assert.equal(hiddenBirthday.status, 200);
      assert.equal(hiddenBirthday.data.birthday_visible, false);

      const hiddenMembers = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classCreated.data.id}/members`,
        { jar: viewerJar }
      );
      const hiddenSeen = (
        hiddenMembers.data as Array<{ username: string; birthday?: string | null }>
      ).find((member) => member.username === "onboarding_user");
      assert.equal(hiddenSeen?.birthday, null);

      const hiddenBirthdays = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classCreated.data.id}/birthdays?from=2027-02-01&to=2027-03-02`,
        { jar: viewerJar }
      );
      assert.equal(hiddenBirthdays.status, 200);
      assert.equal(hiddenBirthdays.data.length, 0);

      assert.ok(pngBase64.length > 50);
    });

    await runStep("Birthday reminders are leap-aware, year-safe and idempotent", async () => {
      // Own database: other steps also store birth dates, and a shared ledger
      // would make these counts depend on the order of the suite.
      const bdaySrv = await startTestServer(path.join(tmpDir, "birthday_schedule.sqlite"), {
        enableRateLimit: false,
      });
      try {
        const pass = (at: Date, options: BirthdayNotificationOptions = {}) =>
          runBirthdayNotifications(bdaySrv.db, at, { timeZone: "UTC", notifyHour: 0, ...options });

        const ledger = (userId: string, year: number) =>
          (
            bdaySrv.db
              .prepare(
                "SELECT COUNT(*) AS count FROM birthday_notifications WHERE birthday_user_id = ? AND year = ?"
              )
              .get(userId, year) as { count: number }
          ).count;

        // Owner with a birthday + one group peer who should be notified.
        const createPair = async (name: string, birthDate: string) => {
          const ownerJar = new CookieJar();
          const peerJar = new CookieJar();
          const owner = await apiRequest(bdaySrv.baseUrl, "POST", "/api/auth/register", {
            jar: ownerJar,
            body: { username: name, password: "CorrectHorseBattery42!" },
          });
          assert.equal(owner.status, 201);
          const peer = await apiRequest(bdaySrv.baseUrl, "POST", "/api/auth/register", {
            jar: peerJar,
            body: { username: `${name}_peer`, password: "CorrectHorseBattery42!" },
          });
          assert.equal(peer.status, 201);
          const patched = await apiRequest(bdaySrv.baseUrl, "PATCH", "/api/auth/me", {
            jar: ownerJar,
            body: { birth_date: birthDate },
          });
          assert.equal(patched.status, 200);
          assert.equal(patched.data.birth_date, birthDate);
          assert.equal(patched.data.birthday_visible, true);
          const group = await apiRequest(bdaySrv.baseUrl, "POST", "/api/classrooms", {
            jar: ownerJar,
            body: { name: `${name} group` },
          });
          assert.equal(group.status, 201);
          const joined = await apiRequest(bdaySrv.baseUrl, "POST", "/api/classrooms/join", {
            jar: peerJar,
            body: { invite_code: group.data.invite_code },
          });
          assert.equal(joined.status, 200);
          return { ownerJar, peerJar, ownerId: owner.data.id as string };
        };

        // A. Exactly one week before, after the local morning hour, once per year.
        const basic = await createPair("bday_basic", "2000-12-05");
        const early = await pass(new Date(Date.UTC(2026, 10, 28, 3)), { notifyHour: 9 });
        assert.equal(early.birthdays, 0, "before the local morning hour nothing is sent");
        assert.equal(early.recipients, 0);

        const first = await pass(new Date(Date.UTC(2026, 10, 28, 12)), { notifyHour: 9 });
        assert.equal(first.birthdays, 1);
        assert.equal(first.recipients, 1);
        assert.equal(first.email, 0, "tests run without SMTP");
        assert.equal(ledger(basic.ownerId, 2026), 1);

        const repeated = await pass(new Date(Date.UTC(2026, 10, 28, 18)), { notifyHour: 9 });
        assert.equal(repeated.birthdays, 0, "a restart on the same day must not notify twice");
        assert.equal(repeated.recipients, 0);
        assert.equal(ledger(basic.ownerId, 2026), 1);

        const tooLate = await pass(new Date(Date.UTC(2026, 10, 29, 12)));
        assert.equal(tooLate.birthdays, 0, "the reminder window is a single day");

        // B. Year boundary: a Jan 1 birthday is announced on Dec 25 of the year before.
        const newYear = await createPair("bday_new_year", "2000-01-01");
        const december = await pass(new Date(Date.UTC(2026, 11, 25, 12)));
        assert.equal(december.birthdays, 1);
        assert.equal(ledger(newYear.ownerId, 2027), 1, "the ledger stores the birthday year");
        assert.equal(ledger(newYear.ownerId, 2026), 0);

        // C. Feb 29 in a non-leap year is observed on Feb 28, so the reminder is Feb 21.
        const leap = await createPair("bday_leap", "2000-02-29");
        const tooEarlyForLeap = await pass(new Date(Date.UTC(2027, 1, 20, 12)));
        assert.equal(tooEarlyForLeap.birthdays, 0);
        const fallback = await pass(new Date(Date.UTC(2027, 1, 21, 12)));
        assert.equal(fallback.birthdays, 1);
        assert.equal(fallback.recipients, 1);
        assert.equal(ledger(leap.ownerId, 2027), 1);
        const fallbackRepeated = await pass(new Date(Date.UTC(2027, 1, 21, 20)));
        assert.equal(fallbackRepeated.birthdays, 0);

        // D. In a leap year the same birthday stays on Feb 29, so the reminder is Feb 22.
        const leapYearEarly = await pass(new Date(Date.UTC(2028, 1, 21, 12)));
        assert.equal(leapYearEarly.birthdays, 0, "Feb 29 must not be reminded on Feb 21 in 2028");
        const leapYear = await pass(new Date(Date.UTC(2028, 1, 22, 12)));
        assert.equal(leapYear.birthdays, 1);
        assert.equal(ledger(leap.ownerId, 2028), 1);

        // E. A hidden birthday and malformed legacy rows stay silent.
        const hidden = await createPair("bday_hidden", "2000-03-10");
        const hide = await apiRequest(bdaySrv.baseUrl, "PATCH", "/api/auth/me", {
          jar: hidden.ownerJar,
          body: { birthday_visible: false },
        });
        assert.equal(hide.status, 200);
        assert.equal(hide.data.birthday_visible, false);
        const hiddenPass = await pass(new Date(Date.UTC(2027, 2, 3, 12)));
        assert.equal(hiddenPass.birthdays, 0, "a hidden birthday is never announced");

        bdaySrv.db
          .prepare("UPDATE users SET birth_date = ?, birthday_visible = 1 WHERE id = ?")
          .run("2000-3-1", hidden.ownerId);
        const malformed = await pass(new Date(Date.UTC(2027, 2, 3, 12)));
        assert.equal(malformed.birthdays, 0, "only full ISO dates are considered");

        // F. The notify hour is evaluated in the configured time zone.
        const tz = await createPair("bday_tz", "2000-03-17");
        const tzEarly = await pass(new Date(Date.UTC(2027, 2, 10, 6, 0)), {
          timeZone: "Europe/Tallinn",
          notifyHour: 9,
        });
        assert.equal(tzEarly.birthdays, 0, "08:00 in Tallinn is before the 09:00 window");
        const tzOnTime = await pass(new Date(Date.UTC(2027, 2, 10, 7, 30)), {
          timeZone: "Europe/Tallinn",
          notifyHour: 9,
        });
        assert.equal(tzOnTime.birthdays, 1, "09:30 in Tallinn is inside the window");
        assert.equal(ledger(tz.ownerId, 2027), 1);
      } finally {
        await bdaySrv.close();
      }
    });

    await runStep("Chat photos and daily schedules are private, expiring and cleaned up", async () => {
      const ownerJar = new CookieJar();
      const memberJar = new CookieJar();
      const outsiderJar = new CookieJar();
      const pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR42u3OIQEAAAgDsKd5/0B0gRiYifll2v0UAQEBAQEBAQEBAQEBAQGB78ABD4OceasImh4AAAAASUVORK5CYII=";
      const image = `data:image/png;base64,${pngBase64}`;

      for (const [name, jar] of [
        ["image_owner", ownerJar],
        ["image_member", memberJar],
        ["image_outsider", outsiderJar],
      ] as Array<[string, CookieJar]>) {
        const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          jar,
          body: { username: name, password: "CorrectHorseBattery42!" },
        });
        assert.equal(registered.status, 201);
      }

      const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: ownerJar,
        body: { name: "Photo class" },
      });
      assert.equal(created.status, 201);
      const classId = created.data.id;
      const joined = await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
        jar: memberJar,
        body: { invite_code: created.data.invite_code },
      });
      assert.equal(joined.status, 200);

      const invalidChatImage = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${classId}/chat/messages`,
        { jar: ownerJar, body: { body: "bad", image: "data:image/png;base64,bm90LWFuLWltYWdl" } }
      );
      assert.equal(invalidChatImage.status, 400);
      assert.equal(invalidChatImage.data.code, "INVALID_IMAGE");

      const sent = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/chat/messages`, {
        jar: ownerJar,
        body: { image },
      });
      assert.equal(sent.status, 201);
      assert.equal(sent.data.body, "");
      assert.match(sent.data.image_url, /\/chat\/messages\/msg_.*\/image$/);
      assert.ok(sent.data.image_expires_at);
      const chatExpiry = new Date(sent.data.image_expires_at).getTime();
      assert.ok(chatExpiry > Date.now() + 6.9 * 24 * 60 * 60 * 1000);

      const memberImage = await fetch(`${srv.baseUrl}${sent.data.image_url}`, {
        headers: { Cookie: memberJar.header() },
      });
      assert.equal(memberImage.status, 200);
      assert.equal(memberImage.headers.get("content-type"), "image/png");
      assert.ok((await memberImage.arrayBuffer()).byteLength > 50);

      const outsiderImage = await fetch(`${srv.baseUrl}${sent.data.image_url}`, {
        headers: { Cookie: outsiderJar.header() },
      });
      assert.equal(outsiderImage.status, 403);

      const today = new Date().toISOString().slice(0, 10);
      const schedule = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/schedule`, {
        jar: ownerJar,
        body: { date_at: today, image },
      });
      assert.equal(schedule.status, 201);
      assert.equal(schedule.data.date_at, today);
      assert.match(schedule.data.image_url, /\/schedule\/sch_.*\/image$/);
      const expectedExpiry = new Date(`${today}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000;
      assert.equal(new Date(schedule.data.expires_at).getTime(), expectedExpiry);

      const scheduleList = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classId}/schedule?from=${today}&to=${today}`,
        { jar: memberJar }
      );
      assert.equal(scheduleList.status, 200);
      assert.equal(scheduleList.data.length, 1);

      const outsiderSchedule = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classId}/schedule`,
        { jar: outsiderJar }
      );
      assert.equal(outsiderSchedule.status, 403);

      const memberUpload = await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${classId}/schedule`, {
        jar: memberJar,
        body: { date_at: today, image },
      });
      assert.equal(memberUpload.status, 403);

      const scheduleImage = await fetch(`${srv.baseUrl}${schedule.data.image_url}`, {
        headers: { Cookie: memberJar.header() },
      });
      assert.equal(scheduleImage.status, 200);
      assert.equal(scheduleImage.headers.get("content-type"), "image/png");

      const uploadDir = path.join(path.dirname(srv.db.name), "uploads");
      const scheduleRow = srv.db
        .prepare("SELECT file_path FROM class_schedule_images WHERE id = ?")
        .get(schedule.data.id) as { file_path: string };
      const scheduleFile = path.join(uploadDir, scheduleRow.file_path);
      assert.equal(fs.existsSync(scheduleFile), true);
      srv.db
        .prepare("UPDATE class_schedule_images SET expires_at = ? WHERE id = ?")
        .run(new Date(Date.now() - 1000).toISOString(), schedule.data.id);
      const expiredScheduleRead = await fetch(`${srv.baseUrl}${schedule.data.image_url}`, {
        headers: { Cookie: memberJar.header() },
      });
      assert.equal(expiredScheduleRead.status, 404);
      cleanupExpiredImages(srv.db, uploadDir);
      assert.equal(fs.existsSync(scheduleFile), false);
      assert.equal(
        (srv.db.prepare("SELECT COUNT(*) AS count FROM class_schedule_images WHERE id = ?").get(schedule.data.id) as { count: number }).count,
        0
      );

      const chatRow = srv.db
        .prepare("SELECT image_path FROM messages WHERE id = ?")
        .get(sent.data.id) as { image_path: string };
      const chatFile = path.join(uploadDir, chatRow.image_path);
      assert.equal(fs.existsSync(chatFile), true);
      srv.db
        .prepare("UPDATE messages SET image_expires_at = ? WHERE id = ?")
        .run(new Date(Date.now() - 1000).toISOString(), sent.data.id);
      const expiredChatRead = await fetch(`${srv.baseUrl}${sent.data.image_url}`, {
        headers: { Cookie: memberJar.header() },
      });
      assert.equal(expiredChatRead.status, 410);
      cleanupExpiredImages(srv.db, uploadDir);
      assert.equal(fs.existsSync(chatFile), false);
      const afterCleanup = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${classId}/chat/messages`,
        { jar: memberJar }
      );
      const expiredMessage = (afterCleanup.data.messages as Array<{ id: string; image_url: string | null; image_expired: boolean }>).find(
        (message) => message.id === sent.data.id
      );
      assert.equal(expiredMessage?.image_url, null);
      assert.equal(expiredMessage?.image_expired, true);
    });

    await runStep("Direct messages require a shared class, paginate and keep history private", async () => {
      const aliceJar = new CookieJar();
      const bobJar = new CookieJar();
      const carolJar = new CookieJar();

      for (const [name, jar] of [
        ["dm_alice", aliceJar],
        ["dm_bob", bobJar],
        ["dm_carol", carolJar],
      ] as Array<[string, CookieJar]>) {
        const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
          body: { username: name, password: "CorrectHorseBattery42!" },
        });
        assert.equal(registered.status, 201);
        const loggedIn = await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
          jar,
          body: { username: name, password: "CorrectHorseBattery42!" },
        });
        assert.equal(loggedIn.status, 200);
      }

      const bobVisibleName = await apiRequest(srv.baseUrl, "PATCH", "/api/auth/me", {
        jar: bobJar,
        body: { display_name: "Bob Visible" },
      });
      assert.equal(bobVisibleName.status, 200);
      assert.equal(bobVisibleName.data.username, "dm_bob");

      const alice = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        jar: aliceJar,
      })).data;
      const bob = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: bobJar })).data;
      const carol = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
        jar: carolJar,
      })).data;

      const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: aliceJar,
        body: { name: "DM Shared Class" },
      });
      assert.equal(created.status, 201);
      const dmClassId = created.data.id;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: bobJar,
            body: { invite_code: created.data.invite_code },
          })
        ).status,
        200
      );

      const aliceContacts = await apiRequest(srv.baseUrl, "GET", "/api/dm/conversations", {
        jar: aliceJar,
      });
      assert.equal(aliceContacts.status, 200);
      assert.equal(aliceContacts.data.conversations.length, 1);
      assert.equal(aliceContacts.data.conversations[0].user_id, bob.id);
      assert.equal(aliceContacts.data.conversations[0].display_name, "Bob Visible");
      assert.equal(aliceContacts.data.conversations[0].last_message, null);
      assert.equal(aliceContacts.data.unread_count, 0);

      const selfMessage = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/dm/${alice.id}/messages`,
        { jar: aliceJar, body: { body: "note to self" } }
      );
      assert.equal(selfMessage.status, 400);
      assert.equal(selfMessage.data.code, "SELF_MESSAGE");

      const strangerMessage = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/dm/${bob.id}/messages`,
        { jar: carolJar, body: { body: "hi stranger" } }
      );
      assert.equal(strangerMessage.status, 403);
      assert.equal(strangerMessage.data.code, "DM_FORBIDDEN");

      const strangerRead = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages`,
        { jar: carolJar }
      );
      assert.equal(strangerRead.status, 403);
      assert.equal(strangerRead.data.code, "DM_FORBIDDEN");

      const missingPeer = await apiRequest(
        srv.baseUrl,
        "POST",
        "/api/dm/usr_does_not_exist/messages",
        { jar: aliceJar, body: { body: "hello?" } }
      );
      assert.equal(missingPeer.status, 404);
      assert.equal(missingPeer.data.code, "PEER_NOT_FOUND");

      const tooLong = await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
        jar: aliceJar,
        body: { body: "x".repeat(2001) },
      });
      assert.equal(tooLong.status, 400);
      assert.equal(tooLong.data.code, "INVALID_MESSAGE");

      const unknownField = await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
        jar: aliceJar,
        body: { body: "hello", role: "admin" },
      });
      assert.equal(unknownField.status, 400);
      assert.equal(unknownField.data.code, "UNKNOWN_FIELD");

      const firstMessage = await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
        jar: aliceJar,
        body: { body: "Привет, Боб <b>безопасно</b>" },
      });
      assert.equal(firstMessage.status, 201);
      assert.equal(firstMessage.data.sender_id, alice.id);
      assert.equal(firstMessage.data.recipient_id, bob.id);
      assert.equal(firstMessage.data.body, "Привет, Боб <b>безопасно</b>");
      assert.equal(firstMessage.data.sender_display_name, "dm_alice");

      const bobSummary = await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", {
        jar: bobJar,
      });
      assert.equal(bobSummary.status, 200);
      assert.equal(bobSummary.data.unread_count, 1);
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: aliceJar })).data
          .unread_count,
        0
      );

      const bobContacts = await apiRequest(srv.baseUrl, "GET", "/api/dm/conversations", {
        jar: bobJar,
      });
      const aliceConversation = bobContacts.data.conversations.find(
        (conversation: any) => conversation.user_id === alice.id
      );
      assert.ok(aliceConversation);
      assert.equal(aliceConversation.unread_count, 1);
      assert.equal(aliceConversation.last_message.body, "Привет, Боб <b>безопасно</b>");
      assert.equal(aliceConversation.last_message.mine, false);
      assert.equal(aliceConversation.display_name, "dm_alice");

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/dm/${alice.id}/read`, {
            jar: bobJar,
            body: {},
          })
        ).status,
        200
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: bobJar })).data
          .unread_count,
        0
      );

      for (const text of ["second", "third", "fourth"]) {
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
              jar: aliceJar,
              body: { body: text },
            })
          ).status,
          201
        );
      }

      const bobThread = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages?limit=2`,
        { jar: bobJar }
      );
      assert.equal(bobThread.status, 200);
      assert.equal(bobThread.data.peer.user_id, alice.id);
      assert.equal(bobThread.data.messages.length, 2);
      assert.equal(bobThread.data.has_more, true);

      const older = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages?limit=2&before=${encodeURIComponent(bobThread.data.next_before)}`,
        { jar: bobJar }
      );
      assert.equal(older.status, 200);
      assert.ok(older.data.messages.length >= 2);
      assert.ok(
        older.data.messages.every((message: any) => message.id !== bobThread.data.next_before)
      );

      const newer = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages?after=${encodeURIComponent(older.data.next_after)}`,
        { jar: bobJar }
      );
      assert.equal(newer.status, 200);
      assert.ok(newer.data.messages.length >= 1);
      assert.ok(newer.data.messages.every((message: any) => message.id !== older.data.next_after));

      // Carol cannot read the Alice↔Bob thread even by guessing Bob's id.
      const carolBobThread = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${bob.id}/messages`,
        { jar: carolJar }
      );
      assert.equal(carolBobThread.status, 403);

      // The schema itself rejects a self-addressed row.
      assert.throws(
        () =>
          srv.db
            .prepare(
              "INSERT INTO direct_messages (id, sender_id, recipient_id, body, created_at) VALUES (?, ?, ?, ?, ?)"
            )
            .run("dm_self_check", alice.id, alice.id, "self", new Date().toISOString()),
        /CHECK constraint failed/i
      );

      // A member who leaves the class can still read history but cannot be messaged.
      const roster = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${dmClassId}/members`,
        { jar: aliceJar }
      );
      const bobMembership = roster.data.find((member: any) => member.user_id === bob.id);
      assert.ok(bobMembership);
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${dmClassId}/members/${bobMembership.id}`,
            { jar: bobJar }
          )
        ).status,
        200
      );

      const afterLeaving = await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
        jar: aliceJar,
        body: { body: "still there?" },
      });
      assert.equal(afterLeaving.status, 403);
      assert.equal(afterLeaving.data.code, "DM_FORBIDDEN");
      const historyAfterLeaving = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages`,
        { jar: bobJar }
      );
      assert.equal(historyAfterLeaving.status, 200);
      assert.ok(historyAfterLeaving.data.messages.length >= 4);
    });

    await runStep("Chat preferences mute and block specific people", async () => {
      const aliceJar = new CookieJar();
      const bobJar = new CookieJar();
      for (const [name, jar] of [
        ["pref_alice", aliceJar],
        ["pref_bob", bobJar],
      ] as Array<[string, CookieJar]>) {
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
              body: { username: name, password: "CorrectHorseBattery42!" },
            })
          ).status,
          201
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
              jar,
              body: { username: name, password: "CorrectHorseBattery42!" },
            })
          ).status,
          200
        );
      }

      const alice = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: aliceJar })).data;
      const bob = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: bobJar })).data;

      const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: aliceJar,
        body: { name: "Preferences Class" },
      });
      assert.equal(created.status, 201);
      const prefClassId = created.data.id;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: bobJar,
            body: { invite_code: created.data.invite_code },
          })
        ).status,
        200
      );

      // --- Direct messages -------------------------------------------------
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
            jar: aliceJar,
            body: { body: "First direct message" },
          })
        ).status,
        201
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: bobJar })).data.unread_count,
        1
      );

      const noParams = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/dm/${alice.id}/preferences`,
        { jar: bobJar, body: {} }
      );
      assert.equal(noParams.status, 400);
      assert.equal(noParams.data.code, "INVALID_INPUT");

      const wrongType = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/dm/${alice.id}/preferences`,
        { jar: bobJar, body: { muted: "yes" } }
      );
      assert.equal(wrongType.status, 400);

      const unknownPrefField = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/dm/${alice.id}/preferences`,
        { jar: bobJar, body: { muted: true, role: "admin" } }
      );
      assert.equal(unknownPrefField.status, 400);
      assert.equal(unknownPrefField.data.code, "UNKNOWN_FIELD");

      const selfPrefs = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/dm/${bob.id}/preferences`,
        { jar: bobJar, body: { muted: true } }
      );
      assert.equal(selfPrefs.status, 400);
      assert.equal(selfPrefs.data.code, "SELF_MESSAGE");

      const muted = await apiRequest(srv.baseUrl, "PATCH", `/api/dm/${alice.id}/preferences`, {
        jar: bobJar,
        body: { muted: true },
      });
      assert.equal(muted.status, 200);
      assert.deepEqual(
        { muted: muted.data.muted, blocked: muted.data.blocked },
        { muted: true, blocked: false }
      );

      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: bobJar })).data.unread_count,
        0,
        "muting must suppress unread notifications"
      );
      const mutedContacts = await apiRequest(srv.baseUrl, "GET", "/api/dm/conversations", {
        jar: bobJar,
      });
      const mutedThread = mutedContacts.data.conversations.find(
        (conversation: any) => conversation.user_id === alice.id
      );
      assert.equal(mutedThread.muted, true);
      assert.equal(mutedThread.unread_count, 0);

      // Muting never hides history; the thread is still readable.
      const mutedHistory = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${alice.id}/messages`,
        { jar: bobJar }
      );
      assert.equal(mutedHistory.status, 200);
      assert.equal(mutedHistory.data.peer.muted, true);
      assert.ok(mutedHistory.data.messages.length >= 1);

      const blocked = await apiRequest(srv.baseUrl, "PATCH", `/api/dm/${alice.id}/preferences`, {
        jar: bobJar,
        body: { blocked: true },
      });
      assert.equal(blocked.status, 200);
      assert.equal(blocked.data.blocked, true);
      assert.equal(blocked.data.muted, true, "blocking keeps the existing mute flag");

      const aliceBlockedSend = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/dm/${bob.id}/messages`,
        { jar: aliceJar, body: { body: "Are you there?" } }
      );
      assert.equal(aliceBlockedSend.status, 403);
      assert.equal(aliceBlockedSend.data.code, "DM_BLOCKED");

      const bobBlockedSend = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/dm/${alice.id}/messages`,
        { jar: bobJar, body: { body: "I blocked you" } }
      );
      assert.equal(bobBlockedSend.status, 403);
      assert.equal(bobBlockedSend.data.code, "DM_BLOCKED");

      const aliceSeesBlock = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/dm/${bob.id}/messages`,
        { jar: aliceJar }
      );
      assert.equal(aliceSeesBlock.status, 200);
      assert.equal(aliceSeesBlock.data.peer.blocked_by_peer, true);
      assert.equal(aliceSeesBlock.data.peer.blocked, false);

      // Reversible: unblocking restores delivery, muting stays independent.
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/dm/${alice.id}/preferences`, {
            jar: bobJar,
            body: { blocked: false },
          })
        ).data.blocked,
        false
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/dm/${bob.id}/messages`, {
            jar: aliceJar,
            body: { body: "Back again" },
          })
        ).status,
        201
      );
      assert.equal(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: bobJar })).data.unread_count,
        0,
        "still muted, so the second message must not raise the badge"
      );

      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/dm/${alice.id}/preferences`, {
            jar: bobJar,
            body: { muted: false },
          })
        ).data.muted,
        false
      );
      assert.ok(
        (await apiRequest(srv.baseUrl, "GET", "/api/dm/summary", { jar: bobJar })).data
          .unread_count >= 2,
        "unmuting restores the unread counter"
      );

      // --- Group chat ------------------------------------------------------
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${prefClassId}/chat/messages`, {
            jar: aliceJar,
            body: { body: "Group one" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${prefClassId}/chat/messages`, {
            jar: aliceJar,
            body: { body: "Group two" },
          })
        ).status,
        201
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${prefClassId}/chat/summary`, {
            jar: bobJar,
          })
        ).data.unread_count,
        2
      );

      const emptyMutes = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${prefClassId}/chat/mutes`,
        { jar: bobJar }
      );
      assert.deepEqual(emptyMutes.data.muted_user_ids, []);

      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "PATCH",
            `/api/classrooms/${prefClassId}/chat/mutes/${alice.id}`,
            { jar: bobJar, body: { muted: true } }
          )
        ).status,
        200
      );
      assert.deepEqual(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${prefClassId}/chat/mutes`, {
            jar: bobJar,
          })
        ).data.muted_user_ids,
        [alice.id]
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${prefClassId}/chat/summary`, {
            jar: bobJar,
          })
        ).data.unread_count,
        0,
        "muting one sender removes their messages from the badge"
      );

      const selfMute = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/classrooms/${prefClassId}/chat/mutes/${bob.id}`,
        { jar: bobJar, body: { muted: true } }
      );
      assert.equal(selfMute.status, 400);

      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "PATCH",
            `/api/classrooms/${prefClassId}/chat/mutes/${alice.id}`,
            { jar: bobJar, body: { muted: false } }
          )
        ).status,
        200
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", `/api/classrooms/${prefClassId}/chat/summary`, {
            jar: bobJar,
          })
        ).data.unread_count,
        2,
        "unmuting restores the group badge"
      );
    });

    await runStep(
      "Reactions, read receipts, presence, settings permissions & push hardening",
      async () => {
        const owner = new CookieJar();
        const member = new CookieJar();
        const outsider = new CookieJar();

        for (const [name, jar] of [
          ["feature_owner", owner],
          ["feature_member", member],
          ["feature_outsider", outsider],
        ] as Array<[string, CookieJar]>) {
          assert.equal(
            (
              await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
                body: { username: name, password: "CorrectHorseBattery42!" },
              })
            ).status,
            201
          );
          assert.equal(
            (
              await apiRequest(srv.baseUrl, "POST", "/api/auth/login", {
                jar,
                body: { username: name, password: "CorrectHorseBattery42!" },
              })
            ).status,
            200
          );
        }

        const ownerMe = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: owner }))
          .data;
        const memberMe = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: member }))
          .data;
        const outsiderMe = (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", {
          jar: outsider,
        })).data;
        assert.ok(ownerMe.last_seen_at, "presence is recorded on authenticated requests");
        const created = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
          jar: owner,
          body: { name: "Feature Class" },
        });
        assert.equal(created.status, 201);
        const featureClassId = created.data.id;
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
              jar: member,
              body: { invite_code: created.data.invite_code },
            })
          ).status,
          200
        );

        // --- Presence is exposed only to people in the same group -----------
        const members = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/classrooms/${featureClassId}/members`,
          { jar: member }
        );
        assert.equal(members.status, 200);
        assert.ok(
          members.data.every((row: any) => typeof row.last_seen_at === "string"),
          "member list carries last_seen_at"
        );

        // --- Group reactions -------------------------------------------------
        const sentByOwner = await apiRequest(
          srv.baseUrl,
          "POST",
          `/api/classrooms/${featureClassId}/chat/messages`,
          { jar: owner, body: { body: "Reaction target" } }
        );
        assert.equal(sentByOwner.status, 201);
        const messageId = sentByOwner.data.id;

        const putReaction = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/classrooms/${featureClassId}/chat/messages/${messageId}/reaction`,
          { jar: member, body: { reaction: "heart" } }
        );
        assert.equal(putReaction.status, 200);
        assert.deepEqual(
          putReaction.data.reactions.map((row: any) => [row.reaction, row.count, row.me]),
          [["heart", 1, true]]
        );

        // A different emoji replaces the previous one; one row per user/message.
        const replaceReaction = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/classrooms/${featureClassId}/chat/messages/${messageId}/reaction`,
          { jar: member, body: { reaction: "party" } }
        );
        assert.equal(replaceReaction.status, 200);
        assert.deepEqual(
          replaceReaction.data.reactions.map((row: any) => [row.reaction, row.count]),
          [["party", 1]]
        );
        assert.equal(
          (
            srv.db
              .prepare(
                "SELECT COUNT(*) AS count FROM class_message_reactions WHERE message_id = ? AND user_id = ?"
              )
              .get(messageId, memberMe.id) as { count: number }
          ).count,
          1
        );

        const invalidReaction = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/classrooms/${featureClassId}/chat/messages/${messageId}/reaction`,
          { jar: member, body: { reaction: "rocket" } }
        );
        assert.equal(invalidReaction.status, 400);
        assert.equal(invalidReaction.data.code, "INVALID_REACTION");

        const extraReactionField = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/classrooms/${featureClassId}/chat/messages/${messageId}/reaction`,
          { jar: member, body: { reaction: "like", role: "admin" } }
        );
        assert.equal(extraReactionField.status, 400);
        assert.equal(extraReactionField.data.code, "UNKNOWN_FIELD");

        const outsiderReaction = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/classrooms/${featureClassId}/chat/messages/${messageId}/reaction`,
          { jar: outsider, body: { reaction: "like" } }
        );
        assert.ok(
          outsiderReaction.status === 403 || outsiderReaction.status === 404,
          "non-members must not learn class contents"
        );

        // --- Read receipts ---------------------------------------------------
        const beforeRead = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/classrooms/${featureClassId}/chat/messages`,
          { jar: owner }
        );
        assert.deepEqual(
          beforeRead.data.messages.find((row: any) => row.id === messageId).read_by,
          []
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${featureClassId}/chat/read`, {
              jar: member,
              body: {},
            })
          ).status,
          200
        );
        const afterRead = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/classrooms/${featureClassId}/chat/messages`,
          { jar: owner }
        );
        const ownerMessage = afterRead.data.messages.find((row: any) => row.id === messageId);
        assert.equal(ownerMessage.read_by.length, 1);
        assert.equal(ownerMessage.read_by[0].user_id, memberMe.id);
        assert.equal(ownerMessage.reactions[0].reaction, "party");
        assert.equal(ownerMessage.reactions[0].me, false);

        const memberMessage = await apiRequest(
          srv.baseUrl,
          "POST",
          `/api/classrooms/${featureClassId}/chat/messages`,
          { jar: member, body: { body: "From member" } }
        );
        const memberView = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/classrooms/${featureClassId}/chat/messages`,
          { jar: member }
        );
        assert.deepEqual(
          memberView.data.messages.find((row: any) => row.id === memberMessage.data.id).read_by,
          [],
          "only the sender sees who read a message"
        );

        // --- Direct message reactions and receipt ---------------------------
        const dmSent = await apiRequest(
          srv.baseUrl,
          "POST",
          `/api/dm/${ownerMe.id}/messages`,
          { jar: member, body: { body: "DM reaction target" } }
        );
        assert.equal(dmSent.status, 201);
        const dmId = dmSent.data.id;
        const dmReaction = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/dm/${memberMe.id}/messages/${dmId}/reaction`,
          { jar: owner, body: { reaction: "wow" } }
        );
        assert.equal(dmReaction.status, 200);
        assert.deepEqual(
          dmReaction.data.reactions.map((row: any) => [row.reaction, row.count]),
          [["wow", 1]]
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", `/api/dm/${memberMe.id}/read`, {
              jar: owner,
              body: {},
            })
          ).status,
          200
        );
        const dmHistory = await apiRequest(
          srv.baseUrl,
          "GET",
          `/api/dm/${ownerMe.id}/messages`,
          { jar: member }
        );
        const dmRow = dmHistory.data.messages.find((row: any) => row.id === dmId);
        assert.equal(dmRow.reactions[0].reaction, "wow");
        assert.equal(dmRow.read_by.length, 1, "the sender sees that the peer read it");

        const dmCrossTalk = await apiRequest(
          srv.baseUrl,
          "PUT",
          `/api/dm/${outsiderMe.id}/messages/${dmId}/reaction`,
          { jar: owner, body: { reaction: "like" } }
        );
        assert.ok(
          dmCrossTalk.status === 403 || dmCrossTalk.status === 404,
          "a reaction cannot escape its conversation"
        );

        // --- Flexible classroom settings ------------------------------------
        const enableMemberEvents = await apiRequest(
          srv.baseUrl,
          "PATCH",
          `/api/classrooms/${featureClassId}`,
          { jar: owner, body: { members_can_create_events: true, chat_enabled: true } }
        );
        assert.equal(enableMemberEvents.status, 200);
        assert.equal(enableMemberEvents.data.members_can_create_events, true);
        assert.equal(enableMemberEvents.data.chat_enabled, true);

        const starts = new Date(Date.now() + 3_600_000);
        const ends = new Date(starts.getTime() + 2_700_000);
        const memberEvent = await apiRequest(
          srv.baseUrl,
          "POST",
          `/api/classrooms/${featureClassId}/events`,
          {
            jar: member,
            body: {
              title: "Member lesson",
              starts_at: starts.toISOString(),
              ends_at: ends.toISOString(),
            },
          }
        );
        assert.equal(memberEvent.status, 201);

        const memberEdit = await apiRequest(
          srv.baseUrl,
          "PATCH",
          `/api/classrooms/${featureClassId}/events/${memberEvent.data.id}`,
          { jar: member, body: { title: "Changed by member" } }
        );
        assert.equal(memberEdit.status, 403, "members may create but not edit events");

        assert.equal(
          (
            await apiRequest(srv.baseUrl, "PATCH", `/api/classrooms/${featureClassId}`, {
              jar: owner,
              body: { members_can_create_events: false },
            })
          ).status,
          200
        );
        assert.equal(
          (
            await apiRequest(srv.baseUrl, "POST", `/api/classrooms/${featureClassId}/events`, {
              jar: member,
              body: {
                title: "Blocked lesson",
                starts_at: starts.toISOString(),
                ends_at: ends.toISOString(),
              },
            })
          ).status,
          403
        );

        const unknownSettingsField = await apiRequest(
          srv.baseUrl,
          "PATCH",
          `/api/classrooms/${featureClassId}`,
          { jar: owner, body: { members_can_create_events: true, role: "admin" } }
        );
        assert.equal(unknownSettingsField.status, 400);
        assert.equal(unknownSettingsField.data.code, "UNKNOWN_FIELD");

        // --- Push subscription hardening (SSRF + schema) ---------------------
        assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/wp/abc"), true);
        assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/abc"), true);
        assert.equal(isAllowedPushEndpoint("https://evil.example/collect"), false);
        assert.equal(isAllowedPushEndpoint("http://fcm.googleapis.com/wp/abc"), false);
        assert.equal(isAllowedPushEndpoint("https://user:pass@fcm.googleapis.com/wp/abc"), false);
        assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.example/x"), false);

        const publicKey = await apiRequest(srv.baseUrl, "GET", "/api/push/public-key", {
          jar: owner,
        });
        assert.equal(publicKey.status, 200);
        assert.ok(publicKey.data.public_key.length > 40);

        const subscribe = await apiRequest(srv.baseUrl, "POST", "/api/push/subscribe", {
          jar: owner,
          body: {
            endpoint: "https://fcm.googleapis.com/wp/test-endpoint",
            keys: { p256dh: "B".repeat(65), auth: "a".repeat(22) },
          },
        });
        assert.equal(subscribe.status, 201);
        assert.equal(
          (
            srv.db
              .prepare("SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?")
              .get(ownerMe.id) as { count: number }
          ).count,
          1
        );

        const evilSubscribe = await apiRequest(srv.baseUrl, "POST", "/api/push/subscribe", {
          jar: owner,
          body: {
            endpoint: "https://evil.example/collect",
            keys: { p256dh: "B".repeat(65), auth: "a".repeat(22) },
          },
        });
        assert.equal(evilSubscribe.status, 400);
        assert.equal(evilSubscribe.data.code, "INVALID_SUBSCRIPTION");

        const unknownSubscribeField = await apiRequest(
          srv.baseUrl,
          "POST",
          "/api/push/subscribe",
          {
            jar: owner,
            body: {
              endpoint: "https://fcm.googleapis.com/wp/test-endpoint-2",
              keys: { p256dh: "B".repeat(65), auth: "a".repeat(22) },
              role: "admin",
            },
          }
        );
        assert.equal(unknownSubscribeField.status, 400);
        assert.equal(unknownSubscribeField.data.code, "UNKNOWN_FIELD");

        const unsubscribed = await apiRequest(srv.baseUrl, "DELETE", "/api/push/subscribe", {
          jar: owner,
          body: { endpoint: "https://fcm.googleapis.com/wp/test-endpoint" },
        });
        assert.equal(unsubscribed.status, 204);
        assert.equal(
          (
            srv.db
              .prepare("SELECT COUNT(*) AS count FROM push_subscriptions WHERE user_id = ?")
              .get(ownerMe.id) as { count: number }
          ).count,
          0
        );
      }
    );

    await runStep("Old databases upgrade to the latest schema idempotently", async () => {
      const oldDbPath = path.join(tmpDir, "old_schema.sqlite");
      const oldDb = new Database(oldDbPath);
      oldDb.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          email TEXT,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE classrooms (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          description TEXT,
          owner_id TEXT NOT NULL,
          invite_code TEXT UNIQUE NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE members (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          classroom_id TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
          created_at TEXT NOT NULL
        );
        CREATE TABLE events (
          id TEXT PRIMARY KEY,
          classroom_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          starts_at TEXT NOT NULL,
          ends_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      const now = new Date().toISOString();
      oldDb
        .prepare("INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
        .run("usr_old_owner", "old_owner", "old@example.com", "x", now);
      oldDb
        .prepare(
          "INSERT INTO classrooms (id, name, description, owner_id, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
        )
        .run("cr_old", "Old Class", "legacy", "usr_old_owner", "OLD001", now, now);
      oldDb
        .prepare("INSERT INTO members (id, user_id, classroom_id, role, created_at) VALUES (?, ?, ?, ?, ?)")
        .run("mem_old", "usr_old_owner", "cr_old", "owner", now);
      oldDb
        .prepare(
          "INSERT INTO events (id, classroom_id, creator_id, title, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run("ev_old", "cr_old", "usr_old_owner", "Legacy event", now, now, now, now);
      oldDb.close();

      const oldSrv = await startTestServer(oldDbPath, { enableRateLimit: false });
      try {
        assert.equal(
           (oldSrv.db.prepare("SELECT username FROM users WHERE id = ?").get("usr_old_owner") as { username: string }).username,
          "old_owner"
        );
        assert.equal(
           (oldSrv.db.prepare("SELECT name FROM classrooms WHERE id = ?").get("cr_old") as { name: string }).name,
          "Old Class"
        );
        assert.equal(
           (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count,
          1
        );
        const version =  (oldSrv.db
          .prepare("SELECT MAX(version) AS version FROM schema_migrations")
          .get() as { version: number }).version;
        assert.equal(version, 22);
        // Migration 20 adds author-private member notes; a legacy database must
        // pick the table up without losing a row.
        const noteTable = oldSrv.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member_notes'")
          .get() as { name: string } | undefined;
        assert.equal(noteTable?.name, "member_notes");
        assert.equal(
          (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM member_notes").get() as { count: number }).count,
          0
        );
        const userColumns = (
          oldSrv.db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>
        ).map((column) => column.name);
        const classroomColumns = (
          oldSrv.db.prepare("PRAGMA table_info(classrooms)").all() as Array<{ name: string }>
        ).map((column) => column.name);
        assert.ok(userColumns.includes("avatar_version"));
        assert.ok(userColumns.includes("display_name"));
        // Migration 19 must not lock existing people out of password recovery:
        // an address recorded before verification existed counts as confirmed.
        const migratedEmail =  (oldSrv.db
          .prepare("SELECT email, email_verified_at, pending_email FROM users WHERE id = ?")
          .get("usr_old_owner") as {
          email: string | null;
          email_verified_at: string | null;
          pending_email: string | null;
        });
        assert.equal(migratedEmail.email, "old@example.com");
        assert.ok(migratedEmail.email_verified_at, "legacy addresses stay confirmed");
        assert.equal(migratedEmail.pending_email, null);
        assert.equal(
          (
            oldSrv.db.prepare("SELECT display_name FROM users WHERE id = ?").get("usr_old_owner") as {
              display_name: string;
            }
          ).display_name,
          "old_owner",
          "migration backfills the visible name from the old login handle"
        );
        assert.ok(classroomColumns.includes("chat_enabled"));
        assert.ok(classroomColumns.includes("is_closed"));
        assert.ok(classroomColumns.includes("max_members"));
        const eventColumns = (
          oldSrv.db.prepare("PRAGMA table_info(events)").all() as Array<{ name: string }>
        ).map((column) => column.name);
        assert.ok(eventColumns.includes("color"));
        assert.ok(eventColumns.includes("event_type"));
        assert.ok(eventColumns.includes("audience"));
        assert.ok(eventColumns.includes("sequence"));
        assert.ok(eventColumns.includes("reminder_minutes"));
        assert.ok(eventColumns.includes("reminder_channels"));
        // Migration 22 keeps the zone of the event's own day and lets a yearly
        // personal series be deleted in one go.
        assert.ok(eventColumns.includes("timezone"));
        const personalColumns = (
          oldSrv.db.prepare("PRAGMA table_info(personal_events)").all() as Array<{ name: string }>
        ).map((column) => column.name);
        assert.ok(personalColumns.includes("timezone"));
        assert.ok(personalColumns.includes("series_id"));
        const boardColumns = (
          oldSrv.db.prepare("PRAGMA table_info(class_board_items)").all() as Array<{ name: string }>
        ).map((column) => column.name);
        for (const column of ["kind", "title", "body", "date_at", "pinned", "x", "y", "z", "creator_id"]) {
          assert.ok(boardColumns.includes(column), `board column ${column} exists`);
        }
        assert.equal(
           (oldSrv.db.prepare("SELECT color FROM events WHERE id = ?").get("ev_old") as { color: string }).color,
          "zinc"
        );
        assert.equal(
           (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM messages").get() as { count: number }).count,
          0
        );
        assert.equal(
          (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM direct_messages").get() as { count: number }).count,
          0
        );
        assert.equal(
          (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM direct_message_read_state").get() as { count: number }).count,
          0
        );
        assert.equal(
          (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM direct_message_preferences").get() as { count: number }).count,
          0
        );
        assert.equal(
          (oldSrv.db.prepare("SELECT COUNT(*) AS count FROM class_chat_mutes").get() as { count: number }).count,
          0
        );
      } finally {
        await oldSrv.close();
      }

      // A second startup must not re-apply migrations or duplicate data.
      const oldSrvAgain = await startTestServer(oldDbPath, { enableRateLimit: false });
      try {
        assert.equal(
           (oldSrvAgain.db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count,
          1
        );
        assert.equal(
           (oldSrvAgain.db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get() as { count: number }).count,
          22
        );
      } finally {
        await oldSrvAgain.close();
      }
    });


    // =========================================================================
    // Personal calendar: privacy, per-user overlay, conflicts & ICS import
    // =========================================================================
    console.log("\nPersonal Calendar: privacy, overlay state, overlaps, ICS import");

    await runStep("ICS parser expands recurrences, time zones and all-day events", () => {
      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "X-WR-CALNAME:Учёба",
        "BEGIN:VEVENT",
        "UID:daily-1",
        "DTSTART:20260105T090000Z",
        "DTEND:20260105T100000Z",
        "SUMMARY:Зарядка\\, команда",
        "RRULE:FREQ=DAILY;COUNT=5",
        "EXDATE:20260107T090000Z",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:weekly-1",
        "DTSTART:20260115T120000Z",
        "DURATION:PT1H30M",
        "SUMMARY:Секция",
        "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=3",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:all-day-1",
        "DTSTART;VALUE=DATE:20260201",
        "DTEND;VALUE=DATE:20260202",
        "SUMMARY:Каникулы",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:tz-1",
        "DTSTART;TZID=Europe/Moscow:20260301T100000",
        "DTEND;TZID=Europe/Moscow:20260301T110000",
        "SUMMARY:Москва",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:cancelled-1",
        "DTSTART:20260305T100000Z",
        "DTEND:20260305T110000Z",
        "SUMMARY:Отменено",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "END:VCALENDAR",
        // Folding: a continuation line must be glued back before parsing.
        "",
      ].join("\r\n");
      const parsed = parseIcsCalendar(ics);
      assert.equal(parsed.calendarName, "Учёба");
      assert.equal(parsed.events.length, 4, "cancelled VEVENT is skipped");

      const daily = parsed.events.find((event) => event.uid === "daily-1");
      assert.ok(daily);
      assert.equal(daily!.summary.includes("Зарядка"), true);
      const dailyOccurrences = expandIcsEvent(
        daily!,
        Date.UTC(2026, 0, 1),
        Date.UTC(2026, 1, 1)
      );
      assert.deepEqual(
        dailyOccurrences.map((occurrence) => occurrence.start.toISOString().slice(0, 10)),
        ["2026-01-05", "2026-01-06", "2026-01-08", "2026-01-09"],
        "EXDATE removes exactly one occurrence"
      );

      const weekly = parsed.events.find((event) => event.uid === "weekly-1");
      assert.ok(weekly);
      const weeklyOccurrences = expandIcsEvent(
        weekly!,
        Date.UTC(2026, 0, 1),
        Date.UTC(2026, 1, 1)
      );
      assert.deepEqual(
        weeklyOccurrences.map((occurrence) => occurrence.start.toISOString().slice(0, 10)),
        ["2026-01-19", "2026-01-21", "2026-01-26"],
        "weekly BYDAY respects COUNT and starts after DTSTART"
      );
      assert.equal(
        weeklyOccurrences[0].end.getTime() - weeklyOccurrences[0].start.getTime(),
        90 * 60_000,
        "DURATION defines the length"
      );

      const allDay = parsed.events.find((event) => event.uid === "all-day-1");
      assert.ok(allDay);
      assert.equal(allDay!.allDay, true);
      assert.equal(allDay!.start.toISOString(), "2026-02-01T00:00:00.000Z");
      assert.equal(allDay!.end.toISOString(), "2026-02-02T00:00:00.000Z");

      const moscow = parsed.events.find((event) => event.uid === "tz-1");
      assert.ok(moscow);
      assert.equal(
        moscow!.start.toISOString(),
        "2026-03-01T07:00:00.000Z",
        "TZID wall time is converted to UTC (MSK = UTC+3)"
      );
    });

    await runStep("Annual celebrations keep their own day, not the first of the month", () => {
      const expand = (lines: string[], from: string, to: string) => {
        const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");
        const parsed = parseIcsCalendar(ics);
        assert.equal(parsed.events.length, 1, "one VEVENT is parsed");
        return expandIcsEvent(parsed.events[0], Date.parse(from), Date.parse(to)).map((occurrence) =>
          occurrence.start.toISOString()
        );
      };

      // The reported bug: a plain FREQ=YEARLY shifted every date to the 1st and
      // silently dropped the current year.
      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:anniversary-1",
            "DTSTART;VALUE=DATE:20260314",
            "DTEND;VALUE=DATE:20260315",
            "SUMMARY:Годовщина",
            "RRULE:FREQ=YEARLY",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2030-12-31T00:00:00Z"
        ),
        [
          "2026-03-14T00:00:00.000Z",
          "2027-03-14T00:00:00.000Z",
          "2028-03-14T00:00:00.000Z",
          "2029-03-14T00:00:00.000Z",
          "2030-03-14T00:00:00.000Z",
        ],
        "every year keeps the day of the first occurrence, starting with it"
      );

      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:anniversary-count",
            "DTSTART;VALUE=DATE:20261225",
            "DTEND;VALUE=DATE:20261226",
            "SUMMARY:Праздник",
            "RRULE:FREQ=YEARLY;COUNT=3",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2035-12-31T00:00:00Z"
        ),
        [
          "2026-12-25T00:00:00.000Z",
          "2027-12-25T00:00:00.000Z",
          "2028-12-25T00:00:00.000Z",
        ],
        "COUNT counts the anchor year too"
      );

      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:anniversary-until",
            "DTSTART;VALUE=DATE:20260509",
            "DTEND;VALUE=DATE:20260510",
            "SUMMARY:День Победы",
            "RRULE:FREQ=YEARLY;UNTIL=20280509T000000Z",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2035-12-31T00:00:00Z"
        ),
        [
          "2026-05-09T00:00:00.000Z",
          "2027-05-09T00:00:00.000Z",
          "2028-05-09T00:00:00.000Z",
        ],
        "UNTIL is inclusive of its own instant"
      );

      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:anniversary-interval",
            "DTSTART;VALUE=DATE:20260210",
            "DTEND;VALUE=DATE:20260211",
            "SUMMARY:Раз в два года",
            "RRULE:FREQ=YEARLY;INTERVAL=2",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2032-12-31T00:00:00Z"
        ),
        [
          "2026-02-10T00:00:00.000Z",
          "2028-02-10T00:00:00.000Z",
          "2030-02-10T00:00:00.000Z",
          "2032-02-10T00:00:00.000Z",
        ],
        "INTERVAL=2 skips every other year"
      );

      // 29 February exists only every fourth year; a celebration must still be
      // visible, so the last day of the month stands in (28 February).
      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:leap-1",
            "DTSTART;VALUE=DATE:20280229",
            "DTEND;VALUE=DATE:20280301",
            "SUMMARY:Редкий день",
            "RRULE:FREQ=YEARLY",
            "END:VEVENT",
          ],
          "2028-01-01T00:00:00Z",
          "2032-12-31T00:00:00Z"
        ),
        [
          "2028-02-29T00:00:00.000Z",
          "2029-02-28T00:00:00.000Z",
          "2030-02-28T00:00:00.000Z",
          "2031-02-28T00:00:00.000Z",
          "2032-02-29T00:00:00.000Z",
        ],
        "29 February falls back to the last day of February"
      );

      // The same off-by-a-month bug hit MONTHLY: the anchor day must survive,
      // while a day that a short month does not have is skipped, not clamped.
      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:monthly-14",
            "DTSTART:20260314T180000Z",
            "DTEND:20260314T190000Z",
            "SUMMARY:Ежемесячное",
            "RRULE:FREQ=MONTHLY;COUNT=4",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2027-01-01T00:00:00Z"
        ),
        [
          "2026-03-14T18:00:00.000Z",
          "2026-04-14T18:00:00.000Z",
          "2026-05-14T18:00:00.000Z",
          "2026-06-14T18:00:00.000Z",
        ],
        "monthly occurrences keep the day and the hour"
      );

      assert.deepEqual(
        expand(
          [
            "BEGIN:VEVENT",
            "UID:monthly-31",
            "DTSTART:20260131T090000Z",
            "DTEND:20260131T100000Z",
            "SUMMARY:Конец месяца",
            "RRULE:FREQ=MONTHLY",
            "END:VEVENT",
          ],
          "2026-01-01T00:00:00Z",
          "2026-06-30T00:00:00Z"
        ),
        [
          "2026-01-31T09:00:00.000Z",
          "2026-03-31T09:00:00.000Z",
          "2026-05-31T09:00:00.000Z",
        ],
        "a 31st does not slide to the 28th of February"
      );

      // A yearly series written in a time zone keeps its wall clock across the
      // summer-time switch.
      const ics = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "BEGIN:VEVENT",
        "UID:tz-yearly",
        "DTSTART;TZID=Europe/Berlin:20260704T090000",
        "DTEND;TZID=Europe/Berlin:20260704T100000",
        "SUMMARY:Берлин",
        "RRULE:FREQ=YEARLY",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");
      const parsed = parseIcsCalendar(ics);
      const occurrences = expandIcsEvent(
        parsed.events[0],
        Date.parse("2026-01-01T00:00:00Z"),
        Date.parse("2029-12-31T00:00:00Z")
      );
      assert.equal(occurrences.length, 4);
      for (const occurrence of occurrences) {
        const wall = wallParts(occurrence.start, "Europe/Berlin");
        assert.equal(wall.month, 7);
        assert.equal(wall.day, 4);
        assert.equal(wall.hours, 9, "09:00 local stays 09:00 local");
      }
      assert.equal(
        new Set(occurrences.map((occurrence) => occurrence.start.toISOString())).size,
        4,
        "summer and winter offsets differ, the instants do not collide"
      );
    });

    await runStep("Subscription URLs are HTTPS-only and refuse private networks", () => {
      assert.equal(
        validateCalendarSourceUrl(
          "https://calendar.google.com/calendar/ical/abc%40gmail.com/private-123/basic.ics"
        ).ok,
        true
      );
      assert.equal(validateCalendarSourceUrl("http://calendar.google.com/x.ics").code, "INSECURE_URL");
      assert.equal(validateCalendarSourceUrl("https://localhost/x.ics").code, "BLOCKED_HOST");
      assert.equal(validateCalendarSourceUrl("https://127.0.0.1/x.ics").code, "BLOCKED_HOST");
      assert.equal(validateCalendarSourceUrl("https://10.1.2.3/x.ics").code, "BLOCKED_HOST");
      assert.equal(validateCalendarSourceUrl("https://169.254.169.254/latest/meta-data").code, "BLOCKED_HOST");
      assert.equal(validateCalendarSourceUrl("https://[::1]/x.ics").code, "BLOCKED_HOST");
      assert.equal(
        validateCalendarSourceUrl("https://user:pass@example.com/x.ics").code,
        "INVALID_URL"
      );
      assert.equal(
        validateCalendarSourceUrl("https://example.com:8080/x.ics").code,
        "INVALID_URL"
      );
      assert.equal(validateCalendarSourceUrl("file:///etc/passwd").code, "INSECURE_URL");
      assert.equal(validateCalendarSourceUrl("not a url").code, "INVALID_URL");
      assert.equal(validateCalendarSourceUrl("https://something/x.ics").code, "BLOCKED_HOST");

      assert.equal(isPrivateAddress("127.0.0.1"), true);
      assert.equal(isPrivateAddress("172.16.0.1"), true);
      assert.equal(isPrivateAddress("192.168.1.1"), true);
      assert.equal(isPrivateAddress("8.8.8.8"), false);
      assert.equal(isPrivateAddress("::1"), true);
      assert.equal(isPrivateAddress("fd00::1"), true);
      assert.equal(isPrivateAddress("2001:4860:4860::8888"), false);

      // The notation must not decide the answer: a DNS answer can spell the same
      // address in several ways, and all of them have to be judged by value.
      assert.equal(isPrivateAddress("fe80::1"), true);
      assert.equal(isPrivateAddress("fe90::1"), true, "fe80::/10 covers fe90::");
      assert.equal(isPrivateAddress("febf::1"), true);
      assert.equal(isPrivateAddress("ff02::1"), true);
      assert.equal(isPrivateAddress("::ffff:127.0.0.1"), true);
      assert.equal(isPrivateAddress("::ffff:8.8.8.8"), false);
      assert.equal(
        isPrivateAddress("0:0:0:0:0:ffff:7f00:1"),
        true,
        "an uncompressed IPv4-mapped loopback is still loopback"
      );
      assert.equal(isPrivateAddress("0:0:0:0:0:ffff:0808:0808"), false);
      assert.equal(isPrivateAddress("::7f00:1"), true, "IPv4-compatible form is refused");
      assert.equal(isPrivateAddress("::192.168.1.1"), true);
      assert.equal(isPrivateAddress("2002:7f00:1::1"), true, "6to4 wrapping loopback");
      assert.equal(isPrivateAddress("2002:0808:0808::1"), false);
      assert.equal(isPrivateAddress("2001:db8::1"), true);
    });

    await runStep("DNS pinning honours both Node lookup shapes", () => {
      const answers = [
        { address: "2a00:1450:4010:c0e::64", family: 6 },
        { address: "142.250.74.100", family: 4 },
      ];
      const lookup = createPinnedLookup((_hostname, _options, callback) => callback(null, answers));

      let arrayResult: unknown;
      lookup("calendar.google.com", { all: true }, (error, address) => {
        assert.equal(error, null);
        arrayResult = address;
      });
      assert.ok(
        Array.isArray(arrayResult),
        "all:true must receive an array, otherwise Node throws ERR_INVALID_IP_ADDRESS"
      );
      assert.deepEqual(arrayResult, answers);

      let singleAddress = "";
      let singleFamily = 0;
      lookup("calendar.google.com", { all: false }, (error, address, family) => {
        assert.equal(error, null);
        assert.equal(typeof address, "string");
        singleAddress = address as string;
        singleFamily = family as number;
      });
      assert.equal(singleAddress, "142.250.74.100", "IPv4 is preferred when both families exist");
      assert.equal(singleFamily, 4);

      const blockedLookup = createPinnedLookup((_hostname, _options, callback) =>
        callback(null, [{ address: "127.0.0.1", family: 4 }])
      );
      let blockedCode = "";
      blockedLookup("rebind.example.com", { all: true }, (error) => {
        blockedCode = error?.code || "";
      });
      assert.equal(blockedCode, "BLOCKED_ADDRESS");
    });

    await runStep("Subscription failures explain what to fix", () => {
      const t = translationDict.ru;
      assert.match(subscriptionErrorText("ICS_HTTP_404", t) || "", /Скопируйте адрес iCal/);
      assert.match(subscriptionErrorText("ICS_HTTP_403", t) || "", /Включите публикацию/);
      assert.match(subscriptionErrorText("ICS_HTTP_503", t) || "", /503/);
      assert.match(subscriptionErrorText("ICS_NOT_A_CALENDAR", t) || "", /файл \.ics/);
      assert.match(subscriptionErrorText("ICS_TOO_LARGE", t) || "", /5 МБ/);
      assert.match(subscriptionErrorText("ECONNRESET", t) || "", /связаться/);
      assert.match(subscriptionErrorText("ETIMEDOUT", t) || "", /связаться/);
      assert.match(subscriptionErrorText("BLOCKED_ADDRESS", t) || "", /Скопируйте адрес/);
      assert.equal(subscriptionErrorText("SYNC_FAILED", t), null);
      assert.equal(subscriptionErrorText(null, t), null);
    });

    await runStep("Personal calendar keeps private events private and overlays state per user", async () => {
      const stamp = Date.now().toString(36);
      const aliceJar = new CookieJar();
      const bobJar = new CookieJar();
      const alice = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: aliceJar,
        body: { username: `cal_alice_${stamp}`, password: "CorrectHorseBattery42!" },
      });
      assert.equal(alice.status, 201);
      const bob = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: bobJar,
        body: { username: `cal_bob_${stamp}`, password: "CorrectHorseBattery42!" },
      });
      assert.equal(bob.status, 201);
      const bobId = (
        (await apiRequest(srv.baseUrl, "GET", "/api/auth/me", { jar: bobJar })).data as { id: string }
      ).id;

      const classroom = await apiRequest(srv.baseUrl, "POST", "/api/classrooms", {
        jar: aliceJar,
        body: { name: `Календарь ${stamp}`, description: "Личный календарь" },
      });
      assert.equal(classroom.status, 201);
      const calClassroomId = classroom.data.id as string;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/classrooms/join", {
            jar: bobJar,
            body: { invite_code: classroom.data.invite_code },
          })
        ).status,
        200
      );

      const windowFrom = new Date(Date.now() - 86_400_000).toISOString();
      const windowTo = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const classStart = new Date(Date.now() + 86_400_000);
      classStart.setMinutes(0, 0, 0);
      const classEnd = new Date(classStart.getTime() + 60 * 60_000);

      const classEvent = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${calClassroomId}/events`,
        {
          jar: aliceJar,
          body: {
            title: "Классное собрание",
            description: "Обсуждение плана",
            starts_at: classStart.toISOString(),
            ends_at: classEnd.toISOString(),
            event_type: "meeting",
          },
        }
      );
      assert.equal(classEvent.status, 201);
      const classEventId = classEvent.data.id as string;

      const personalStart = new Date(classStart.getTime() + 30 * 60_000);
      const personal = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar: aliceJar,
        body: {
          title: "Личная тренировка",
          starts_at: personalStart.toISOString(),
          ends_at: new Date(personalStart.getTime() + 60 * 60_000).toISOString(),
          location: "Зал",
          color: "emerald",
        },
      });
      assert.equal(personal.status, 201);
      assert.equal(personal.data.kind, "personal");
      const personalId = personal.data.id as string;

      // A personal event must never appear in the classroom calendar.
      const classEvents = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/classrooms/${calClassroomId}/events`,
        { jar: bobJar }
      );
      assert.equal(
        (classEvents.data as Array<{ id: string }>).some((event) => event.id === personalId),
        false,
        "personal event is not copied into the class calendar"
      );

      const aliceList = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
        { jar: aliceJar }
      );
      assert.equal(aliceList.status, 200);
      assert.equal(aliceList.data.items.length, 2);
      assert.equal(aliceList.data.items[0].kind, "class");
      assert.equal(aliceList.data.items[0].classroom_name, classroom.data.name);
      assert.equal(aliceList.data.items[1].kind, "personal");
      assert.equal(aliceList.data.items[1].source_name, "");

      const bobList = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
        { jar: bobJar }
      );
      assert.equal(bobList.status, 200);
      assert.equal(
        (bobList.data.items as Array<{ kind: string }>).filter((item) => item.kind === "personal")
          .length,
        0,
        "another person cannot see my private event"
      );
      assert.equal(bobList.data.items.length, 1);

      // Bob cannot touch Alice's private event state or delete it.
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/my/state/personal/${personalId}`, {
            jar: bobJar,
            body: { hidden: true },
          })
        ).status,
        404
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "DELETE", `/api/my/events/${personalId}`, {
            jar: bobJar,
          })
        ).status,
        404
      );

      // Bob's overlay is his own: hide + pin + note on the shared class event.
      const overlay = await apiRequest(srv.baseUrl, "PATCH", `/api/my/state/class/${classEventId}`, {
        jar: bobJar,
        body: { hidden: true, pinned: true, note: "Взять ноутбук" },
      });
      assert.equal(overlay.status, 200);
      assert.deepEqual(
        { hidden: overlay.data.hidden, pinned: overlay.data.pinned, note: overlay.data.note },
        { hidden: true, pinned: true, note: "Взять ноутбук" }
      );

      const aliceAfter = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
        { jar: aliceJar }
      );
      const aliceClassItem = (aliceAfter.data.items as CalendarItem[]).find(
        (item) => item.id === classEventId
      );
      assert.equal(aliceClassItem!.hidden, false, "hiding is strictly per user");
      assert.equal(aliceClassItem!.note, null);

      const bobAfter = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
        { jar: bobJar }
      );
      const bobClassItem = (bobAfter.data.items as CalendarItem[]).find(
        (item) => item.id === classEventId
      );
      assert.equal(bobClassItem!.hidden, true);
      assert.equal(bobClassItem!.pinned, true);
      assert.equal(bobClassItem!.note, "Взять ноутбук");

      // RSVP is visible in the personal calendar too.
      const rsvp = await apiRequest(
        srv.baseUrl,
        "PUT",
        `/api/classrooms/${calClassroomId}/events/${classEventId}/rsvp`,
        { jar: bobJar, body: { status: "not_going" } }
      );
      assert.equal(rsvp.status, 200);
      const bobRsvpItem = (
        (
          await apiRequest(
            srv.baseUrl,
            "GET",
            `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
            { jar: bobJar }
          )
        ).data.items as CalendarItem[]
      ).find((item) => item.id === classEventId);
      assert.equal(bobRsvpItem!.my_rsvp, "not_going");

      // Validation and auth
      assert.equal((await apiRequest(srv.baseUrl, "GET", "/api/my/events")).status, 401);
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "GET", "/api/my/events?from=garbage&to=garbage", {
            jar: aliceJar,
          })
        ).status,
        400
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
            jar: aliceJar,
            body: {
              title: "Плохое событие",
              starts_at: classEnd.toISOString(),
              ends_at: classStart.toISOString(),
            },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
            jar: aliceJar,
            body: {
              title: "С лишним полем",
              starts_at: classStart.toISOString(),
              ends_at: classEnd.toISOString(),
              audience: "class",
            },
          })
        ).status,
        400
      );

      // Author-only subgroup event: the author sees it, an unrelated member does not.
      const hiddenFromBob = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${calClassroomId}/events`,
        {
          jar: aliceJar,
          body: {
            title: "Только для автора",
            starts_at: new Date(classStart.getTime() + 2 * 86_400_000).toISOString(),
            ends_at: new Date(classStart.getTime() + 2 * 86_400_000 + 3_600_000).toISOString(),
            audience: "subgroup",
            recipient_ids: [],
          },
        }
      );
      assert.equal(hiddenFromBob.status, 400, "subgroup without recipients is rejected");

      const directToBob = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${calClassroomId}/events`,
        {
          jar: aliceJar,
          body: {
            title: "Только для Боба",
            starts_at: new Date(classStart.getTime() + 2 * 86_400_000).toISOString(),
            ends_at: new Date(classStart.getTime() + 2 * 86_400_000 + 3_600_000).toISOString(),
            audience: "subgroup",
            recipient_ids: [bobId],
          },
        }
      );
      assert.equal(directToBob.status, 201);
      const aliceSubgroup = (
        (
          await apiRequest(
            srv.baseUrl,
            "GET",
            `/api/my/events?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}`,
            { jar: aliceJar }
          )
        ).data.items as CalendarItem[]
      ).some((item) => item.id === directToBob.data.id);
      assert.equal(aliceSubgroup, true, "the author keeps their own subgroup event");

      // Deleting a class event removes the per-user overlay rows.
      assert.equal(
        (
          await apiRequest(
            srv.baseUrl,
            "DELETE",
            `/api/classrooms/${calClassroomId}/events/${classEventId}`,
            { jar: aliceJar }
          )
        ).status,
        200
      );
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM calendar_item_state WHERE item_type = 'class' AND item_id = ?"
            )
            .get(classEventId) as { count: number }
        ).count,
        0
      );

      // Personal event update/delete round-trip.
      const updated = await apiRequest(srv.baseUrl, "PATCH", `/api/my/events/${personalId}`, {
        jar: aliceJar,
        body: { title: "Тренировка перенесена", location: "Стадион" },
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.data.title, "Тренировка перенесена");
      assert.equal(updated.data.location, "Стадион");
      assert.equal(
        (await apiRequest(srv.baseUrl, "DELETE", `/api/my/events/${personalId}`, { jar: aliceJar }))
          .status,
        200
      );
      assert.equal(
        (
          srv.db.prepare("SELECT COUNT(*) AS count FROM personal_events WHERE id = ?").get(personalId) as {
            count: number;
          }
        ).count,
        0
      );

      // Reminder fan-out must respect the personal overlay.
      const reminderStart = new Date(Date.now() + 10 * 60_000);
      const reminder = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/classrooms/${calClassroomId}/events`,
        {
          jar: aliceJar,
          body: {
            title: "Напоминание с накладкой",
            starts_at: reminderStart.toISOString(),
            ends_at: new Date(reminderStart.getTime() + 30 * 60_000).toISOString(),
            reminder_minutes: 30,
          },
        }
      );
      assert.equal(reminder.status, 201);
      const reminderId = reminder.data.id as string;
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/my/state/class/${reminderId}`, {
            jar: bobJar,
            body: { hidden: true },
          })
        ).status,
        200
      );
      await runDueReminders(srv.db);
      const deliveries = srv.db
        .prepare(
          "SELECT user_id FROM event_reminder_deliveries WHERE event_id = ? AND channel = 'push'"
        )
        .all(reminderId) as Array<{ user_id: string }>;
      assert.equal(deliveries.length >= 1, true, "the author still gets the reminder");
      assert.equal(
        deliveries.some((row) => row.user_id === bobId),
        false,
        "a hidden event never produces a reminder for that person"
      );

      // Cleanup: deleting the classroom removes the events.
      assert.equal(
        (await apiRequest(srv.baseUrl, "DELETE", `/api/classrooms/${calClassroomId}`, { jar: aliceJar }))
          .status,
        200
      );
    });

    await runStep("ICS subscriptions sync read-only occurrences and never leak the URL", async () => {
      const stamp = Date.now().toString(36);
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: `cal_src_${stamp}`, password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);
      const userId = registered.data.id as string;

      const makeStamps = (offsetDays: number) => {
        const start = new Date(Date.now() + offsetDays * 86_400_000);
        start.setUTCHours(9, 0, 0, 0);
        const end = new Date(start.getTime() + 3_600_000);
        const fmt = (date: Date) =>
          `${date.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
        return { start: fmt(start), end: fmt(end) };
      };
      const first = makeStamps(2);
      const second = makeStamps(3);
      const feedBody = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Test//RU",
        "X-WR-CALNAME:Импорт",
        "BEGIN:VEVENT",
        `UID:import-1`,
        `DTSTART:${first.start}`,
        `DTEND:${first.end}`,
        "SUMMARY:Импортированное событие",
        "RRULE:FREQ=DAILY;COUNT=2",
        "END:VEVENT",
        "BEGIN:VEVENT",
        `UID:import-2`,
        `DTSTART:${second.start}`,
        `DTEND:${second.end}`,
        "SUMMARY:Второе событие",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\r\n");

      // URL validation happens before any network call.
      const insecure = await apiRequest(srv.baseUrl, "POST", "/api/my/sources", {
        jar,
        body: { url: "http://calendar.google.com/x.ics" },
      });
      assert.equal(insecure.status, 400);
      assert.equal(insecure.data.code, "INSECURE_URL");
      const local = await apiRequest(srv.baseUrl, "POST", "/api/my/sources", {
        jar,
        body: { url: "https://127.0.0.1/x.ics" },
      });
      assert.equal(local.status, 400);
      assert.equal(local.data.code, "BLOCKED_HOST");
      const unknownField = await apiRequest(srv.baseUrl, "POST", "/api/my/sources", {
        jar,
        body: { url: "https://example.com/x.ics", color: "zinc", extra: 1 },
      });
      assert.equal(unknownField.status, 400);

      const outsiderJar = new CookieJar();
      const outsider = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar: outsiderJar,
        body: { username: `cal_out_${stamp}`, password: "CorrectHorseBattery42!" },
      });
      assert.equal(outsider.status, 201);

      const sourceId = `src_test_${stamp}`;
      const nowIso = new Date().toISOString();
      srv.db
        .prepare(
          `INSERT INTO calendar_sources (id, user_id, name, url, color, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'violet', 1, ?, ?)`
        )
        .run(sourceId, userId, "Импорт", "https://calendar.example.com/secret.ics", nowIso, nowIso);

      const sync = await syncCalendarSource(srv.db, userId, sourceId, async () => ({
        body: feedBody,
        finalUrl: "https://calendar.example.com/secret.ics",
      }));
      assert.equal(sync.ok, true);
      assert.equal(sync.calendarName, "Импорт");
      assert.equal(sync.events, 3, "daily recurrence expands into two occurrences");

      const from = new Date(Date.now() - 86_400_000).toISOString();
      const to = new Date(Date.now() + 10 * 86_400_000).toISOString();
      const list = await apiRequest(
        srv.baseUrl,
        "GET",
        `/api/my/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        { jar }
      );
      assert.equal(list.status, 200);
      const imported = (list.data.items as CalendarItem[]).filter((item) => item.kind === "external");
      assert.equal(imported.length, 3);
      assert.equal(imported[0].source_name, "Импорт");
      assert.equal(imported[0].editable, false);
      assert.equal(imported[0].can_rsvp, false);

      // The secret address is returned only to its owner, never in item rows.
      assert.equal(
        (list.data.items as Array<Record<string, unknown>>).some((item) => "url" in item),
        false
      );
      const sources = await apiRequest(srv.baseUrl, "GET", "/api/my/sources", { jar });
      assert.equal(sources.status, 200);
      assert.equal(sources.data.sources[0].event_count, 3);

      // IDOR guard: a subscription id is not a capability. Another signed-in
      // account cannot read, rename, sync or delete it, and gets the same 404
      // as for a nonexistent id.
      const foreignSources = await apiRequest(srv.baseUrl, "GET", "/api/my/sources", {
        jar: outsiderJar,
      });
      assert.equal(foreignSources.status, 200);
      assert.equal(foreignSources.data.sources.length, 0);
      const foreignPatch = await apiRequest(srv.baseUrl, "PATCH", `/api/my/sources/${sourceId}`, {
        jar: outsiderJar,
        body: { name: "Угнанная подписка" },
      });
      assert.equal(foreignPatch.status, 404);
      assert.equal(foreignPatch.data.code, "SOURCE_NOT_FOUND");
      const foreignSync = await apiRequest(
        srv.baseUrl,
        "POST",
        `/api/my/sources/${sourceId}/sync`,
        { jar: outsiderJar }
      );
      assert.equal(foreignSync.status, 404);
      assert.equal(foreignSync.data.code, "SOURCE_NOT_FOUND");
      const foreignDelete = await apiRequest(
        srv.baseUrl,
        "DELETE",
        `/api/my/sources/${sourceId}`,
        { jar: outsiderJar }
      );
      assert.equal(foreignDelete.status, 404);
      assert.equal(foreignDelete.data.code, "SOURCE_NOT_FOUND");
      assert.equal(sources.data.sources[0].last_sync_status, "ok");
      assert.equal(
        (sources.data.sources as Array<Record<string, unknown>>).some((row) => "url" in row),
        false,
        "the secret subscription URL is never echoed back, not even to its owner"
      );

      // External items accept the same personal overlay.
      const externalId = imported[0].id;
      const foreignState = await apiRequest(
        srv.baseUrl,
        "PATCH",
        `/api/my/state/external/${externalId}`,
        { jar: outsiderJar, body: { pinned: true } }
      );
      assert.equal(foreignState.status, 404);
      assert.equal(foreignState.data.code, "ITEM_NOT_FOUND");
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/my/state/external/${externalId}`, {
            jar,
            body: { pinned: true },
          })
        ).status,
        200
      );

      // Re-sync replaces occurrences instead of duplicating them.
      const secondBody = feedBody.replace("RRULE:FREQ=DAILY;COUNT=2", "");
      const resync = await syncCalendarSource(srv.db, userId, sourceId, async () => ({
        body: secondBody,
        finalUrl: "https://calendar.example.com/secret.ics",
      }));
      assert.equal(resync.ok, true);
      assert.equal(resync.events, 2);
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS count FROM external_events WHERE source_id = ?")
            .get(sourceId) as { count: number }
        ).count,
        2
      );

      // A failing refresh records a bounded error code and keeps the old rows.
      const failing = await syncCalendarSource(srv.db, userId, sourceId, async () => {
        throw new Error("ICS_TIMEOUT");
      });
      assert.equal(failing.ok, false);
      assert.equal(failing.error, "ICS_TIMEOUT");
      const afterFailure = await apiRequest(srv.baseUrl, "GET", `/api/my/sources`, { jar });
      assert.equal(afterFailure.data.sources[0].last_sync_status, "error");
      assert.equal(afterFailure.data.sources[0].last_error, "ICS_TIMEOUT");

      // Deleting the subscription removes its events and the overlay rows.
      assert.equal(
        (await apiRequest(srv.baseUrl, "DELETE", `/api/my/sources/${sourceId}`, { jar })).status,
        200
      );
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS count FROM external_events WHERE source_id = ?")
            .get(sourceId) as { count: number }
        ).count,
        0
      );
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM calendar_item_state WHERE item_type = 'external' AND item_id = ?"
            )
            .get(externalId) as { count: number }
        ).count,
        0
      );
    });

    await runStep("Personal reminders fire once, only for their owner, and obey hide", async () => {
      const stamp = Date.now().toString(36);
      const jar = new CookieJar();
      const registered = await apiRequest(srv.baseUrl, "POST", "/api/auth/register", {
        jar,
        body: { username: `cal_rem_${stamp}`, password: "CorrectHorseBattery42!" },
      });
      assert.equal(registered.status, 201);

      const startsAt = new Date(Date.now() + 20 * 60_000);
      const created = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Позвонить в поликлинику",
          starts_at: startsAt.toISOString(),
          ends_at: new Date(startsAt.getTime() + 30 * 60_000).toISOString(),
          reminder_minutes: 30,
        },
      });
      assert.equal(created.status, 201);
      assert.equal(created.data.reminder_minutes, 30, "the reminder offset survives the round-trip");

      const firstPass = await runDueReminders(srv.db);
      assert.ok(firstPass.push >= 1, "a personal reminder is pushed");
      const secondPass = await runDueReminders(srv.db);
      assert.equal(secondPass.push, 0, "the personal reminder ledger prevents duplicates");

      // Hiding a personal event silences its reminder without deleting it.
      const hiddenStart = new Date(Date.now() + 25 * 60_000);
      const hidden = await apiRequest(srv.baseUrl, "POST", "/api/my/events", {
        jar,
        body: {
          title: "Спрятанное дело",
          starts_at: hiddenStart.toISOString(),
          ends_at: new Date(hiddenStart.getTime() + 30 * 60_000).toISOString(),
          reminder_minutes: 60,
        },
      });
      assert.equal(hidden.status, 201);
      assert.equal(
        (
          await apiRequest(srv.baseUrl, "PATCH", `/api/my/state/personal/${hidden.data.id}`, {
            jar,
            body: { hidden: true },
          })
        ).status,
        200
      );
      const afterHide = await runDueReminders(srv.db);
      assert.equal(afterHide.push, 0, "a hidden personal event does not remind");
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM personal_reminder_deliveries WHERE event_id = ?"
            )
            .get(hidden.data.id) as { count: number }
        ).count,
        0
      );

      // The owner's ledger is private to that account.
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS count FROM personal_reminder_deliveries WHERE event_id = ?")
            .get(created.data.id) as { count: number }
        ).count,
        1
      );

      // Editing and deleting keep the overlay graph consistent: a deleted
      // private event takes its hidden/note row with it.
      const patched = await apiRequest(srv.baseUrl, "PATCH", `/api/my/events/${hidden.data.id}`, {
        jar,
        body: { title: "Спрятанное дело (изменено)" },
      });
      assert.equal(patched.status, 200);
      assert.equal(patched.data.title, "Спрятанное дело (изменено)");
      assert.equal(
        (await apiRequest(srv.baseUrl, "DELETE", `/api/my/events/${hidden.data.id}`, { jar })).status,
        200
      );
      assert.equal(
        (
          srv.db
            .prepare("SELECT COUNT(*) AS count FROM personal_events WHERE id = ?")
            .get(hidden.data.id) as { count: number }
        ).count,
        0
      );
      assert.equal(
        (
          srv.db
            .prepare(
              "SELECT COUNT(*) AS count FROM calendar_item_state WHERE item_type = 'personal' AND item_id = ?"
            )
            .get(hidden.data.id) as { count: number }
        ).count,
        0,
        "deleting a private event removes its overlay row"
      );
    });

    await runStep("Personal calendar UI helpers detect overlaps, hidden items and day windows", () => {
      const makeItem = (overrides: Partial<CalendarItem>): CalendarItem => ({
        kind: "class",
        id: "item",
        title: "Событие",
        starts_at: new Date(2026, 4, 12, 9, 0, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 10, 0, 0).toISOString(),
        all_day: false,
        color: "blue",
        source_name: "Группа",
        hidden: false,
        pinned: false,
        editable: false,
        can_rsvp: true,
        ...overrides,
      });

      const morning = makeItem({ id: "morning" });
      const overlap = makeItem({
        id: "overlap",
        kind: "personal",
        starts_at: new Date(2026, 4, 12, 9, 30, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 10, 30, 0).toISOString(),
      });
      const hidden = makeItem({
        id: "hidden",
        starts_at: new Date(2026, 4, 12, 9, 15, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 9, 45, 0).toISOString(),
        hidden: true,
      });
      const allDay = makeItem({
        id: "allday",
        all_day: true,
        starts_at: "2026-05-12T00:00:00.000Z",
        ends_at: "2026-05-13T00:00:00.000Z",
      });
      const early = makeItem({
        id: "early",
        starts_at: new Date(2026, 4, 12, 6, 30, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 7, 15, 0).toISOString(),
      });
      const late = makeItem({
        id: "late",
        starts_at: new Date(2026, 4, 12, 23, 0, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 23, 30, 0).toISOString(),
      });

      const conflicts = findConflicts([morning, overlap, hidden, allDay]);
      assert.equal(conflicts.length, 1, "hidden and all-day items do not raise overlap warnings");
      assert.equal(conflicts[0].minutes, 30);
      assert.deepEqual(
        [conflicts[0].first.id, conflicts[0].second.id].sort(),
        ["morning", "overlap"]
      );

      const window = hourRangeForDay([morning, early, late], new Date(2026, 4, 12));
      assert.equal(window.minHour, 6);
      assert.equal(window.maxHour, 23);

      assert.equal(itemOverlapsDay(morning, new Date(2026, 4, 12)), true);
      assert.equal(itemOverlapsDay(allDay, new Date(2026, 4, 12)), true);
      assert.equal(itemOverlapsDay(allDay, new Date(2026, 4, 13)), false);

      const filter = {
        showHidden: false,
        kinds: new Set<CalendarItemKind>(),
        sourceIds: new Set<string>(),
      };
      assert.deepEqual(
        filterCalendarItems([morning, hidden, allDay], filter).map((item) => item.id),
        ["morning", "allday"]
      );
      assert.equal(countHidden([morning, hidden]), 1);
      assert.equal(
        filterCalendarItems([morning, overlap], {
          showHidden: false,
          kinds: new Set<CalendarItemKind>(),
          sourceIds: new Set([sourceKeyOf(overlap)]),
        }).map((item) => item.id).join(","),
        "overlap"
      );

      const upcoming = nextItem(
        [late, morning],
        new Date(2026, 4, 12, 8, 0, 0)
      );
      assert.equal(upcoming?.id, "morning");
    });

    await runStep("Telegram date parser accepts real dates and rejects impossible ones", () => {
      const now = new Date("2026-05-12T10:00:00.000Z");
      assert.deepEqual(parseTelegramDate("2026-02-03", "UTC", now), {
        year: 2026,
        month: 2,
        day: 3,
      });
      assert.deepEqual(parseTelegramDate("03.02.2026", "UTC", now), {
        year: 2026,
        month: 2,
        day: 3,
      });
      assert.deepEqual(parseTelegramDate("03.02", "UTC", now), {
        year: 2026,
        month: 2,
        day: 3,
      });
      assert.deepEqual(parseTelegramDate("03.02.26", "UTC", now), {
        year: 2026,
        month: 2,
        day: 3,
      });
      assert.equal(parseTelegramDate("31.02.2026", "UTC", now), null);
      assert.equal(parseTelegramDate("2026-13-01", "UTC", now), null);
      assert.equal(parseTelegramDate("not a date", "UTC", now), null);
      assert.equal(parseTelegramDate("", "UTC", now), null);
    });

    await runStep("Telegram links one chat and sends tomorrow's schedule once", async () => {
      const saved = {
        token: process.env.TELEGRAM_BOT_TOKEN,
        username: process.env.TELEGRAM_BOT_USERNAME,
        secret: process.env.TELEGRAM_WEBHOOK_SECRET,
      };
      process.env.TELEGRAM_BOT_TOKEN = "123:test";
      process.env.TELEGRAM_BOT_USERNAME = "school_test_bot";
      process.env.TELEGRAM_WEBHOOK_SECRET = "test-webhook-secret";
      const calls: Array<{ url: string; body: { chat_id: string; text: string } }> = [];
      const telegramFetcher = (async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(input),
          body: JSON.parse(String(init?.body || "{}")),
        });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const tgPath = path.join(tmpDir, `telegram-${Date.now()}.sqlite`);
      const tgSrv = await startTestServer(tgPath, { telegramFetcher });
      try {
        const jar = new CookieJar();
        const registration = await apiRequest(tgSrv.baseUrl, "POST", "/api/auth/register", {
          jar,
          body: { username: "tg_owner", password: "CorrectHorseBattery42!" },
        });
        assert.equal(registration.status, 201);

        const link = await apiRequest(tgSrv.baseUrl, "POST", "/api/telegram/link-code", { jar });
        assert.equal(link.status, 201);
        assert.match(link.data.deep_link, /^https:\/\/t\.me\/school_test_bot\?start=/);
        const code = link.data.code as string;

        const denied = await apiRequest(tgSrv.baseUrl, "POST", "/api/telegram/webhook", {
          body: { message: { chat: { id: 777 }, text: `/start ${code}` } },
        });
        assert.equal(denied.status, 403, "the webhook is closed without the secret header");

        const linked = await apiRequest(tgSrv.baseUrl, "POST", "/api/telegram/webhook", {
          headers: { "x-telegram-bot-api-secret-token": "test-webhook-secret" },
          body: {
            message: {
              chat: { id: 777, username: "tg_user" },
              from: { username: "tg_user" },
              text: `/start ${code}`,
            },
          },
        });
        assert.equal(linked.status, 200);
        for (let attempt = 0; attempt < 20 && calls.length === 0; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.equal(calls.length, 1, "the bot confirms the link in the chat");
        assert.match(calls[0].body.text, /Готово/);

        const status = await apiRequest(tgSrv.baseUrl, "GET", "/api/telegram/link", { jar });
        assert.equal(status.data.linked, true);
        assert.equal(status.data.chat_username, "tg_user");
        assert.equal(status.data.digest_mode, "off");

        const now = new Date();
        const y = now.getUTCFullYear();
        const m = now.getUTCMonth();
        const d = now.getUTCDate();
        const tomorrowKey = new Date(Date.UTC(y, m, d + 1)).toISOString().slice(0, 10);

        const makeEvent = (title: string, dayOffset: number, hour: number, minute = 0) => {
          const start = new Date(Date.UTC(y, m, d + dayOffset, hour, minute, 0));
          return { title, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 45 * 60_000).toISOString() };
        };

        const todayEvent = makeEvent("Сегодняшняя контрольная", 0, 9);
        const todayOverlap = makeEvent("Сегодняшний кружок", 0, 9, 30);
        const tomorrowEvent = makeEvent("Завтрашняя контрольная", 1, 9);
        for (const body of [todayEvent, todayOverlap, tomorrowEvent]) {
          const created = await apiRequest(tgSrv.baseUrl, "POST", "/api/my/events", { jar, body });
          assert.equal(created.status, 201);
        }

        const classroom = await apiRequest(tgSrv.baseUrl, "POST", "/api/classrooms", {
          jar,
          body: { name: "7А Тест" },
        });
        assert.equal(classroom.status, 201);
        const classEvent = makeEvent("Классный час", 0, 11);
        const classEventRes = await apiRequest(
          tgSrv.baseUrl,
          "POST",
          `/api/classrooms/${classroom.data.id}/events`,
          { jar, body: classEvent }
        );
        assert.equal(classEventRes.status, 201);

        const prefs = await apiRequest(tgSrv.baseUrl, "PATCH", "/api/telegram/link", {
          jar,
          body: { digest_mode: "personal", digest_time: "00:00", timezone: "UTC" },
        });
        assert.equal(prefs.status, 200);
        assert.equal(prefs.data.digest_mode, "personal");

        const sendCommand = async (text: string): Promise<string> => {
          const before = calls.length;
          await apiRequest(tgSrv.baseUrl, "POST", "/api/telegram/webhook", {
            headers: { "x-telegram-bot-api-secret-token": "test-webhook-secret" },
            body: { message: { chat: { id: 777 }, text } },
          });
          for (let attempt = 0; attempt < 40 && calls.length === before; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          assert.ok(calls.length > before, `the bot replies to ${text}`);
          return calls[calls.length - 1].body.text;
        };

        const todaySummary = await sendCommand("/today@school_test_bot");
        assert.match(todaySummary, /Сегодняшняя контрольная/);
        assert.match(todaySummary, /Сегодняшний кружок/);
        assert.doesNotMatch(todaySummary, /Завтрашняя контрольная/);
        assert.doesNotMatch(todaySummary, /CorrectHorseBattery42!/, "the digest carries no credentials");

        const tomorrowSummary = await sendCommand("/tomorrow");
        assert.match(tomorrowSummary, /Завтрашняя контрольная/);
        assert.doesNotMatch(tomorrowSummary, /Сегодняшняя контрольная/);

        const daySummary = await sendCommand(`/day ${tomorrowKey}`);
        assert.match(daySummary, /Завтрашняя контрольная/);

        const dottedDay = await sendCommand(`/day ${tomorrowKey.slice(8, 10)}.${tomorrowKey.slice(5, 7)}.${tomorrowKey.slice(0, 4)}`);
        assert.match(dottedDay, /Завтрашняя контрольная/);

        const weekSummary = await sendCommand("/week");
        assert.match(weekSummary, /Сегодняшняя контрольная/);
        assert.match(weekSummary, /Завтрашняя контрольная/);

        const classesSummary = await sendCommand("/classes");
        assert.match(classesSummary, /7А Тест/);
        assert.match(classesSummary, /владелец/);

        const classSummary = await sendCommand("/class 7А Тест");
        assert.match(classSummary, /7А Тест/);
        assert.match(classSummary, /Классный час/);
        assert.doesNotMatch(classSummary, /invite|код приглашения/i);

        const unknownClass = await sendCommand("/class Нет такого класса");
        assert.match(unknownClass, /не найден/);

        const conflicts = await sendCommand("/conflicts");
        assert.match(conflicts, /Накладки/);
        assert.match(conflicts, /Сегодняшняя контрольная/);
        assert.match(conflicts, /Сегодняшний кружок/);
        assert.match(conflicts, /15 мин/);
        assert.doesNotMatch(conflicts, /Завтрашняя контрольная/);

        const invalidDay = await sendCommand("/day 31.02.2026");
        assert.match(invalidDay, /Не понял дату/);

        // "Groups" mode hides private items from the day/week summary, but the
        // overlap search must still see a private appointment that collides
        // with a lesson.
        const groupPrefs = await apiRequest(tgSrv.baseUrl, "PATCH", "/api/telegram/link", {
          jar,
          body: { digest_mode: "groups" },
        });
        assert.equal(groupPrefs.status, 200);
        const groupToday = await sendCommand("/today");
        assert.match(groupToday, /Классный час/);
        assert.doesNotMatch(groupToday, /Сегодняшняя контрольная/);
        const groupWeek = await sendCommand("/week");
        assert.match(groupWeek, /7А Тест/);
        assert.doesNotMatch(groupWeek, /Сегодняшняя контрольная/);
        const groupConflicts = await sendCommand("/conflicts");
        assert.match(groupConflicts, /Сегодняшняя контрольная/);
        assert.match(groupConflicts, /Сегодняшний кружок/);
        assert.equal(
          (
            await apiRequest(tgSrv.baseUrl, "PATCH", "/api/telegram/link", {
              jar,
              body: { digest_mode: "personal" },
            })
          ).status,
          200
        );

        const firstPass = await runDueTelegramDigests(tgSrv.db, {
          token: "123:test",
          fetcher: telegramFetcher,
          now: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 20, 0, 0)),
        });
        assert.equal(firstPass, 1, "the evening scheduler sends once");
        const secondPass = await runDueTelegramDigests(tgSrv.db, {
          token: "123:test",
          fetcher: telegramFetcher,
          now: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 21, 0, 0)),
        });
        assert.equal(secondPass, 0, "a second pass on the same local day is idempotent");

        const unlinked = await apiRequest(tgSrv.baseUrl, "DELETE", "/api/telegram/link", { jar });
        assert.equal(unlinked.status, 200);
        assert.equal(
          (await apiRequest(tgSrv.baseUrl, "GET", "/api/telegram/link", { jar })).data.linked,
          false
        );
      } finally {
        await tgSrv.close();
        if (saved.token === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
        else process.env.TELEGRAM_BOT_TOKEN = saved.token;
        if (saved.username === undefined) delete process.env.TELEGRAM_BOT_USERNAME;
        else process.env.TELEGRAM_BOT_USERNAME = saved.username;
        if (saved.secret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
        else process.env.TELEGRAM_WEBHOOK_SECRET = saved.secret;
      }
    });

    console.log(`\nALL ${passedTests} VERIFICATION CHECKS PASSED SUCCESSFULLY!`);
  } finally {
    await srv.close().catch(() => {});
    if (savedEnv.NODE_ENV !== undefined) process.env.NODE_ENV = savedEnv.NODE_ENV;
    else delete process.env.NODE_ENV;
    if (savedEnv.TRUST_PROXY !== undefined) process.env.TRUST_PROXY = savedEnv.TRUST_PROXY;
    else delete process.env.TRUST_PROXY;
    if (savedEnv.SMTP_HOST !== undefined) process.env.SMTP_HOST = savedEnv.SMTP_HOST;
    if (savedEnv.SMTP_USER !== undefined) process.env.SMTP_USER = savedEnv.SMTP_USER;
    if (savedEnv.SMTP_PASS !== undefined) process.env.SMTP_PASS = savedEnv.SMTP_PASS;
    if (savedEnv.ALLOWED_ORIGINS !== undefined) process.env.ALLOWED_ORIGINS = savedEnv.ALLOWED_ORIGINS;
    else delete process.env.ALLOWED_ORIGINS;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runAllTests()
  .then(() => {
    // The schedulers and HTTP keep-alive agents can leave handles open even
    // after every server has been closed. Exit explicitly so CI reports the
    // result instead of waiting for the test runner's idle timeout.
    process.exit(0);
  })
  .catch((err) => {
    console.error("\nVERIFICATION SUITE FAILED:", err);
    process.exit(1);
  });
