import type { ClassMember } from "../types.ts";
import type { Translations } from "../i18n/types.ts";
import { isOnline, lastSeenMinutes } from "./presence.ts";

export type MemberPresence = "online" | "recent" | "away" | "unknown";

export interface MemberCardInfo {
  /** Role inside the current group. */
  role: ClassMember["role"];
  /** Free-form custom status, trimmed; `null` when the person left it empty. */
  statusLabel: string | null;
  presence: MemberPresence;
  /** Whole minutes since the last request; `null` when it was never recorded. */
  lastSeenMinutes: number | null;
  /** True when the birthday (day and month only) is today. */
  birthdayToday: boolean;
}

const MONTH_DAY = /^\d{2}-\d{2}$/;

/**
 * Everything the hover card needs, computed once and testable without React.
 * The API only ever sends the day and month of a birthday, so both `MM-DD` and
 * a full `YYYY-MM-DD` are accepted and compared by the last five characters.
 */
export function memberCardInfo(member: ClassMember, now: Date = new Date()): MemberCardInfo {
  const nowMs = now.getTime();
  const hasLastSeen = Boolean(member.last_seen_at);
  const minutes = hasLastSeen ? lastSeenMinutes(member.last_seen_at, nowMs) : 0;

  let presence: MemberPresence = "unknown";
  if (hasLastSeen) {
    presence = isOnline(member.last_seen_at, nowMs) ? "online" : minutes < 60 ? "recent" : "away";
  }

  const monthDay = (member.birthday || "").slice(-5);
  const todayMonthDay = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;

  const statusLabel = member.status_label?.trim() || null;

  return {
    role: member.role,
    statusLabel,
    presence,
    lastSeenMinutes: hasLastSeen ? minutes : null,
    birthdayToday: MONTH_DAY.test(monthDay) && monthDay === todayMonthDay,
  };
}

/**
 * Human label for the presence state: "online", "last seen 12 min ago" or
 * "offline". Minutes are the only unit the UI promises, so the copy stays true
 * for every language without extra plural rules.
 */
export function presenceLabelOf(
  info: MemberCardInfo,
  t: Pick<Translations, "online" | "offline" | "last_seen">
): string {
  if (info.presence === "online") return t.online;
  if (info.lastSeenMinutes && info.lastSeenMinutes > 0) {
    return t.last_seen.replace("{n}", String(info.lastSeenMinutes));
  }
  return t.offline;
}
