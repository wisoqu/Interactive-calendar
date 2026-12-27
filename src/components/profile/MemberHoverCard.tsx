import React from "react";
import type { ClassMember } from "../../types.ts";
import type { Translations } from "../../i18n/types.ts";
import { Avatar } from "../Avatar.tsx";
import { displayNameOf } from "../../utils/displayName.ts";
import { memberCardInfo, presenceLabelOf } from "../../utils/memberCard.ts";

export interface HoverAnchor {
  top: number;
  left: number;
  bottom: number;
}

interface MemberHoverCardProps {
  member: ClassMember;
  anchor: HoverAnchor | null;
  roleLabel: string;
  t: Translations;
  now?: Date;
}

const CARD_WIDTH = 260;
const VIEWPORT_MARGIN = 12;

/**
 * Compact card that appears over a group member's avatar. It is deliberately
 * read-only and `pointer-events-none`: hovering must never move the click
 * target away, so the click that follows always opens the full profile.
 */
export const MemberHoverCard: React.FC<MemberHoverCardProps> = ({
  member,
  anchor,
  roleLabel,
  t,
  now,
}) => {
  if (!anchor) return null;

  const info = memberCardInfo(member, now);
  const viewportWidth =
    typeof window !== "undefined" && window.innerWidth ? window.innerWidth : CARD_WIDTH * 3;
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(anchor.left, viewportWidth - CARD_WIDTH - VIEWPORT_MARGIN)
  );
  const top = anchor.bottom + 8;

  const presenceLabel = presenceLabelOf(info, t);

  return (
    <div
      role="tooltip"
      data-testid="member-hover-card"
      style={{ position: "fixed", top, left, width: CARD_WIDTH }}
      className="pointer-events-none z-[70] hidden rounded-2xl border border-zinc-200 bg-white p-3 text-left shadow-xl sm:block dark:border-zinc-700 dark:bg-zinc-900"
    >
      <div className="flex items-center gap-2.5">
        <Avatar username={displayNameOf(member)} url={member.avatar_url} size="sm" />
        <div className="min-w-0">
          <p dir="auto" className="truncate text-sm font-bold text-zinc-900 dark:text-zinc-50">
            {displayNameOf(member)}
          </p>
          <p dir="auto" className="truncate text-[11px] font-semibold text-zinc-400 dark:text-zinc-500">
            @{member.username}
          </p>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
          {roleLabel}
        </span>
        {info.statusLabel && (
          <span
            dir="auto"
            className="max-w-full truncate rounded-full bg-violet-50 px-2 py-0.5 text-[10px] font-bold text-violet-700 ring-1 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900"
          >
            {info.statusLabel}
          </span>
        )}
        {info.birthdayToday && (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900">
            🎂 {t.birthday_label}
          </span>
        )}
      </div>

      <p className="mt-2 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
        {presenceLabel}
      </p>

      <p className="mt-2 border-t border-dashed border-zinc-200 pt-2 text-[10px] font-semibold text-zinc-400 dark:border-zinc-700 dark:text-zinc-500">
        {t.member_card_open}
      </p>
    </div>
  );
};
