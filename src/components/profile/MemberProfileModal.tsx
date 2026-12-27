import React, { useEffect, useState } from "react";
import { Lock, X } from "lucide-react";
import type { ClassMember } from "../../types.ts";
import type { Language, Translations } from "../../i18n/types.ts";
import { Avatar } from "../Avatar.tsx";
import { displayNameOf } from "../../utils/displayName.ts";
import { memberCardInfo, presenceLabelOf } from "../../utils/memberCard.ts";
import { localeFor } from "../../i18n/languages.ts";

const NOTE_MAX_LENGTH = 2000;

interface MemberProfileModalProps {
  member: ClassMember;
  roleLabel: string;
  t: Translations;
  lang: Language;
  /** The caller's own card: notes about yourself make no sense and are hidden. */
  isSelf: boolean;
  /** Text loaded from the server; `null` means "no note yet". */
  note: string | null;
  noteLoading?: boolean;
  saving?: boolean;
  onSaveNote: (note: string) => void;
  onDeleteNote: () => void;
  onClose: () => void;
  now?: Date;
}

/**
 * Profile of a group member: read-only facts everyone in the group can see plus
 * the author's private notes. The component never sends the note anywhere by
 * itself — the parent owns the API call, so the privacy rule lives on the server.
 */
export const MemberProfileModal: React.FC<MemberProfileModalProps> = ({
  member,
  roleLabel,
  t,
  lang,
  isSelf,
  note,
  noteLoading = false,
  saving = false,
  onSaveNote,
  onDeleteNote,
  onClose,
  now,
}) => {
  const [draft, setDraft] = useState(note ?? "");
  const info = memberCardInfo(member, now);

  useEffect(() => {
    setDraft(note ?? "");
  }, [note, member.id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const presenceLabel = presenceLabelOf(info, t);
  const joined = new Intl.DateTimeFormat(localeFor(lang), {
    dateStyle: "medium",
  }).format(new Date(member.created_at));

  const trimmed = draft.trim();
  const dirty = trimmed !== (note ?? "").trim();

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-zinc-950/40 p-3 backdrop-blur-sm sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.member_profile_title}
        data-testid="member-profile-modal"
        className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-[26px] border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <Avatar username={displayNameOf(member)} url={member.avatar_url} size="lg" />
            <div className="min-w-0">
              <p dir="auto" className="truncate text-base font-bold text-zinc-900 dark:text-zinc-50">
                {displayNameOf(member)}
              </p>
              <p dir="auto" className="truncate text-xs font-semibold text-zinc-400 dark:text-zinc-500">
                @{member.username}
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {roleLabel}
                </span>
                {isSelf && <span className="text-[10px] font-bold text-zinc-400">({t.you})</span>}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <dl className="mt-4 grid gap-2 text-xs">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="font-semibold text-zinc-500 dark:text-zinc-400">{t.online}</dt>
            <dd className="text-right font-bold text-zinc-700 dark:text-zinc-200">
              {presenceLabel}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="font-semibold text-zinc-500 dark:text-zinc-400">{t.joined_on}</dt>
            <dd className="text-right font-bold text-zinc-700 dark:text-zinc-200">{joined}</dd>
          </div>
          {member.birthday && (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="font-semibold text-zinc-500 dark:text-zinc-400">
                {t.birthday_label}
              </dt>
              <dd
                dir="ltr"
                className="text-right font-bold text-zinc-700 tabular-nums dark:text-zinc-200"
              >
                {member.birthday}
                {info.birthdayToday ? ` · ${t.birthday_today}` : ""}
              </dd>
            </div>
          )}
          {info.statusLabel && (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="font-semibold text-zinc-500 dark:text-zinc-400">
                {t.custom_status_label}
              </dt>
              <dd dir="auto" className="text-right font-bold text-zinc-700 dark:text-zinc-200">
                {info.statusLabel}
              </dd>
            </div>
          )}
        </dl>

        {member.bio && member.bio.trim() && (
          <p
            dir="auto"
            className="mt-3 whitespace-pre-line rounded-2xl bg-zinc-50 p-3 text-xs text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300"
          >
            {member.bio.trim()}
          </p>
        )}

        {!isSelf && (
          <section className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-zinc-400" />
              <h3 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                {t.member_notes_title}
              </h3>
            </div>
            <p className="mt-1 text-[11px] text-zinc-400 dark:text-zinc-500">{t.member_notes_hint}</p>

            {noteLoading ? (
              <p className="mt-3 text-xs text-zinc-400">{t.loading_roster}</p>
            ) : (
              <>
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={NOTE_MAX_LENGTH}
                  rows={3}
                  data-testid="member-note-input"
                  placeholder={t.member_notes_placeholder}
                  className="mt-2 w-full resize-y rounded-2xl border border-zinc-200 bg-white p-3 text-xs text-zinc-800 outline-none placeholder:text-zinc-400 focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold text-zinc-400 tabular-nums">
                    {draft.length} / {NOTE_MAX_LENGTH}
                  </span>
                  <div className="flex items-center gap-2">
                    {(note || "").trim() && (
                      <button
                        type="button"
                        onClick={onDeleteNote}
                        disabled={saving}
                        className="rounded-full px-3 py-1.5 text-[11px] font-bold text-red-600 transition-colors hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40"
                      >
                        {t.delete}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onSaveNote(trimmed)}
                      disabled={saving || !dirty}
                      data-testid="member-note-save"
                      className="rounded-full bg-zinc-900 px-4 py-1.5 text-[11px] font-bold text-white transition-colors hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
                    >
                      {t.save}
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
