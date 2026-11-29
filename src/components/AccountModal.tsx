import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  UserRound,
  X,
} from "lucide-react";
import { Avatar } from "./Avatar.tsx";
import { AvatarCropModal } from "./AvatarCropModal.tsx";
import { apiClient, ApiError } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import type { User } from "../types.ts";

interface AccountModalProps {
  open: boolean;
  user: User;
  onClose: () => void;
}

type Status = { kind: "success" | "error"; text: string } | null;

const MAX_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024;

const fieldClass =
  "block w-full rounded-xl border border-zinc-200/90 bg-white/80 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 shadow-sm outline-none transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300 dark:focus:ring-white/10";

const sectionClass =
  "rounded-3xl border border-zinc-200/80 bg-white/60 p-4 shadow-sm backdrop-blur-sm dark:border-zinc-700/70 dark:bg-zinc-800/40";

export const AccountModal: React.FC<AccountModalProps> = ({ open, user, onClose }) => {
  const { refreshUser, refreshClassrooms } = useAuth();
  const { lang, t } = useThemeLanguage();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [username, setUsername] = useState(user.username);
  const [usernamePassword, setUsernamePassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [usernameBusy, setUsernameBusy] = useState(false);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    if (!open) return;
    setUsername(user.username);
    setUsernamePassword("");
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPreviewUrl(null);
    setCropFile(null);
    setStatus(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !cropFile) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose, cropFile]);

  if (!open) return null;

  const showError = (err: unknown, fallback: string) => {
    setStatus({ kind: "error", text: getLocalizedApiError(err, lang, fallback) });
  };

  const handleAvatarFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!/^image\/(png|jpeg)$/i.test(file.type) || file.size > MAX_SOURCE_IMAGE_BYTES) {
      setStatus({ kind: "error", text: t.choose_image_error });
      return;
    }

    setStatus(null);
    setCropFile(file);
  };

  const handleCropSave = async (dataUrl: string) => {
    setCropFile(null);
    setPreviewUrl(dataUrl);
    setAvatarBusy(true);
    setStatus(null);
    try {
      await apiClient.uploadAvatar(dataUrl);
      await refreshUser();
      setStatus({ kind: "success", text: t.avatar_updated });
    } catch (err) {
      setPreviewUrl(null);
      showError(err, t.choose_image_error);
    } finally {
      setAvatarBusy(false);
    }
  };

  const handleUsernameSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!usernamePassword) {
      setStatus({ kind: "error", text: t.current_password_required });
      return;
    }
    setStatus(null);
    setUsernameBusy(true);
    try {
      const updated = await apiClient.updateProfile(username.trim(), usernamePassword);
      setUsername(updated.username);
      await refreshUser();
      await refreshClassrooms();
      setUsernamePassword("");
      setStatus({ kind: "success", text: t.username_updated });
    } catch (err) {
      showError(
        err,
        lang === "ru" ? "Не удалось изменить имя пользователя." : "Failed to update username."
      );
    } finally {
      setUsernameBusy(false);
    }
  };

  const handlePasswordSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirmPassword) {
      setStatus({ kind: "error", text: t.password_mismatch });
      return;
    }
    if (!currentPassword) {
      setStatus({ kind: "error", text: t.current_password_required });
      return;
    }
    setStatus(null);
    setPasswordBusy(true);
    try {
      await apiClient.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setStatus({ kind: "success", text: t.password_updated });
    } catch (err) {
      if (err instanceof ApiError && err.code === "SAME_PASSWORD") {
        setStatus({
          kind: "error",
          text:
            lang === "ru"
              ? "Новый пароль совпадает с текущим."
              : "The new password matches the current one.",
        });
      } else {
        showError(err, lang === "ru" ? "Не удалось изменить пароль." : "Failed to change password.");
      }
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <>
      <div
        id="account-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-modal-title"
        className="fixed inset-0 z-[90] flex items-center justify-center bg-zinc-950/45 p-3 backdrop-blur-md sm:p-6"
        onClick={onClose}
      >
        <div
          onClick={(event) => event.stopPropagation()}
          className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[30px] border border-white/70 bg-white/85 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85 sm:rounded-[34px]"
        >
          <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-zinc-200/70 bg-white/70 px-5 py-4 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-900/70 sm:px-6">
            <div>
              <h2
                id="account-modal-title"
                className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
              >
                <UserRound className="h-5 w-5" />
                {t.account_title}
              </h2>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{t.account_desc}</p>
            </div>
            <button
              id="account-modal-close"
              type="button"
              onClick={onClose}
              className="rounded-full p-2 text-zinc-400 transition-colors hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-zinc-100"
              aria-label={t.close}
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="space-y-4 p-4 sm:space-y-5 sm:p-5">
            {status && (
              <div
                id="account-status"
                className={`flex items-start gap-2 rounded-2xl border px-3.5 py-3 text-xs font-semibold shadow-sm ${
                  status.kind === "success"
                    ? "border-emerald-600/30 bg-emerald-50/80 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                    : "border-red-600/30 bg-red-50/80 text-red-800 dark:bg-red-950/40 dark:text-red-300"
                }`}
              >
                {status.kind === "success" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{status.text}</span>
              </div>
            )}

            <div className={`${sectionClass} flex flex-col gap-4 sm:flex-row sm:items-center`}>
              <Avatar
                username={user.username}
                url={previewUrl || user.avatar_url}
                size="lg"
                className="mx-auto rounded-full sm:mx-0"
              />
              <div className="min-w-0 flex-1 text-center sm:text-left">
                <p className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                  {t.profile_photo}
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.avatar_hint}
                </p>
                <button
                  id="account-avatar-btn"
                  type="button"
                  disabled={avatarBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                >
                  {avatarBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Camera className="h-3.5 w-3.5" />
                  )}
                  {avatarBusy ? t.saving : t.change_photo}
                </button>
                <input
                  ref={fileInputRef}
                  id="account-avatar-input"
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={handleAvatarFile}
                />
              </div>
            </div>

            <form onSubmit={handleUsernameSubmit} className={`${sectionClass} space-y-3`}>
              <div className="flex items-center gap-2 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                <UserRound className="h-4 w-4" />
                {t.username_label}
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.username_help}
              </p>
              <input
                id="account-username-input"
                type="text"
                required
                minLength={3}
                maxLength={50}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                className={fieldClass}
              />
              <input
                id="account-username-password"
                type="password"
                required
                autoComplete="current-password"
                placeholder={t.current_password}
                value={usernamePassword}
                onChange={(event) => setUsernamePassword(event.target.value)}
                className={fieldClass}
              />
              <button
                id="account-save-username"
                type="submit"
                disabled={usernameBusy || username.trim() === user.username}
                className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {usernameBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {usernameBusy ? t.saving : t.change_username}
              </button>
            </form>

            <form onSubmit={handlePasswordSubmit} className={`${sectionClass} space-y-3`}>
              <div className="flex items-center gap-2 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                <LockKeyhole className="h-4 w-4" />
                {t.change_password}
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.account_security_note}
              </p>
              <input
                id="account-current-password"
                type="password"
                required
                autoComplete="current-password"
                placeholder={t.current_password}
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                className={fieldClass}
              />
              <input
                id="account-new-password"
                type="password"
                required
                minLength={6}
                maxLength={128}
                autoComplete="new-password"
                placeholder={`${t.new_password} · ${t.new_password_hint}`}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className={fieldClass}
              />
              <input
                id="account-confirm-password"
                type="password"
                required
                minLength={6}
                maxLength={128}
                autoComplete="new-password"
                placeholder={t.confirm_new_password}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className={fieldClass}
              />
              <button
                id="account-save-password"
                type="submit"
                disabled={passwordBusy || !currentPassword || !newPassword || !confirmPassword}
                className="inline-flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {passwordBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {passwordBusy ? t.saving : t.change_password}
              </button>
            </form>
          </div>
        </div>
      </div>

      <AvatarCropModal
        file={cropFile}
        busy={avatarBusy}
        onCancel={() => setCropFile(null)}
        onSave={handleCropSave}
      />
    </>
  );
};
