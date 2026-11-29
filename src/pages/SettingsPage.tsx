import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { apiClient, type ClassroomPatchPayload } from "../api/client.ts";
import { NoticeModal, type NoticeModalState } from "../components/NoticeModal.tsx";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import {
  AlertTriangle,
  Check,
  Copy,
  Key,
  Lock,
  Save,
  Settings,
  ShieldAlert,
  Trash2,
  Unlock,
} from "lucide-react";

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand fallback (works over plain HTTP IP:3000)
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const SettingsPage: React.FC = () => {
  const { currentClassroom, refreshClassrooms, selectClassroom } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isClosed, setIsClosed] = useState(false);
  const [maxMembersInput, setMaxMembersInput] = useState<string>("0");
  const [notice, setNotice] = useState<NoticeModalState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);

  useEffect(() => {
    if (currentClassroom) {
      setName(currentClassroom.name);
      setDescription(currentClassroom.description || "");
      setIsClosed(Boolean(currentClassroom.is_closed));
      setMaxMembersInput(String(currentClassroom.max_members ?? 0));
    }
  }, [
    currentClassroom?.id,
    currentClassroom?.name,
    currentClassroom?.description,
    currentClassroom?.is_closed,
    currentClassroom?.max_members,
  ]);

  if (!currentClassroom) {
    return (
      <div className="rounded-[28px] border border-zinc-200 bg-white p-12 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <Settings className="mx-auto h-10 w-10 text-zinc-400 dark:text-zinc-500" />
        <h3 className="mt-4 text-sm font-bold text-zinc-900 dark:text-zinc-100">
          {t.no_classroom_selected}
        </h3>
        <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{t.pick_classroom_desc}</p>
      </div>
    );
  }

  const isOwner = currentClassroom.user_role === "owner";

  if (!isOwner) {
    return (
      <div className="mx-auto mt-8 max-w-xl space-y-3 rounded-[28px] border border-zinc-200 bg-white p-8 text-center shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
        <ShieldAlert className="h-10 w-10 text-zinc-900 dark:text-zinc-100 mx-auto" />
        <h3 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
          {t.settings_restricted}
        </h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
          {t.only_owner_restricted.replace(
            "{owner}",
            currentClassroom.owner_display_name || currentClassroom.owner_username
          )}
        </p>
      </div>
    );
  }

  const parsedMaxMembers = Math.max(0, Math.min(1000, parseInt(maxMembersInput, 10) || 0));
  const currentMemberCount = currentClassroom.member_count ?? 1;
  const isLimitBlockingJoin = parsedMaxMembers > 0 && parsedMaxMembers <= currentMemberCount;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyCode = async () => {
    const ok = await copyTextWithFallback(currentClassroom.invite_code);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2000);
    } else {
      setNotice({
        variant: "warning",
        title: t.copy_code_manual,
        message: `${t.copy_code_manual_desc} ${currentClassroom.invite_code}`,
      });
    }
  };

  const applyPatch = async (
    payload: ClassroomPatchPayload,
    successMessage: string,
    onFailure?: () => void
  ) => {
    setNotice(null);
    setMessage(null);
    setLoading(true);

    try {
      const updated = await apiClient.updateClassroom(currentClassroom.id, payload);
      setIsClosed(Boolean(updated.is_closed));
      setMaxMembersInput(String(updated.max_members ?? 0));
      selectClassroom(updated);
      await refreshClassrooms();
      setMessage(successMessage);
    } catch (err) {
      onFailure?.();
      await refreshClassrooms();
      setNotice({
        variant: "error",
        title: t.save_settings_failed,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setLoading(false);
    }
  };

  const handleToggleClosed = async (checked: boolean) => {
    const previous = isClosed;
    setIsClosed(checked);
    const statusText = `${checked ? t.closed : t.open_for_joining} — ${t.saved}`;

    // Partial PATCH: updates only is_closed without silently saving unrelated unsaved form edits
    await applyPatch({ is_closed: checked }, statusText, () => setIsClosed(previous));
  };

  const handleClearMemberLimit = async () => {
    const previous = maxMembersInput;
    setMaxMembersInput("0");
    const statusText = `${t.remove_limit} — ${t.saved}`;

    await applyPatch({ max_members: 0 }, statusText, () => setMaxMembersInput(previous));
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (cleanName.length < 2 || cleanName.length > 100) {
      setNotice({
        variant: "warning",
        title: t.group_name_error,
        message: t.group_name_error,
      });
      return;
    }

    await applyPatch(
      {
        name: cleanName,
        description: description.trim(),
        is_closed: isClosed,
        max_members: parsedMaxMembers,
      },
      t.settings_saved
    );
  };

  const handleDelete = () => {
    const confirmMsg = `${currentClassroom.name} — ${t.danger_desc}`;

    setConfirmState({
      title: t.delete_group_title,
      message: confirmMsg,
      confirmLabel: t.delete,
      onConfirm: async () => {
        setNotice(null);
        setLoading(true);
        try {
          await apiClient.deleteClassroom(currentClassroom.id);
          selectClassroom(null);
          await refreshClassrooms();
        } catch (err) {
          setNotice({
            variant: "error",
            title: t.delete_failed_title,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        } finally {
          setLoading(false);
        }
      },
    });
  };

  return (
    <div id="settings-view-container" className="space-y-6 py-2 max-w-4xl">
      {/* Header */}
      <div className="border-b border-zinc-200 dark:border-zinc-800 pb-5">
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 flex items-center gap-2.5">
          <Settings className="h-6 w-6 shrink-0" />
          <span>{t.settings_config}</span>
        </h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">{t.settings_desc}</p>
      </div>

      {message && (
        <div
          id="settings-success-panel"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
        >
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
        {/* General & Privacy Settings Form */}
        <div className="rounded-[28px] border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 md:col-span-2">
          <h2 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 mb-4">
            {t.group_configs}
          </h2>

          <form onSubmit={handleUpdate} className="space-y-4">
            <div>
              <label
                htmlFor="update-class-name"
                className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block"
              >
                {t.classroom_name}
              </label>
              <input
                id="update-class-name"
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
              />
            </div>

            <div>
              <label
                htmlFor="update-class-desc"
                className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5 block"
              >
                {t.classroom_desc_label}
              </label>
              <textarea
                id="update-class-desc"
                rows={3}
                maxLength={2000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
              />
            </div>

            {/* Privacy & Student Capacity */}
            <div className="space-y-4 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-700 dark:bg-zinc-800/60">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-700 pb-3">
                <h3 className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                  {t.join_rules}
                </h3>

                <span
                  className={`inline-flex items-center gap-1.5 text-xs font-bold ${
                    isClosed
                      ? "text-red-600 dark:text-red-400"
                      : isLimitBlockingJoin
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-700 dark:text-emerald-400"
                  }`}
                >
                  {isClosed ? (
                    <>
                      <Lock className="h-3.5 w-3.5" />
                      <span>{t.closed}</span>
                    </>
                  ) : isLimitBlockingJoin ? (
                    <>
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>{t.limit_reached}</span>
                    </>
                  ) : (
                    <>
                      <Unlock className="h-3.5 w-3.5" />
                      <span>{t.open_for_joining}</span>
                    </>
                  )}
                </span>
              </div>

              <label className="flex items-start gap-3 cursor-pointer select-none">
                <input
                  id="toggle-classroom-closed"
                  type="checkbox"
                  disabled={loading}
                  checked={isClosed}
                  onChange={(e) => handleToggleClosed(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-zinc-900 dark:accent-zinc-100 cursor-pointer"
                />
                <div>
                  <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100 block">
                    {t.close_invite_joining}
                  </span>
                  <span className="text-xs text-zinc-500 dark:text-zinc-400 block mt-0.5 leading-snug">
                    {t.close_invite_help}
                  </span>
                </div>
              </label>

              <div>
                <label
                  htmlFor="update-max-members"
                  className="text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1 block"
                >
                  {t.max_members_label}
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    id="update-max-members"
                    type="number"
                    min="0"
                    max="1000"
                    value={maxMembersInput}
                    onChange={(e) => setMaxMembersInput(e.target.value)}
                    onBlur={() => setMaxMembersInput(String(parsedMaxMembers))}
                    className="block w-28 rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-sm font-bold tabular-nums text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
                  />
                  <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {currentMemberCount} · {t.people_short} ·{" "}
                    {parsedMaxMembers > 0
                      ? `${t.member_limit_short}: ${parsedMaxMembers}`
                      : t.unlimited}
                  </span>
                </div>

                {isLimitBlockingJoin && (
                  <div className="mt-3 flex flex-col gap-3 rounded-2xl border border-amber-400/70 bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
                    <div className="leading-relaxed">
                      {currentMemberCount} / {parsedMaxMembers} — {t.limit_reached}
                    </div>
                    <button
                      id="clear-member-limit-btn"
                      type="button"
                      disabled={loading}
                      onClick={handleClearMemberLimit}
                      className="shrink-0 rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer whitespace-nowrap"
                    >
                      {t.remove_limit}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <button
              id="save-settings-btn"
              type="submit"
              disabled={loading || !name.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
            >
              <Save className="h-4 w-4" />
              <span>{t.save_configs}</span>
            </button>
          </form>
        </div>

        {/* Invite Code & Delete Classroom */}
        <div className="space-y-6">
          <div className="space-y-3 rounded-[28px] border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
              <Key className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
                {t.active_share_code}
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{t.distribute_desc}</p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50 py-3 font-mono text-2xl font-extrabold tracking-widest text-zinc-900 tabular-nums dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100">
              {currentClassroom.invite_code}
            </div>
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-full border border-zinc-300 bg-white px-3 py-2 text-xs font-bold text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {copied ? t.copied : t.copy_code}
              </span>
            </button>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {t.entering_code_desc}
            </p>
          </div>

          <div className="space-y-3 rounded-[28px] border border-red-200 bg-red-50/60 p-6 dark:border-red-900/60 dark:bg-red-950/20">
            <div className="flex items-center gap-2 text-xs font-extrabold text-red-700 dark:text-red-400">
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>{t.danger_zone}</span>
            </div>
            <p className="text-xs text-red-700/90 dark:text-red-300 leading-relaxed">
              {t.danger_desc}
            </p>
            <button
              id="delete-classroom-btn"
              type="button"
              onClick={handleDelete}
              disabled={loading}
              className="w-full rounded-full bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-red-600/20 transition-colors hover:bg-red-700 disabled:opacity-40 cursor-pointer focus:outline-none"
            >
              {t.terminate_btn}
            </button>
          </div>
        </div>
      </div>

      <ConfirmModal
        id="settings-confirm-modal"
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
