import type { BoardItem, BoardItemKind, EventColor } from "../types.ts";
import type { Translations } from "../store/ThemeLanguageContext.tsx";
import { localeFor, type Language } from "../i18n/languages.ts";

export const BOARD_KIND_OPTIONS: Array<{
  value: BoardItemKind;
  labelKey: keyof Translations;
}> = [
  { value: "note", labelKey: "board_kind_note" },
  { value: "date", labelKey: "board_kind_date" },
  { value: "event", labelKey: "board_kind_event" },
];

export type BoardFilter = "all" | BoardItemKind | "pinned";

export const BOARD_FILTERS: Array<{ value: BoardFilter; labelKey: keyof Translations }> = [
  { value: "all", labelKey: "board_filter_all" },
  { value: "pinned", labelKey: "board_filter_pinned" },
  { value: "date", labelKey: "board_kind_date" },
  { value: "event", labelKey: "board_kind_event" },
  { value: "note", labelKey: "board_kind_note" },
];

export const BOARD_DEFAULT_COLORS: Record<BoardItemKind, EventColor> = {
  note: "zinc",
  date: "amber",
  event: "blue",
};

export function sortBoardItems(items: BoardItem[]): BoardItem[] {
  return [...items].sort(compareBoardItems);
}

export function compareBoardItems(a: BoardItem, b: BoardItem): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.date_at && b.date_at) {
    const dateDelta = a.date_at.localeCompare(b.date_at);
    if (dateDelta !== 0) return dateDelta;
  } else if (a.date_at) {
    return -1;
  } else if (b.date_at) {
    return 1;
  }
  return b.updated_at.localeCompare(a.updated_at);
}

export function filterBoardItems(items: BoardItem[], filter: BoardFilter): BoardItem[] {
  if (filter === "all") return items;
  if (filter === "pinned") return items.filter((item) => item.pinned);
  return items.filter((item) => item.kind === filter);
}

export const BOARD_CARD_WIDTH = 232;
export const BOARD_CARD_HEIGHT = 230;

/** Keep a dragged card inside the dotted canvas, including on narrow screens. */
export function clampBoardPosition(
  x: number,
  y: number,
  canvasWidth: number,
  canvasHeight: number
): { x: number; y: number } {
  const maxX = Math.max(0, Math.round(canvasWidth) - BOARD_CARD_WIDTH - 4);
  const maxY = Math.max(0, Math.round(canvasHeight) - BOARD_CARD_HEIGHT - 4);
  return {
    x: Math.min(maxX, Math.max(0, Math.round(x))),
    y: Math.min(maxY, Math.max(0, Math.round(y))),
  };
}

export function formatBoardDate(dateAt: string | null | undefined, language: Language): string {
  if (!dateAt) return "";
  const date = new Date(`${dateAt.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(localeFor(language), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function formatBoardShortDate(dateAt: string | null | undefined, language: Language): string {
  if (!dateAt) return "";
  const date = new Date(`${dateAt.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(localeFor(language), {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
}

export function boardDateTone(dateAt: string | null | undefined): "past" | "today" | "future" | "none" {
  if (!dateAt) return "none";
  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
    today.getDate()
  ).padStart(2, "0")}`;
  const key = dateAt.slice(0, 10);
  if (key === todayKey) return "today";
  return key < todayKey ? "past" : "future";
}
