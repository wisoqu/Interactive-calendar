import type { EventColor, EventType } from "../types.ts";

export const EVENT_TYPE_OPTIONS: Array<{
  value: EventType;
  labelKey: "type_general" | "type_test" | "type_deadline" | "type_meeting";
  color: EventColor;
}> = [
  { value: "general", labelKey: "type_general", color: "zinc" },
  { value: "test", labelKey: "type_test", color: "rose" },
  { value: "deadline", labelKey: "type_deadline", color: "amber" },
  { value: "meeting", labelKey: "type_meeting", color: "blue" },
];

export function colorForEventType(type: EventType): EventColor {
  return EVENT_TYPE_OPTIONS.find((option) => option.value === type)?.color || "zinc";
}

export const REMINDER_OPTIONS: Array<{ minutes: number | null; labelKey: "reminder_none" | "reminder_10m" | "reminder_30m" | "reminder_1h" | "reminder_1d" }> = [
  { minutes: null, labelKey: "reminder_none" },
  { minutes: 10, labelKey: "reminder_10m" },
  { minutes: 30, labelKey: "reminder_30m" },
  { minutes: 60, labelKey: "reminder_1h" },
  { minutes: 1440, labelKey: "reminder_1d" },
];
