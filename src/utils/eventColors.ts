import type { EventColor } from "../types.ts";
import type { Translations } from "../store/ThemeLanguageContext.tsx";

export const EVENT_COLOR_OPTIONS: Array<{
  value: EventColor;
  labelKey: keyof Translations;
  swatch: string;
  dot: string;
  /** Soft badge/pill tint; use `block` for clickable event surfaces. */
  tint: string;
  /** Event surface: stronger fill and inset ring in dark mode. */
  block: string;
  hex: string;
}> = [
  {
    value: "zinc",
    labelKey: "color_zinc",
    swatch: "bg-zinc-500",
    dot: "bg-zinc-500",
    hex: "#71717a",
    tint: "bg-zinc-100 dark:bg-zinc-800",
    block: "bg-zinc-100 dark:bg-zinc-700/60 dark:ring-1 dark:ring-inset dark:ring-zinc-400/40",
  },
  {
    value: "blue",
    labelKey: "color_blue",
    swatch: "bg-blue-500",
    dot: "bg-blue-500",
    hex: "#3b82f6",
    tint: "bg-blue-50 dark:bg-blue-950/40",
    block: "bg-blue-50 dark:bg-blue-900/55 dark:ring-1 dark:ring-inset dark:ring-blue-400/40",
  },
  {
    value: "emerald",
    labelKey: "color_emerald",
    swatch: "bg-emerald-500",
    dot: "bg-emerald-500",
    hex: "#10b981",
    tint: "bg-emerald-50 dark:bg-emerald-950/40",
    block: "bg-emerald-50 dark:bg-emerald-900/55 dark:ring-1 dark:ring-inset dark:ring-emerald-400/40",
  },
  {
    value: "amber",
    labelKey: "color_amber",
    swatch: "bg-amber-500",
    dot: "bg-amber-500",
    hex: "#f59e0b",
    tint: "bg-amber-50 dark:bg-amber-950/40",
    block: "bg-amber-50 dark:bg-amber-900/55 dark:ring-1 dark:ring-inset dark:ring-amber-400/40",
  },
  {
    value: "rose",
    labelKey: "color_rose",
    swatch: "bg-rose-500",
    dot: "bg-rose-500",
    hex: "#f43f5e",
    tint: "bg-rose-50 dark:bg-rose-950/40",
    block: "bg-rose-50 dark:bg-rose-900/55 dark:ring-1 dark:ring-inset dark:ring-rose-400/40",
  },
  {
    value: "violet",
    labelKey: "color_violet",
    swatch: "bg-violet-500",
    dot: "bg-violet-500",
    hex: "#8b5cf6",
    tint: "bg-violet-50 dark:bg-violet-950/40",
    block: "bg-violet-50 dark:bg-violet-900/55 dark:ring-1 dark:ring-inset dark:ring-violet-400/40",
  },
];

export function eventColorOption(color?: string) {
  return EVENT_COLOR_OPTIONS.find((option) => option.value === color) ?? EVENT_COLOR_OPTIONS[0];
}
