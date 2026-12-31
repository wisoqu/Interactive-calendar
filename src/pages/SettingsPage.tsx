import React, { useEffect, useRef, useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { apiClient, type ClassroomPatchPayload } from "../api/client.ts";
import { NoticeModal, type NoticeModalState } from "../components/NoticeModal.tsx";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { copyTextWithFallback } from "../utils/clipboard.ts";
import { CalendarFeedCard } from "../components/calendar/CalendarFeedCard.tsx";
import {
  AlertTriangle,
  CalendarPlus,
  Check,
  Copy,
  Key,
  Lock,
  MessageSquare,
  RefreshCw,
  Save,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Users,
} from "lucide-react";

interface SettingsToggleProps {
  id: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  help: string;
  icon: React.ReactNode;
}

const SettingsToggle: React.FC<SettingsToggleProps> = ({
  id,
  checked,
  disabled,
  onChange,
  label,
  help,
  icon,
}) => (
  <label
    htmlFor={id}
    className={`flex cursor-pointer items-start gap-3 rounded-2xl border p-3.5 transition select-none ${
      checked
        ? "border-zinc-900/15 bg-zinc-50 dark:border-zinc-100/15 dark:bg-zinc-800/60"
        : "border-zinc-200 bg-white hover:bg-zinc-50/60 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800/40"
    } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
  >
    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-zinc-700 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-200 dark:ring-zinc-700">
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-xs font-extrabold text-zinc-900 dark:text-zinc-100">{label}</span>
      <span className="mt-0.5 block text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
        {help}
      </span>
    </span>
    <span className="relative mt-1 shrink-0">
      <input
        id={id}
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span
        aria-hidden="true"
        className="block h-5 w-9 rounded-full bg-zinc-300 transition peer-checked:bg-zinc-900 peer-focus-visible:ring-2 peer-focus-visible:ring-zinc-900/30 peer-focus-visible:ring-offset-2 dark:bg-zinc-600 dark:peer-checked:bg-zinc-100"
      />
      <span
        aria-hidden="true"
        className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-all dark:bg-zinc-900 ${
          checked ? "start-[18px]" : "start-0.5"
        }`}
      />
    </span>
  </label>
);

export const SettingsPage: React.FC = () => {
  const { currentClassroom, refreshClassrooms, selectClassroom } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isClosed, setIsClosed] = useState(false);
  const [maxMembersInput, setMaxMembersInput] = useState<string>("0");
  const [chatEnabled, setChatEnabled] = useState(true);
  const [membersCanCreateEvents, setMembersCanCreateEvents] = useState(false);
  const [profanityFilterEnabled, setProfanityFilterEnabled] = useState(true);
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
      setChatEnabled(currentClassroom.chat_enabled !== false);
      setMembersCanCreateEvents(Boolean(currentClassroom.members_can_create_events));
      setProfanityFilterEnabled(currentClassroom.profanity_filter_enabled !== false);
    }
  }, [
    currentClassroom?.id,
    currentClassroom?.name,
    currentClassroom?.description,
    currentClassroom?.is_closed,
    currentClassroom?.max_members,
    currentClassroom?.chat_enabled,
    currentClassroom?.members_can_create_events,
    currentClassroom?.profanity_filter_enabled,
  ]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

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
  const dirty =
    name.trim() !== currentClassroom.name ||
    description.trim() !== (currentClassroom.description || "") ||
    isClosed !== Boolean(currentClassroom.is_closed) ||
    parsedMaxMembers !== (currentClassroom.max_members ?? 0) ||
    chatEnabled !== (currentClassroom.chat_enabled !== false) ||
    membersCanCreateEvents !== Boolean(currentClassroom.members_can_create_events) ||
    profanityFilterEnabled !== (currentClassroom.profanity_filter_enabled !== false);

  const handleCopyCode = async () => {
    // Settings is owner-only; the server always sends the code here, but a
    // stale payload from before that rule must not copy "undefined".
    const inviteCode = currentClassroom.invite_code;
    if (!inviteCode) return;
    const ok = await copyTextWithFallback(inviteCode);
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
        message: `${t.copy_code_manual_desc} ${inviteCode}`,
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
      setChatEnabled(updated.chat_enabled !== false);
      setMembersCanCreateEvents(Boolean(updated.members_can_create_events));
      setProfanityFilterEnabled(updated.profanity_filter_enabled !== false);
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

  const handleReset = () => {
    setName(currentClassroom.name);
    setDescription(currentClassroom.description || "");
    setIsClosed(Boolean(currentClassroom.is_closed));
    setMaxMembersInput(String(currentClassroom.max_members ?? 0));
    setChatEnabled(currentClassroom.chat_enabled !== false);
    setMembersCanCreateEvents(Boolean(currentClassroom.members_can_create_events));
    setProfanityFilterEnabled(currentClassroom.profanity_filter_enabled !== false);
    setMessage(null);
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
        chat_enabled: chatEnabled,
        members_can_create_events: membersCanCreateEvents,
        profanity_filter_enabled: profanityFilterEnabled,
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

  const statusLabel = isClosed
    ? t.settings_closed
    : isLimitBlockingJoin
    ? t.settings_full
    : t.settings_open;
  const statusColor = isClosed
    ? "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300"
    : isLimitBlockingJoin
    ? "bg-zinc-100 text-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-300"
    : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300";

  return (
    <div id="settings-view-container" className="space-y-5 py-2 max-w-5xl">
      <div className="overflow-hidden rounded-[30px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="relative bg-gradient-to-br from-zinc-900 via-zinc-900 to-zinc-700 px-6 py-6 text-white dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-800">
          <div className="absolute -end-10 -top-16 h-40 w-40 rounded-full bg-white/10 blur-2xl" aria-hidden="true" />
          <div className="relative flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-400">
                {currentClassroom.invite_code
                  ? `${currentClassroom.invite_code} · ${t.settings_config}`
                  : t.settings_config}
              </p>
              <h1 className="mt-1.5 flex items-center gap-2.5 text-2xl font-extrabold tracking-tight sm:text-3xl">
                <Settings className="h-6 w-6 shrink-0" />
                <span>{t.settings_config}</span>
              </h1>
              <p className="mt-1 max-w-2xl text-xs leading-relaxed text-zinc-300">
                {t.settings_desc}
              </p>
            </div>
            <span className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${statusColor}`}>
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200/70 px-6 py-3 dark:border-zinc-800">
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-bold ${
              dirty ? "text-zinc-500 dark:text-zinc-300" : "text-emerald-700 dark:text-emerald-400"
            }`}
          >
            {dirty ? <AlertTriangle className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
            {dirty ? t.settings_unsaved : t.settings_saved_hint}
          </span>
          <button
            id="reset-settings-btn"
            type="button"
            onClick={handleReset}
            disabled={!dirty || loading}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-200 px-3 py-1.5 text-[11px] font-bold text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Undo2 className="h-3.5 w-3.5" />
            {t.settings_reset}
          </button>
        </div>
      </div>

      {message && (
        <div
          id="settings-success-panel"
          className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
        >
          {message}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <form onSubmit={handleUpdate} className="space-y-5">
          <section className="rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex items-start gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
                <Sparkles className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                  {t.settings_general}
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {t.settings_general_desc}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="update-class-name"
                    className="text-xs font-bold text-zinc-700 dark:text-zinc-300"
                  >
                    {t.classroom_name}
                  </label>
                  <span className="text-[10px] tabular-nums text-zinc-400">{name.length}/100</span>
                </div>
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
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="update-class-desc"
                    className="text-xs font-bold text-zinc-700 dark:text-zinc-300"
                  >
                    {t.classroom_desc_label}
                  </label>
                  <span className="text-[10px] tabular-nums text-zinc-400">
                    {description.length}/2000
                  </span>
                </div>
                <textarea
                  id="update-class-desc"
                  rows={3}
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="block w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
                />
              </div>
            </div>
          </section>

          <section className="rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex items-start gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                <Lock className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                  {t.settings_access}
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {t.settings_access_desc}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <SettingsToggle
                id="toggle-classroom-closed"
                checked={isClosed}
                disabled={loading}
                onChange={(checked) => void handleToggleClosed(checked)}
                label={t.close_invite_joining}
                help={t.close_invite_help}
                icon={isClosed ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
              />

              <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-700 dark:bg-zinc-800/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="update-max-members"
                    className="text-xs font-bold text-zinc-700 dark:text-zinc-300"
                  >
                    {t.max_members_label}
                  </label>
                  <span className="text-[11px] font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">
                    {currentMemberCount} / {parsedMaxMembers > 0 ? parsedMaxMembers : "∞"}
                  </span>
                </div>
                <div className="mt-2.5 flex items-center gap-3">
                  <input
                    id="update-max-members"
                    type="number"
                    min="0"
                    max="1000"
                    value={maxMembersInput}
                    onChange={(e) => setMaxMembersInput(e.target.value)}
                    onBlur={() => setMaxMembersInput(String(parsedMaxMembers))}
                    className="block w-24 rounded-xl border border-zinc-200 bg-white px-3 py-2 font-mono text-sm font-bold tabular-nums text-zinc-900 transition-colors focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
                  />
                  <input
                    type="range"
                    min="0"
                    max="1000"
                    value={parsedMaxMembers}
                    onChange={(e) => setMaxMembersInput(e.target.value)}
                    aria-label={t.max_members_label}
                    className="h-1.5 flex-1 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
                  />
                </div>
                <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.settings_capacity_help}
                </p>

                {isLimitBlockingJoin && (
                  <div className="mt-3 flex flex-col gap-3 rounded-xl border border-zinc-300/70 bg-zinc-100 p-3 text-xs text-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-200 sm:flex-row sm:items-center sm:justify-between">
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
          </section>

          <section className="rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-4 flex items-start gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                <Users className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                  {t.settings_permissions}
                </h2>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {t.settings_permissions_desc}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <SettingsToggle
                id="toggle-members-events"
                checked={membersCanCreateEvents}
                disabled={loading}
                onChange={(checked) => {
                  setMembersCanCreateEvents(checked);
                  void applyPatch(
                    { members_can_create_events: checked },
                    `${t.saved}`,
                    () => setMembersCanCreateEvents(!checked)
                  );
                }}
                label={t.members_can_create_events}
                help={t.members_can_create_events_help}
                icon={<CalendarPlus className="h-4 w-4" />}
              />
              <SettingsToggle
                id="toggle-class-chat"
                checked={chatEnabled}
                disabled={loading}
                onChange={(checked) => {
                  setChatEnabled(checked);
                  void applyPatch({ chat_enabled: checked }, t.saved, () =>
                    setChatEnabled(!checked)
                  );
                }}
                label={t.settings_chat_label}
                help={t.settings_chat_help}
                icon={<MessageSquare className="h-4 w-4" />}
              />
              <SettingsToggle
                id="toggle-profanity-filter"
                checked={profanityFilterEnabled}
                disabled={loading}
                onChange={(checked) => {
                  setProfanityFilterEnabled(checked);
                  void applyPatch({ profanity_filter_enabled: checked }, t.saved, () =>
                    setProfanityFilterEnabled(!checked)
                  );
                }}
                label={t.profanity_filter_label}
                help={t.profanity_filter_help}
                icon={<ShieldAlert className="h-4 w-4" />}
              />
            </div>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] border border-zinc-200 bg-white/80 px-4 py-3 shadow-sm backdrop-blur dark:border-zinc-800 dark:bg-zinc-900/80">
            <p className="max-w-lg text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.settings_quick_tip}
            </p>
            <button
              id="save-settings-btn"
              type="submit"
              disabled={loading || !name.trim() || !dirty}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
            >
              <Save className="h-4 w-4" />
              <span>{t.save_configs}</span>
            </button>
          </div>
        </form>

        <aside className="space-y-5">
          <section className="rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-xs font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              {t.settings_summary}
            </h2>
            <dl className="mt-3 space-y-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <dt className="text-[11px] font-medium leading-snug text-zinc-500 dark:text-zinc-400">
                  {t.max_members_label}
                </dt>
                <dd className="text-end text-[11px] font-extrabold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {parsedMaxMembers > 0 ? parsedMaxMembers : t.unlimited}
                </dd>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <dt className="text-[11px] font-medium leading-snug text-zinc-500 dark:text-zinc-400">
                  {t.settings_members}
                </dt>
                <dd className="text-end text-[11px] font-extrabold tabular-nums text-zinc-900 dark:text-zinc-100">
                  {currentMemberCount}
                </dd>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <dt className="text-[11px] font-medium leading-snug text-zinc-500 dark:text-zinc-400">
                  {t.settings_events_role}
                </dt>
                <dd className="max-w-[150px] text-end text-[11px] font-extrabold leading-snug text-zinc-900 dark:text-zinc-100">
                  {membersCanCreateEvents
                    ? t.member_role
                    : `${t.owner} / ${t.admin_role}`}
                </dd>
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <dt className="text-[11px] font-medium leading-snug text-zinc-500 dark:text-zinc-400">
                  {t.settings_chat_label}
                </dt>
                <dd className="text-end text-[11px] font-extrabold text-zinc-900 dark:text-zinc-100">
                  {chatEnabled ? t.notifications_on : t.notifications_off}
                </dd>
              </div>
            </dl>
          </section>

          <CalendarFeedCard />

          <section className="space-y-3 rounded-[26px] border border-zinc-200 bg-white p-5 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
              <Key className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
                {t.settings_invite}
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                {t.settings_invite_desc}
              </p>
            </div>
            <div className="rounded-2xl border border-dashed border-zinc-300 bg-zinc-50 py-3 font-mono text-2xl font-extrabold tracking-widest text-zinc-900 tabular-nums dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100">
              {currentClassroom.invite_code}
            </div>
            <button
              type="button"
              onClick={handleCopyCode}
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border border-zinc-300 bg-white px-3 py-2 text-xs font-bold text-zinc-800 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>{copied ? t.copied : t.copy_code}</span>
            </button>
            <button
              id="regenerate-invite-code-btn"
              type="button"
              disabled={loading}
              onClick={() =>
                setConfirmState({
                  title: t.regenerate_invite_title,
                  message: t.regenerate_invite_confirm,
                  confirmLabel: t.regenerate_invite_action,
                  onConfirm: async () => {
                    setLoading(true);
                    try {
                      const updated = await apiClient.regenerateInviteCode(currentClassroom.id);
                      selectClassroom(updated);
                      await refreshClassrooms();
                      setMessage(t.invite_code_regenerated);
                    } catch (err) {
                      setNotice({
                        variant: "error",
                        title: t.save_settings_failed,
                        message: getLocalizedApiError(err, lang, t.error_generic),
                      });
                    } finally {
                      setLoading(false);
                    }
                  },
                })
              }
              className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border border-zinc-300 bg-white px-3 py-2 text-xs font-bold text-zinc-800 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t.regenerate_invite_action}</span>
            </button>
            <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.entering_code_desc}
            </p>
          </section>

          <section className="space-y-3 rounded-[26px] border border-red-200 bg-red-50/60 p-5 dark:border-red-900/60 dark:bg-red-950/20">
            <div className="flex items-center gap-2 text-xs font-extrabold text-red-700 dark:text-red-400">
              <Trash2 className="h-4 w-4 shrink-0" />
              <span>{t.danger_zone}</span>
            </div>
            <p className="text-[11px] leading-relaxed text-red-700/90 dark:text-red-300">
              {t.danger_desc}
            </p>
            <button
              id="delete-classroom-btn"
              type="button"
              onClick={handleDelete}
              disabled={loading}
              className="min-h-11 w-full rounded-full bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-red-600/20 transition-colors hover:bg-red-700 disabled:opacity-40 cursor-pointer focus:outline-none"
            >
              {t.terminate_btn}
            </button>
          </section>
        </aside>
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
