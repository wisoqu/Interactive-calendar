import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, Camera, CheckCircle2, Loader2, LockKeyhole, UserRound, X } from "lucide-react";
import { Avatar } from "./Avatar.tsx";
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
const AVATAR_SIZE = 256;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("IMAGE_LOAD_FAILED"));
    image.src = src;
  });
}

async function fileToAvatarDataUrl(file: File): Promise<string> {
  if (!/^image\/(png|jpeg)$/i.test(file.type) || file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error("INVALID_IMAGE_FILE");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_SIZE;
    canvas.height = AVATAR_SIZE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("CANVAS_UNAVAILABLE");

    // Centre-crop to a square so portraits are not stretched.
    const sourceSize = Math.min(image.naturalWidth, image.naturalHeight);
    const sourceX = Math.max(0, (image.naturalWidth - sourceSize) / 2);
    const sourceY = Math.max(0, (image.naturalHeight - sourceSize) / 2);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, AVATAR_SIZE, AVATAR_SIZE);
    context.drawImage(
      image,
      sourceX,
      sourceY,
      sourceSize,
      sourceSize,
      0,
      0,
      AVATAR_SIZE,
      AVATAR_SIZE
    );
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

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
  const [status, setStatus] = useState<Status>(null);

  useEffect(() => {
    if (!open) return;
    setUsername(user.username);
    setUsernamePassword("");
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPreviewUrl(null);
    setStatus(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const showError = (err: unknown, fallback: string) => {
    setStatus({
      kind: "error",
      text: getLocalizedApiError(err, lang, fallback),
    });
  };

  const handleAvatarFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setStatus(null);
    setAvatarBusy(true);
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      setPreviewUrl(dataUrl);
      await apiClient.uploadAvatar(dataUrl);
      await refreshUser();
      setStatus({ kind: "success", text: t.avatar_updated });
    } catch (err) {
      if (err instanceof Error && err.message === "INVALID_IMAGE_FILE") {
        setStatus({ kind: "error", text: t.choose_image_error });
      } else {
        showError(err, t.choose_image_error);
      }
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
        setStatus({ kind: "error", text: lang === "ru" ? "Новый пароль совпадает с текущим." : "The new password matches the current one." });
      } else {
        showError(
          err,
          lang === "ru" ? "Не удалось изменить пароль." : "Failed to change password."
        );
      }
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <div
      id="account-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto border-2 border-zinc-900 bg-white shadow-[8px_8px_0px_0px_rgba(24,24,27,1)] dark:border-zinc-700 dark:bg-zinc-900 dark:shadow-none"
      >
        <div className="flex items-start justify-between gap-4 border-b border-zinc-200 p-5 dark:border-zinc-800">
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
            className="text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-6 p-5">
          {status && (
            <div
              id="account-status"
              className={`flex items-start gap-2 border-2 p-3 text-xs font-semibold ${
                status.kind === "success"
                  ? "border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : "border-red-600 bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300"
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

          <div className="flex flex-col gap-4 border-2 border-zinc-200 p-4 dark:border-zinc-800 sm:flex-row sm:items-center">
            <Avatar
              username={user.username}
              url={previewUrl || user.avatar_url}
              size="lg"
              className="mx-auto sm:mx-0"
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
                className="mt-3 inline-flex items-center gap-1.5 bg-zinc-900 px-3 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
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

          <form onSubmit={handleUsernameSubmit} className="space-y-3 border-2 border-zinc-200 p-4 dark:border-zinc-800">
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
              className="block w-full border-2 border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
            />
            <input
              id="account-username-password"
              type="password"
              required
              autoComplete="current-password"
              placeholder={t.current_password}
              value={usernamePassword}
              onChange={(event) => setUsernamePassword(event.target.value)}
              className="block w-full border-2 border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
            />
            <button
              id="account-save-username"
              type="submit"
              disabled={usernameBusy || username.trim() === user.username}
              className="inline-flex items-center gap-2 bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {usernameBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {usernameBusy ? t.saving : t.change_username}
            </button>
          </form>

          <form onSubmit={handlePasswordSubmit} className="space-y-3 border-2 border-zinc-200 p-4 dark:border-zinc-800">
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
              className="block w-full border-2 border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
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
              className="block w-full border-2 border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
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
              className="block w-full border-2 border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
            />
            <button
              id="account-save-password"
              type="submit"
              disabled={passwordBusy || !currentPassword || !newPassword || !confirmPassword}
              className="inline-flex items-center gap-2 bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {passwordBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {passwordBusy ? t.saving : t.change_password}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
