import React, { useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { ApiError, apiClient } from "../api/client.ts";
import type { Classroom } from "../types.ts";
import { NoticeModal, type NoticeModalState } from "../components/NoticeModal.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { ArrowRight, CalendarDays, ChevronRight, Code2, Plus, Users } from "lucide-react";

interface HomePageProps {
  onOpenCalendar?: () => void;
  onOpenMyCalendar?: () => void;
}

export const HomePage: React.FC<HomePageProps> = ({ onOpenCalendar, onOpenMyCalendar }) => {
  const { classrooms, currentClassroom, refreshClassrooms, selectClassroom } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [newClassName, setNewClassName] = useState("");
  const [newClassDesc, setNewClassDesc] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [notice, setNotice] = useState<NoticeModalState | null>(null);
  const [creating, setCreating] = useState(false);
  const [joining, setJoining] = useState(false);

  const handleSelectGroup = (cr: Classroom) => {
    selectClassroom(cr);
    onOpenCalendar?.();
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newClassName.trim()) return;
    setNotice(null);
    setCreating(true);

    try {
      const created = await apiClient.createClassroom(
        newClassName.trim(),
        newClassDesc.trim() || undefined
      );
      setNewClassName("");
      setNewClassDesc("");
      selectClassroom(created);
      await refreshClassrooms();
      onOpenCalendar?.();
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.could_not_create_group,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = inviteCode.trim().toUpperCase();
    if (!trimmedCode) return;
    setNotice(null);
    setJoining(true);

    try {
      const res = await apiClient.joinClassroom(trimmedCode);
      setInviteCode("");
      selectClassroom(res);
      await refreshClassrooms();
      onOpenCalendar?.();
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      const code = apiErr?.code;
      const className =
        typeof apiErr?.meta?.classroom_name === "string" ? apiErr.meta.classroom_name : undefined;
      const maxCap =
        typeof apiErr?.meta?.max_members === "number" ? apiErr.meta.max_members : undefined;
      const curCount =
        typeof apiErr?.meta?.member_count === "number" ? apiErr.meta.member_count : undefined;

      if (code === "CLASSROOM_CLOSED") {
        setNotice({
          variant: "closed",
          title: t.group_closed_title,
          message: className ? `${className} — ${t.group_closed_desc}` : t.group_closed_desc,
        });
      } else if (code === "CLASSROOM_FULL") {
        setNotice({
          variant: "limit",
          title: t.group_limit_title,
          message: maxCap
            ? `${curCount ?? ""} / ${maxCap} — ${t.limit_reached}`
            : `${curCount ?? ""} — ${t.limit_reached}`,
        });
      } else if (code === "CLASSROOM_NOT_FOUND" || apiErr?.status === 404) {
        setNotice({
          variant: "warning",
          title: t.invalid_invite_title,
          message: `${trimmedCode} — ${t.invalid_invite_desc}`,
        });
      } else {
        setNotice({
          variant: "error",
          title: t.join_failed_title,
          message: getLocalizedApiError(err, lang, t.error_generic),
        });
      }
    } finally {
      setJoining(false);
    }
  };

  const getRoleLabel = (role: Classroom["user_role"]) => {
    if (role === "owner") return t.owner;
    if (role === "admin") return t.admin_role;
    return t.member_role;
  };

  return (
    <div id="home-view-container" className="space-y-8 py-2">
      {/* Intro Banner */}
      <div className="rounded-[26px] bg-zinc-900 p-5 text-white shadow-[0_24px_60px_-32px_rgba(24,24,27,0.8)] dark:bg-zinc-900 sm:rounded-[30px] sm:p-8">
        <div className="max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-balance">
            {t.welcome_title}
          </h1>
          <p className="mt-2.5 text-zinc-300 text-sm leading-relaxed">{t.welcome_desc}</p>
          {onOpenMyCalendar && (
            <button
              type="button"
              onClick={onOpenMyCalendar}
              className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-4 text-xs font-bold text-zinc-900 transition hover:bg-zinc-200"
            >
              <CalendarDays className="h-4 w-4" />
              {t.my_calendar}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Classrooms List */}
        <div className="lg:col-span-2 space-y-5">
          <div className="flex items-baseline justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <h2 className="text-xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
              {t.registered_classrooms}
            </h2>
            <span
              className="text-xs font-semibold text-zinc-500 dark:text-zinc-400 tabular-nums"
              aria-label={`${t.registered_classrooms}: ${classrooms.length}`}
            >
              {classrooms.length}
            </span>
          </div>

          {classrooms.length === 0 ? (
            <div className="rounded-[24px] border border-dashed border-zinc-300 bg-white/70 p-8 text-center backdrop-blur dark:border-zinc-700 dark:bg-zinc-900/70 sm:rounded-[28px] sm:p-12">
              <Users className="mx-auto h-10 w-10 text-zinc-400 dark:text-zinc-500" />
              <h3 className="mt-4 text-sm font-bold text-zinc-900 dark:text-zinc-100">
                {t.no_classrooms}
              </h3>
              <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400 max-w-sm mx-auto">
                {t.no_classrooms_desc}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" id="classrooms-bento-grid">
              {classrooms.map((cr) => {
                const isCurrent = currentClassroom?.id === cr.id;
                const count = cr.member_count ?? 1;
                const hasCap = !!cr.max_members && cr.max_members > 0;
                return (
                  <div
                    key={cr.id}
                    id={`classroom-card-${cr.id}`}
                    onClick={() => handleSelectGroup(cr)}
                    className={`group flex cursor-pointer flex-col justify-between rounded-[24px] border p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-lg ${
                      isCurrent
                        ? "border-zinc-900 bg-white ring-1 ring-zinc-900/5 dark:border-zinc-100 dark:bg-zinc-900"
                        : "border-zinc-200 bg-white hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-500"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                            {getRoleLabel(cr.user_role)}
                          </span>
                          <span aria-hidden="true">·</span>
                          {cr.is_closed ? (
                            <span className="text-red-600 dark:text-red-400 font-semibold">
                              {t.closed}
                            </span>
                          ) : (
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                              {t.open_for_joining}
                            </span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {hasCap
                              ? `${count}/${cr.max_members}`
                              : `${count} ${t.people_short}`}
                          </span>
                        </div>

                        {cr.invite_code ? (
                          <span className="font-mono font-bold text-zinc-700 dark:text-zinc-300 tabular-nums shrink-0">
                            {cr.invite_code}
                          </span>
                        ) : null}
                      </div>

                      <h3 className="mt-3 text-base font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 group-hover:underline">
                        {cr.name}
                      </h3>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 leading-relaxed">
                        {cr.description || t.no_desc}
                      </p>
                    </div>

                    <div className="mt-5 pt-3 border-t border-zinc-100 dark:border-zinc-800 flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
                      <span className="truncate max-w-[150px]">
                        {t.owner}: {cr.owner_display_name || cr.owner_username}
                      </span>
                      <span className="inline-flex items-center gap-1 font-bold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                        <span>{t.open}</span>
                        <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Join & Create Forms */}
        <div className="space-y-6">
          {/* Join Classroom Card */}
          <div className="rounded-[24px] border border-zinc-200 bg-white p-5 shadow-[0_16px_40px_-32px_rgba(24,24,27,0.5)] dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-[28px] sm:p-6">
            <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-50 font-extrabold text-sm mb-4">
              <Code2 className="h-4 w-4 shrink-0" />
              <span>{t.join_by_code}</span>
            </div>
            <form onSubmit={handleJoin} className="space-y-3.5">
              <div>
                <input
                  id="join-code-input"
                  type="text"
                  required
                  maxLength={10}
                  placeholder="A7K9P2"
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
                  className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 font-mono text-sm font-bold uppercase tabular-nums tracking-widest text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                />
              </div>
              <button
                id="join-class-btn"
                type="submit"
                disabled={joining || !inviteCode.trim()}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-all hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer"
              >
                <span>{t.enroll_btn}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>

          {/* Create Classroom Card */}
          <div className="rounded-[24px] border border-zinc-200 bg-white p-5 shadow-[0_16px_40px_-32px_rgba(24,24,27,0.5)] dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-[28px] sm:p-6">
            <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-50 font-extrabold text-sm mb-4">
              <Plus className="h-4 w-4 shrink-0" />
              <span>{t.create_classroom}</span>
            </div>
            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label
                  htmlFor="create-class-name"
                  className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block"
                >
                  {t.classroom_name}
                </label>
                <input
                  id="create-class-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder={t.group_name_placeholder}
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value)}
                  className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                />
              </div>

              <div>
                <label
                  htmlFor="create-class-desc"
                  className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block"
                >
                  {t.classroom_desc_label}
                </label>
                <textarea
                  id="create-class-desc"
                  rows={3}
                  maxLength={2000}
                  placeholder={t.classroom_desc_placeholder}
                  value={newClassDesc}
                  onChange={(e) => setNewClassDesc(e.target.value)}
                  className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                />
              </div>

              <button
                id="create-class-btn"
                type="submit"
                disabled={creating || !newClassName.trim()}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-all hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer"
              >
                <span>{t.establish_btn}</span>
              </button>
            </form>
          </div>
        </div>
      </div>

      <NoticeModal
        notice={notice}
        onClose={() => setNotice(null)}
        defaultActionLabel={t.got_it}
      />
    </div>
  );
};
