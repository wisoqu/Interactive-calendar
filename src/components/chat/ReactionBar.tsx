import React, { useEffect, useRef, useState } from "react";
import { SmilePlus } from "lucide-react";
import type { ReactionCode, ReactionSummary } from "../../types.ts";
import type { Translations } from "../../i18n/types.ts";

export const REACTIONS: Array<{ code: ReactionCode; emoji: string; labelKey: keyof Translations }> = [
  { code: "like", emoji: "👍", labelKey: "reaction_like" },
  { code: "heart", emoji: "❤️", labelKey: "reaction_heart" },
  { code: "laugh", emoji: "😂", labelKey: "reaction_laugh" },
  { code: "wow", emoji: "😮", labelKey: "reaction_wow" },
  { code: "sad", emoji: "😢", labelKey: "reaction_sad" },
  { code: "party", emoji: "🎉", labelKey: "reaction_party" },
];

const EMOJI: Record<ReactionCode, string> = Object.fromEntries(
  REACTIONS.map((reaction) => [reaction.code, reaction.emoji])
) as Record<ReactionCode, string>;

function reactionLabel(reaction: ReactionCode, t: Translations): string {
  const entry = REACTIONS.find((item) => item.code === reaction);
  return entry ? String(t[entry.labelKey]) : reaction;
}

interface ReactionBarProps {
  reactions?: ReactionSummary[];
  mine: boolean;
  onToggle: (reaction: ReactionCode) => void;
  t: Translations;
}

/**
 * Six fixed reactions keep the chat deliberately simple. A second click on the
 * same emoji removes it; a different emoji replaces it (one per user/message).
 */
export const ReactionBar: React.FC<ReactionBarProps> = ({ reactions = [], mine, onToggle, t }) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasReactions = reactions.length > 0;

  useEffect(() => {
    if (!pickerOpen) return;
    const handlePointer = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setPickerOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    document.addEventListener("mousedown", handlePointer);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handlePointer);
      document.removeEventListener("keydown", handleKey);
    };
  }, [pickerOpen]);

  return (
    <div
      ref={containerRef}
      className={`relative mt-1 flex flex-wrap items-center gap-1 ${
        mine ? "justify-end" : "justify-start"
      }`}
    >
      {hasReactions &&
        reactions.map((summary) => (
          <button
            key={summary.reaction}
            type="button"
            onClick={() => onToggle(summary.reaction)}
            aria-pressed={summary.me}
            title={`${reactionLabel(summary.reaction, t)}: ${summary.users
              .map((user) => user.display_name)
              .join(", ")}`}
            className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold transition ${
              summary.me
                ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                : "border-zinc-200 bg-white/90 text-zinc-700 hover:border-zinc-300 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-200 dark:hover:bg-zinc-700"
            }`}
          >
            <span aria-hidden="true">{EMOJI[summary.reaction]}</span>
            <span className="tabular-nums">{summary.count}</span>
            <span className="sr-only">{reactionLabel(summary.reaction, t)}</span>
          </button>
        ))}

      <div className="relative">
        <button
          type="button"
          onClick={() => setPickerOpen((value) => !value)}
          aria-expanded={pickerOpen}
          aria-label={t.reaction_add}
          title={t.reaction_add}
          className={`inline-flex h-5 w-5 items-center justify-center rounded-full border border-zinc-200 bg-white/80 text-zinc-400 transition hover:border-zinc-300 hover:text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-500 dark:hover:text-zinc-200 ${
            hasReactions ? "opacity-100" : "opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
          } focus-visible:opacity-100`}
        >
          <SmilePlus className="h-3 w-3" />
        </button>

        {pickerOpen && (
          <div
            className={`absolute bottom-full z-30 mb-1 flex gap-0.5 rounded-full border border-zinc-200 bg-white p-1 shadow-xl dark:border-zinc-700 dark:bg-zinc-900 ${
              mine ? "end-0" : "start-0"
            }`}
            role="menu"
          >
            {REACTIONS.map((reaction) => {
              const active = reactions.some(
                (summary) => summary.reaction === reaction.code && summary.me
              );
              return (
                <button
                  key={reaction.code}
                  type="button"
                  role="menuitem"
                  aria-label={String(t[reaction.labelKey])}
                  title={String(t[reaction.labelKey])}
                  onClick={() => {
                    setPickerOpen(false);
                    onToggle(reaction.code);
                  }}
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-base transition hover:scale-110 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                    active ? "bg-zinc-100 dark:bg-zinc-800" : ""
                  }`}
                >
                  <span aria-hidden="true">{reaction.emoji}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
