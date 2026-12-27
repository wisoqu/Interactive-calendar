import React, { useCallback, useEffect, useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import type { ClassMember, ClassMemberRole, ClassroomBan } from "../types.ts";
import { ApiError, apiClient } from "../api/client.ts";
import { NoticeModal, type NoticeModalState } from "../components/NoticeModal.tsx";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { localeFor } from "../i18n/languages.ts";
import { ArrowRight, Ban, Cake, ShieldAlert, UserPlus, Users, X } from "lucide-react";
import { Avatar } from "../components/Avatar.tsx";
import { MemberHoverCard, type HoverAnchor } from "../components/profile/MemberHoverCard.tsx";
import { MemberProfileModal } from "../components/profile/MemberProfileModal.tsx";
import { displayNameOf } from "../utils/displayName.ts";

/** Screen position of an element, used to pin the hover card under its avatar. */
const anchorOf = (element: HTMLElement): HoverAnchor => {
  const rect = element.getBoundingClientRect();
  return { top: rect.top, left: rect.left, bottom: rect.bottom };
};

const isBirthdayToday = (monthDay: string): boolean => {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return monthDay === `${month}-${day}`;
};

export const MembersPage: React.FC = () => {
  const { currentClassroom, user, selectClassroom, refreshClassrooms } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [notice, setNotice] = useState<NoticeModalState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);

  const [targetUsername, setTargetUsername] = useState("");
  const [targetRole, setTargetRole] = useState<"admin" | "member">("member");
  const [bans, setBans] = useState<ClassroomBan[]>([]);
  const [banUsername, setBanUsername] = useState("");
  const [loadingBans, setLoadingBans] = useState(false);

  // Hover card (avatar preview) and the full profile with private notes.
  const [hovered, setHovered] = useState<{ member: ClassMember; anchor: HoverAnchor } | null>(null);
  const [profileMember, setProfileMember] = useState<ClassMember | null>(null);
  const [profileNote, setProfileNote] = useState<string | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [noteSaving, setNoteSaving] = useState(false);

  const fetchMembers = useCallback(
    async (signal?: AbortSignal) => {
      if (!currentClassroom) return;
      setLoadingList(true);
      try {
        const list = await apiClient.listMembers(currentClassroom.id, signal);
        if (!signal?.aborted) {
          setMembers(list);
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          await refreshClassrooms();
        }
        setNotice({
          variant: "error",
          title: t.failed_load_members,
          message: getLocalizedApiError(err, lang, t.error_generic),
        });
      } finally {
        if (!signal?.aborted) {
          setLoadingList(false);
        }
      }
    },
    [currentClassroom?.id, lang, refreshClassrooms]
  );

  const role = currentClassroom?.user_role || "member";
  const isOwner = role === "owner";
  const isAdmin = role === "admin";
  const canManage = isOwner || isAdmin;

  const fetchBans = useCallback(
    async (signal?: AbortSignal) => {
      if (!currentClassroom || role !== "owner") {
        setBans([]);
        return;
      }
      setLoadingBans(true);
      try {
        const list = await apiClient.listBans(currentClassroom.id, signal);
        if (!signal?.aborted) setBans(list);
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          await refreshClassrooms();
        }
        setNotice({
          variant: "error",
          title: t.error_generic,
          message: getLocalizedApiError(err, lang, t.error_generic),
        });
      } finally {
        if (!signal?.aborted) setLoadingBans(false);
      }
    },
    [currentClassroom?.id, lang, refreshClassrooms, role, t.error_generic]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchMembers(controller.signal);
    fetchBans(controller.signal);
    return () => controller.abort();
  }, [fetchMembers, fetchBans]);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentClassroom || !targetUsername.trim()) return;
    setNotice(null);
    setMessage(null);
    setSubmitting(true);

    try {
      const roleToAssign = isOwner ? targetRole : "member";
      const cleanName = targetUsername.trim();
      await apiClient.addMember(currentClassroom.id, cleanName, roleToAssign);
      const addedMsg = `${cleanName} · ${t.saved}`;

      setTargetUsername("");
      setMessage(addedMsg);
      await fetchMembers();
      await refreshClassrooms();
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 403) {
        await refreshClassrooms();
      }
      if (apiErr?.code === "CLASSROOM_FULL") {
        const maxCap = typeof apiErr.meta?.max_members === "number" ? apiErr.meta.max_members : "";
        setNotice({
          variant: "limit",
          title: t.member_limit_title,
          message: `${maxCap} — ${t.limit_reached}`,
        });
      } else {
        setNotice({
          variant: "error",
          title: t.error_generic,
          message: getLocalizedApiError(err, lang, t.error_generic),
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleBanMember = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentClassroom || !banUsername.trim()) return;
    setNotice(null);
    setMessage(null);
    setSubmitting(true);
    try {
      const cleanName = banUsername.trim().replace(/^@/, "");
      await apiClient.addBan(currentClassroom.id, cleanName);
      setBanUsername("");
      setMessage(t.blacklist_added);
      await fetchBans();
      await fetchMembers();
      await refreshClassrooms();
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      if (apiErr?.status === 403) {
        await refreshClassrooms();
      }
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnbanMember = async (userId: string) => {
    if (!currentClassroom) return;
    setNotice(null);
    setMessage(null);
    setSubmitting(true);
    try {
      await apiClient.removeBan(currentClassroom.id, userId);
      setMessage(t.blacklist_removed);
      await fetchBans();
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (member: ClassMember, rawValue: string) => {
    if (!currentClassroom) return;
    const nextValue = rawValue.trim().replace(/\s+/g, " ");
    const currentValue = (member.status_label || "").trim();
    if (nextValue === currentValue) return;
    setNotice(null);
    setMessage(null);
    setSubmitting(true);
    try {
      const updated = await apiClient.updateMemberStatus(
        currentClassroom.id,
        member.id,
        nextValue || null
      );
      setMembers((previous) =>
        previous.map((entry) => (entry.id === updated.id ? { ...entry, ...updated } : entry))
      );
      setMessage(t.status_updated);
    } catch (err) {
      await fetchMembers();
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (memberId: string, newRole: "admin" | "member") => {
    if (!currentClassroom) return;
    setNotice(null);
    setMessage(null);
    setSubmitting(true);
    try {
      await apiClient.updateMemberRole(currentClassroom.id, memberId, newRole);
      setMessage(t.role_updated);
      await fetchMembers();
      await refreshClassrooms();
    } catch (err) {
      await refreshClassrooms();
      await fetchMembers();
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveMember = (memberId: string, memberName: string) => {
    if (!currentClassroom) return;
    const isSelf = members.find((m) => m.id === memberId)?.user_id === user?.id;

    const confirmMessage = isSelf
      ? t.leave_group_confirm
      : `${memberName} — ${t.remove_member_confirm}`;

    setConfirmState({
      title: t.confirm,
      message: confirmMessage,
      confirmLabel: t.confirm,
      onConfirm: async () => {
        setNotice(null);
        setMessage(null);
        setSubmitting(true);
        try {
          await apiClient.removeMember(currentClassroom.id, memberId);
          if (isSelf) {
            selectClassroom(null);
            await refreshClassrooms();
          } else {
            setMessage(t.member_removed);
            await fetchMembers();
            await refreshClassrooms();
          }
        } catch (err) {
          await refreshClassrooms();
          setNotice({
            variant: "error",
            title: t.error_generic,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        } finally {
          setSubmitting(false);
        }
      },
    });
  };

  const canEvict = (memberRole: ClassMemberRole, targetUserId: string) => {
    if (memberRole === "owner") return false;
    if (targetUserId === user?.id) return true;
    if (isOwner) return true;
    if (isAdmin) return memberRole === "member";
    return false;
  };

  const openMemberProfile = useCallback(
    async (member: ClassMember) => {
      setHovered(null);
      setProfileMember(member);
      setProfileNote(null);
      if (!currentClassroom) return;
      setNoteLoading(true);
      try {
        const result = await apiClient.getMemberNote(currentClassroom.id, member.id);
        setProfileNote(result.note);
      } catch (err: unknown) {
        if (!(err instanceof ApiError && err.status === 404)) {
          setNotice({
            variant: "error",
            title: t.failed_load_members,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        }
      } finally {
        setNoteLoading(false);
      }
    },
    [currentClassroom?.id, lang, t]
  );

  const saveMemberNote = async (text: string) => {
    if (!currentClassroom || !profileMember) return;
    setNoteSaving(true);
    try {
      const result = await apiClient.saveMemberNote(currentClassroom.id, profileMember.id, text);
      setProfileNote(result.note);
      setMessage(t.saved);
    } catch (err: unknown) {
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setNoteSaving(false);
    }
  };

  const deleteMemberNote = async () => {
    if (!currentClassroom || !profileMember) return;
    setNoteSaving(true);
    try {
      await apiClient.deleteMemberNote(currentClassroom.id, profileMember.id);
      setProfileNote(null);
      setMessage(t.saved);
    } catch (err: unknown) {
      setNotice({
        variant: "error",
        title: t.error_generic,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setNoteSaving(false);
    }
  };

  const getRoleLabel = (r: ClassMemberRole) => {
    if (r === "owner") return t.owner;
    if (r === "admin") return t.admin_role;
    return t.member_role;
  };

  if (!currentClassroom) {
    return (
      <div className="rounded-[28px] border border-zinc-200 bg-white p-12 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <Users className="mx-auto h-10 w-10 text-zinc-400 dark:text-zinc-500" />
        <h3 className="mt-4 text-sm font-bold text-zinc-900 dark:text-zinc-100">
          {t.no_classroom_selected}
        </h3>
        <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{t.pick_classroom_desc}</p>
      </div>
    );
  }

  return (
    <div id="members-view-container" className="space-y-6 py-2">
      {/* Header */}
      <div className="border-b border-zinc-200 dark:border-zinc-800 pb-5">
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 flex items-center gap-2.5">
          <Users className="h-6 w-6 shrink-0" />
          <span>{t.members_roster_title}</span>
        </h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
          {t.manage_roles_desc}{" "}
          <span className="font-bold text-zinc-900 dark:text-zinc-100">
            {currentClassroom.name}
          </span>
        </p>
      </div>

      {message && (
        <div
          id="members-success-panel"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
        >
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Members Roster List */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-baseline justify-between">
            <h2 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
              {t.enrolled_participants}
            </h2>
            <span className="text-xs font-semibold text-zinc-500 dark:text-zinc-400 tabular-nums">
              {members.length}
              {currentClassroom.max_members && currentClassroom.max_members > 0
                ? ` / ${currentClassroom.max_members}`
                : ""}
            </span>
          </div>

          {loadingList && members.length === 0 ? (
            <div className="py-12 text-center text-xs font-semibold text-zinc-500 dark:text-zinc-400">
              {t.loading_roster}
            </div>
          ) : (
            <div
              className="divide-y divide-zinc-200 overflow-hidden rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900"
              id="members-table-list"
            >
              {members.map((m) => {
                const isTargetSelf = m.user_id === user?.id;

                return (
                  <div
                    key={m.id}
                    id={`member-row-${m.id}`}
                    className="flex flex-col gap-3 p-4 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/50 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="flex w-full min-w-0 items-center gap-3">
                      <button
                        type="button"
                        id={`member-avatar-${m.id}`}
                        aria-label={`${t.member_profile_title}: ${displayNameOf(m)}`}
                        onClick={() => void openMemberProfile(m)}
                        onMouseEnter={(event) => {
                          const node = event.currentTarget;
                          setHovered({ member: m, anchor: anchorOf(node) });
                        }}
                        onMouseLeave={() => setHovered(null)}
                        onFocus={(event) => {
                          const node = event.currentTarget;
                          setHovered({ member: m, anchor: anchorOf(node) });
                        }}
                        onBlur={() => setHovered(null)}
                        className="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
                      >
                        <Avatar username={displayNameOf(m)} url={m.avatar_url} size="md" />
                      </button>
                      <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          dir="auto"
                          onClick={() => void openMemberProfile(m)}
                          className="max-w-full truncate text-left text-sm font-bold text-zinc-900 hover:underline dark:text-zinc-50"
                        >
                          {displayNameOf(m)}
                        </button>
                        {isTargetSelf && (
                          <span className="text-xs text-zinc-500 dark:text-zinc-400">({t.you})</span>
                        )}
                        <span aria-hidden="true" className="text-zinc-300 dark:text-zinc-600">
                          ·
                        </span>
                        <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                          {getRoleLabel(m.role)}
                        </span>
                      </div>
                      <p className="mt-0.5 min-w-0 truncate text-xs text-zinc-400 tabular-nums dark:text-zinc-500">
                        <span dir="auto" className="font-semibold">@{m.username}</span>
                        {" · "}
                        {t.joined_on}{" "}
                        {new Intl.DateTimeFormat(localeFor(lang), {
                          dateStyle: "medium",
                        }).format(new Date(m.created_at))}
                      </p>
                      {(canManage || isTargetSelf) ? (
                        <label className="mt-1.5 flex items-center gap-1.5">
                          <span className="sr-only">{t.custom_status_label}</span>
                          <input
                            key={`${m.id}-${m.status_label || ""}`}
                            id={`member-status-input-${m.id}`}
                            type="text"
                            maxLength={40}
                            defaultValue={m.status_label || ""}
                            disabled={submitting}
                            placeholder={t.custom_status_placeholder}
                            onBlur={(event) => void handleStatusChange(m, event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                event.currentTarget.blur();
                              }
                            }}
                            className="min-h-9 w-full max-w-[260px] rounded-full border border-dashed border-zinc-300 bg-white px-2.5 text-[11px] font-semibold text-zinc-700 outline-none placeholder:text-zinc-400 focus:border-zinc-500 disabled:opacity-50 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200"
                          />
                        </label>
                      ) : m.status_label ? (
                        <span className="mt-1 inline-flex max-w-full truncate rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-bold text-violet-700 ring-1 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900">
                          {m.status_label}
                        </span>
                      ) : null}
                      {m.birthday && (
                        <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
                          <Cake className="h-3 w-3" aria-hidden="true" />
                          {new Intl.DateTimeFormat(localeFor(lang), {
                            day: "numeric",
                            month: "long",
                          }).format(new Date(2000, Number(m.birthday.slice(0, 2)) - 1, Number(m.birthday.slice(3, 5))))}
                          {isBirthdayToday(m.birthday) && (
                            <span className="rounded-full bg-rose-600 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide text-white">
                              {t.birthday_today}
                            </span>
                          )}
                        </p>
                      )}
                      {m.bio && (
                        <p dir="auto" className="mt-1 line-clamp-3 max-w-xl whitespace-pre-wrap text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
                          {m.bio}
                        </p>
                      )}
                      </div>
                    </div>

                    <div className="flex w-full shrink-0 items-center justify-end gap-2.5 sm:w-auto">
                      {isOwner && !isTargetSelf && m.role !== "owner" && (
                        <select
                          id={`change-role-select-${m.id}`}
                          disabled={submitting}
                          value={m.role}
                          onChange={(e) =>
                            handleRoleChange(m.id, e.target.value as "admin" | "member")
                          }
                          className="min-h-10 cursor-pointer rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-semibold text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
                        >
                          <option value="member">{t.member_role}</option>
                          <option value="admin">{t.admin_role}</option>
                        </select>
                      )}

                      {canEvict(m.role, m.user_id) && (
                        <button
                          id={`evict-member-btn-${m.id}`}
                          type="button"
                          disabled={submitting}
                          onClick={() => handleRemoveMember(m.id, displayNameOf(m))}
                          className={`inline-flex h-10 min-w-10 items-center justify-center gap-1 border px-2.5 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap focus:outline-none disabled:opacity-50 ${
                            isTargetSelf
                              ? "border-zinc-300 bg-zinc-100 dark:bg-zinc-900/40 hover:bg-zinc-100 dark:hover:bg-zinc-800/50 text-zinc-800 dark:text-zinc-200"
                              : "border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400"
                          }`}
                          title={
                            isTargetSelf ? t.leave : t.remove_member
                          }
                        >
                          {isTargetSelf ? (
                            <span>{t.leave}</span>
                          ) : (
                            <X className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Add Member & Role Policies Panel */}
        {canManage && (
          <div className="space-y-4">
            <h2 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
              {t.roster_admin_title}
            </h2>
            <div className="rounded-[28px] border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
              <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-50 font-extrabold text-sm mb-4">
                <UserPlus className="h-4 w-4 shrink-0" />
                <span>{t.force_add}</span>
              </div>

              <form onSubmit={handleAddMember} className="space-y-4">
                <div>
                  <label
                    htmlFor="add-member-username"
                    className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block"
                  >
                    {t.existing_username}
                  </label>
                  <input
                    id="add-member-username"
                    type="text"
                    required
                    maxLength={50}
                    placeholder={t.enter_username_placeholder}
                    value={targetUsername}
                    onChange={(e) => setTargetUsername(e.target.value)}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                  />
                </div>

                {isOwner && (
                  <div>
                    <label className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block">
                      {t.assigned_role}
                    </label>
                    <div className="flex gap-6 mt-1 text-xs font-semibold">
                      <label className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 cursor-pointer">
                        <input
                          id="add-member-role-member"
                          type="radio"
                          name="add-role"
                          checked={targetRole === "member"}
                          onChange={() => setTargetRole("member")}
                          className="accent-zinc-900 dark:accent-zinc-100 h-3.5 w-3.5 cursor-pointer"
                        />
                        <span>{t.member_role}</span>
                      </label>
                      <label className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 cursor-pointer">
                        <input
                          id="add-member-role-admin"
                          type="radio"
                          name="add-role"
                          checked={targetRole === "admin"}
                          onChange={() => setTargetRole("admin")}
                          className="accent-zinc-900 dark:accent-zinc-100 h-3.5 w-3.5 cursor-pointer"
                        />
                        <span>{t.admin_role}</span>
                      </label>
                    </div>
                  </div>
                )}

                <button
                  id="add-member-submit-btn"
                  type="submit"
                  disabled={submitting || !targetUsername.trim()}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer"
                >
                  <span>{t.instruct_enrollment}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </form>
            </div>

            {isOwner && (
              <div
                id="members-blacklist-card"
                className="rounded-[28px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
              >
                <div className="mb-1 flex items-center gap-2 text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                  <Ban className="h-4 w-4 shrink-0" />
                  <span>{t.blacklist_title}</span>
                </div>
                <p className="mb-4 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.blacklist_desc}
                </p>

                <form onSubmit={handleBanMember} className="flex flex-col gap-2 sm:flex-row">
                  <label htmlFor="blacklist-username" className="sr-only">
                    {t.blacklist_placeholder}
                  </label>
                  <input
                    id="blacklist-username"
                    type="text"
                    maxLength={50}
                    value={banUsername}
                    onChange={(e) => setBanUsername(e.target.value)}
                    placeholder={t.blacklist_placeholder}
                    className="block min-h-11 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                  />
                  <button
                    id="blacklist-submit"
                    type="submit"
                    disabled={submitting || !banUsername.trim()}
                    className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    <Ban className="h-3.5 w-3.5" />
                    <span>{t.blacklist_add}</span>
                  </button>
                </form>

                <div className="mt-4 space-y-2">
                  {loadingBans && bans.length === 0 ? (
                    <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                      {t.loading_roster}
                    </p>
                  ) : bans.length === 0 ? (
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {t.blacklist_empty}
                    </p>
                  ) : (
                    bans.map((ban) => (
                      <div
                        key={ban.user_id}
                        id={`blacklist-row-${ban.user_id}`}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 px-3 py-2 dark:border-zinc-700"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Avatar
                            username={ban.display_name || ban.username}
                            url={ban.avatar_url}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p dir="auto" className="truncate text-xs font-bold text-zinc-900 dark:text-zinc-50">
                              {ban.display_name || ban.username}
                            </p>
                            <p dir="auto" className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                              @{ban.username}
                            </p>
                          </div>
                        </div>
                        <button
                          id={`blacklist-remove-${ban.user_id}`}
                          type="button"
                          disabled={submitting}
                          onClick={() => handleUnbanMember(ban.user_id)}
                          className="inline-flex min-h-10 shrink-0 items-center justify-center rounded-full border border-zinc-300 px-3 text-[11px] font-bold text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        >
                          {t.blacklist_remove}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="space-y-3 rounded-[28px] bg-zinc-900 p-5 text-white shadow-lg shadow-zinc-900/10 dark:bg-zinc-900">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-zinc-400 shrink-0" />
                <span className="text-xs font-bold text-zinc-300">{t.roster_control_policies}</span>
              </div>
              <ul className="text-xs text-zinc-300 leading-relaxed space-y-2 list-disc pl-4">
                <li>{t.policy_one}</li>
                <li>{t.policy_two}</li>
                <li>{t.policy_three}</li>
              </ul>
            </div>
          </div>
        )}
      </div>

      {hovered && (
        <MemberHoverCard
          member={hovered.member}
          anchor={hovered.anchor}
          roleLabel={getRoleLabel(hovered.member.role)}
          t={t}
        />
      )}

      {profileMember && (
        <MemberProfileModal
          member={profileMember}
          roleLabel={getRoleLabel(profileMember.role)}
          t={t}
          lang={lang}
          isSelf={profileMember.user_id === user?.id}
          note={profileNote}
          noteLoading={noteLoading}
          saving={noteSaving}
          onSaveNote={(text) => void saveMemberNote(text)}
          onDeleteNote={() => void deleteMemberNote()}
          onClose={() => {
            setProfileMember(null);
            setProfileNote(null);
          }}
        />
      )}

      <ConfirmModal
        id="members-confirm-modal"
        state={confirmState}
        cancelLabel={t.cancel}
        onClose={() => setConfirmState(null)}
      />

      <NoticeModal
        notice={notice}
        onClose={() => setNotice(null)}
        defaultActionLabel={t.got_it}
      />
    </div>
  );
};
