/**
 * Pure geometry helpers for the analog clock picker.
 *
 * The face is a circle: 0° points at 12 o'clock and angles grow clockwise.
 * Keeping the maths outside React makes the drag behaviour unit-testable.
 */
export interface ClockCenter {
  x: number;
  y: number;
}

export function pointToClockAngle(point: ClockCenter, center: ClockCenter): number {
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const angle = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return (angle + 360) % 360;
}

export function angleToHour12(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360;
  const hour = Math.round(normalized / 30) % 12;
  return hour === 0 ? 12 : hour;
}

export function angleToMinute(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360;
  return Math.round(normalized / 6) % 60;
}

export function hourToAngle(hour: number, minute = 0): number {
  return ((hour % 12) * 30 + minute * 0.5 + 360) % 360;
}

export function minuteToAngle(minute: number): number {
  return ((minute % 60) * 6 + 360) % 360;
}

export function periodForHour(hour: number): "AM" | "PM" {
  return hour >= 12 ? "PM" : "AM";
}

export function hour12ForHour(hour: number): number {
  const normalized = ((hour % 12) + 12) % 12;
  return normalized === 0 ? 12 : normalized;
}

export function hourFrom12(hour12: number, period: "AM" | "PM"): number {
  const normalized = ((hour12 % 12) + 12) % 12;
  return normalized + (period === "PM" ? 12 : 0);
}

export function formatClockTime(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/**
 * 24-hour dial helpers used for locales that do not show AM/PM (Russian).
 * The full circle is 24 hours, so one hour equals 15 degrees.
 */
export function angleToHour24(angle: number): number {
  const normalized = ((angle % 360) + 360) % 360;
  return Math.round(normalized / 15) % 24;
}

export function hourToAngle24(hour: number, minute = 0): number {
  return (((hour % 24) * 15 + minute * 0.25) % 360 + 360) % 360;
}
