import type { CalendarConflict, CalendarItem, CalendarItemKind } from "../types.ts";
import { localeFor, type Language } from "../i18n/languages.ts";

/**
 * Helpers for the personal calendar ("Мой календарь").
 *
 * The screen is deliberately built on plain local-time Date math: the server
 * stores ISO instants, and every grouping/label below happens in the viewer's
 * own time zone. That matters for a school: a lesson at 08:30 must read 08:30
 * on the phone of the pupil and of the teacher, not 05:30 UTC.
 */

export type CalendarView = "day" | "week";

export function localDayKey(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function startOfWeek(date: Date): Date {
  const weekday = date.getDay();
  const offset = weekday === 0 ? 6 : weekday - 1;
  return addDays(startOfDay(date), -offset);
}

export function weekDaysOf(date: Date): Date[] {
  const start = startOfWeek(date);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Moves the visible period. Week view keeps the weekday, day view stays exact. */
export function shiftAnchor(date: Date, view: CalendarView, direction: -1 | 1): Date {
  if (view === "day") return addDays(date, direction);
  return addDays(date, direction * 7);
}

/** UTC date part of an all-day item; stored at midnight UTC by the API. */
function allDayKey(item: CalendarItem): string {
  return item.starts_at.slice(0, 10);
}

export function itemOverlapsDay(item: CalendarItem, day: Date): boolean {
  if (item.all_day) {
    const start = allDayKey(item);
    const end = item.ends_at.slice(0, 10);
    const key = localDayKey(day);
    return key >= start && key < end;
  }
  const start = new Date(item.starts_at);
  const end = new Date(item.ends_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  const dayStart = startOfDay(day);
  const nextDay = addDays(dayStart, 1);
  return start < nextDay && end > dayStart;
}

export function allDayItemsForDay(items: CalendarItem[], day: Date): CalendarItem[] {
  return items.filter((item) => item.all_day && itemOverlapsDay(item, day));
}

export function timedItemsForDay(items: CalendarItem[], day: Date): CalendarItem[] {
  return items
    .filter((item) => !item.all_day && itemOverlapsDay(item, day))
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
}

/**
 * Visible hour window of a day: 07:00–22:00 by default, expanded only when a
 * real event starts earlier or ends later. A school day rarely needs 24 rows,
 * and every extra row on a phone costs a scroll.
 */
export function hourRangeForDay(items: CalendarItem[], day: Date): { minHour: number; maxHour: number } {
  let minHour = 7;
  let maxHour = 22;
  for (const item of timedItemsForDay(items, day)) {
    const start = new Date(item.starts_at);
    const end = new Date(item.ends_at);
    if (localDayKey(start) === localDayKey(day)) {
      minHour = Math.min(minHour, start.getHours());
    }
    const endHour = end.getHours() + (end.getMinutes() > 0 ? 1 : 0);
    const lastTouched =
      localDayKey(end) === localDayKey(day) ? Math.max(0, endHour - 1) : 23;
    maxHour = Math.max(maxHour, Math.min(23, lastTouched));
  }
  return { minHour, maxHour: Math.max(minHour + 1, maxHour) };
}

export interface CalendarFilter {
  showHidden: boolean;
  /** Item kinds to keep. Empty set means "all". */
  kinds: Set<CalendarItemKind>;
  /** Source ids (classrooms and subscriptions) to keep. Empty means "all". */
  sourceIds: Set<string>;
}

export function filterCalendarItems(
  items: CalendarItem[],
  filter: CalendarFilter
): CalendarItem[] {
  return items.filter((item) => {
    if (item.hidden && !filter.showHidden) return false;
    if (filter.kinds.size > 0 && !filter.kinds.has(item.kind)) return false;
    if (filter.sourceIds.size > 0) {
      const sourceKey =
        item.kind === "class"
          ? `class:${item.classroom_id}`
          : item.kind === "external"
            ? `external:${item.source_id}`
            : "personal";
      if (!filter.sourceIds.has(sourceKey)) return false;
    }
    return true;
  });
}

export function sourceKeyOf(item: CalendarItem): string {
  if (item.kind === "class") return `class:${item.classroom_id}`;
  if (item.kind === "external") return `external:${item.source_id}`;
  return "personal";
}

/** Pinned ("важное") items float to the top of the day, then chronological order. */
export function sortForDay(items: CalendarItem[]): CalendarItem[] {
  return [...items].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime();
  });
}

export function minutesOfOverlap(a: CalendarItem, b: CalendarItem): number {
  const start = Math.max(new Date(a.starts_at).getTime(), new Date(b.starts_at).getTime());
  const end = Math.min(new Date(a.ends_at).getTime(), new Date(b.ends_at).getTime());
  return end > start ? Math.round((end - start) / 60_000) : 0;
}

/**
 * Finds real time overlaps between timed items, including the ones the person
 * created privately. This powers the "накладки" warning block: the calendar
 * itself must never forbid a collision (a school day is full of parallel
 * things), it should explain it and let the person decide.
 */
export function findConflicts(items: CalendarItem[], limit = 100): CalendarConflict[] {
  const timed = items
    .filter((item) => !item.all_day && !item.hidden)
    .map((item) => ({
      item,
      start: new Date(item.starts_at).getTime(),
      end: new Date(item.ends_at).getTime(),
    }))
    .filter((entry) => Number.isFinite(entry.start) && Number.isFinite(entry.end) && entry.end > entry.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const conflicts: CalendarConflict[] = [];
  for (let i = 0; i < timed.length && conflicts.length < limit; i += 1) {
    const first = timed[i];
    for (let j = i + 1; j < timed.length && conflicts.length < limit; j += 1) {
      const second = timed[j];
      if (second.start >= first.end) break;
      const overlapStart = Math.max(first.start, second.start);
      const overlapEnd = Math.min(first.end, second.end);
      if (overlapEnd <= overlapStart) continue;
      conflicts.push({
        first: first.item,
        second: second.item,
        starts_at: new Date(overlapStart).toISOString(),
        ends_at: new Date(overlapEnd).toISOString(),
        minutes: Math.round((overlapEnd - overlapStart) / 60_000),
      });
    }
  }
  return conflicts;
}

export function formatTimeRange(item: CalendarItem, locale: string): string {
  if (item.all_day) return "";
  const start = new Date(item.starts_at);
  const end = new Date(item.ends_at);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return "";
  const format = (date: Date) =>
    date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${format(start)}–${format(end)}`;
}

export function formatDayTitle(date: Date, lang: Language): string {
  return date.toLocaleDateString(localeFor(lang), {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
}

export function formatWeekTitle(days: Date[], lang: Language): string {
  const first = days[0];
  const last = days[days.length - 1];
  const locale = localeFor(lang);
  const month = (date: Date) => date.toLocaleDateString(locale, { month: "short" });
  if (first.getMonth() === last.getMonth()) {
    return `${first.getDate()}–${last.getDate()} ${month(last)} ${last.getFullYear()}`;
  }
  return `${first.getDate()} ${month(first)} – ${last.getDate()} ${month(last)} ${last.getFullYear()}`;
}

export function kindLabelKey(item: CalendarItem): "personal" | "imported" | "source_class" {
  if (item.kind === "personal") return "personal";
  if (item.kind === "external") return "imported";
  return "source_class";
}

/** Counts hidden items so the filter chip can show "Скрытые (2)". */
export function countHidden(items: CalendarItem[]): number {
  return items.reduce((total, item) => (item.hidden ? total + 1 : total), 0);
}

/** The next upcoming item today, used by the "дальше" hint above the grid. */
export function nextItem(items: CalendarItem[], now: Date = new Date()): CalendarItem | null {
  return (
    items
      .filter((item) => !item.hidden && new Date(item.ends_at).getTime() > now.getTime())
      .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())[0] ?? null
  );
}
