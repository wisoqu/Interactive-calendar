import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bell,
  BellRing,
  Cake,
  Camera,
  CheckCircle2,
  Loader2,
  LockKeyhole,
  LogOut,
  Mail,
  NotepadText,
  Send,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { Avatar } from "./Avatar.tsx";
import { AvatarCropModal } from "./AvatarCropModal.tsx";
import { ConfirmModal, type ConfirmModalState } from "./ConfirmModal.tsx";
import { apiClient, ApiError } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { LanguagePickerButton } from "./LanguagePicker.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import type { User } from "../types.ts";
import { displayNameOf } from "../utils/displayName.ts";
import { isValidTelegramUsername, stripTelegramAt } from "../utils/telegram.ts";
import { KeyDatesEditor } from "./profile/KeyDatesEditor.tsx";
import { EmailVerifyPanel } from "./EmailVerifyPanel.tsx";
import {
  disablePush,
  enablePush,
  isPushSubscribed,
  pushPermission,
  pushSupported,
} from "../utils/push.ts";

interface AccountModalProps {
  open: boolean;
  user: User;
  onClose: () => void;
}

type Status = { kind: "success" | "error"; text: string } | null;

const MAX_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024;

const fieldBaseClass =
  "block w-full rounded-xl border bg-white/80 px-3 py-2.5 text-sm font-medium text-zinc-900 placeholder-zinc-400 shadow-sm outline-none transition focus:ring-2 dark:bg-zinc-800/80 dark:text-zinc-100";

const fieldClass = `${fieldBaseClass} border-zinc-200/90 focus:border-zinc-900 focus:ring-zinc-900/10 dark:border-zinc-700 dark:focus:border-zinc-300 dark:focus:ring-white/10`;

const fieldErrorClass = `${fieldBaseClass} border-red-500 focus:border-red-600 focus:ring-red-500/15 dark:border-red-500 dark:focus:border-red-400 dark:focus:ring-red-400/15`;

const errorTextClass =
  "flex items-start gap-1.5 text-[11px] font-semibold leading-relaxed text-red-700 dark:text-red-400";

const sectionClass =
  "rounded-3xl border border-zinc-200/80 bg-white/60 p-4 shadow-sm backdrop-blur-sm dark:border-zinc-700/70 dark:bg-zinc-800/40";

export const AccountModal: React.FC<AccountModalProps> = ({ open, user, onClose }) => {
  const { refreshUser, refreshClassrooms, logout } = useAuth();
  const { lang, t } = useThemeLanguage();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [displayName, setDisplayName] = useState(displayNameOf(user));
  const [username, setUsername] = useState(user.username);
  const [email, setEmail] = useState(user.email || "");
  const [bio, setBio] = useState(user.bio || "");
  const [birthDate, setBirthDate] = useState(user.birth_date || "");
  const [birthdayVisible, setBirthdayVisible] = useState(user.birthday_visible !== false);
  const [allowGroupAdd, setAllowGroupAdd] = useState(user.allow_group_add !== false);
  const [telegramUsername, setTelegramUsername] = useState(user.telegram_username || "");
  const [telegramError, setTelegramError] = useState<string | undefined>(undefined);
  // "Is this address free?" answered by the server while the field is typed.
  const [emailCheck, setEmailCheck] = useState<"idle" | "checking" | "free" | "taken">("idle");
  const [emailNotice, setEmailNotice] = useState<string | undefined>(undefined);
  const [pendingClose, setPendingClose] = useState(false);
  const [usernamePassword, setUsernamePassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileErrors, setProfileErrors] = useState<{
    displayName?: string;
    username?: string;
    email?: string;
    password?: string;
  }>({});
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cropFile, setCropFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [pushState, setPushState] = useState<
    "checking" | "enabled" | "disabled" | "denied" | "unsupported"
  >("checking");
  const [pushBusy, setPushBusy] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  const cleanTelegram = stripTelegramAt(telegramUsername);
  const cleanEmail = email.trim().toLowerCase();
  const savedEmail = (user.email || "").toLowerCase();
  const pendingEmail = (user.pending_email || "").toLowerCase();
  // An address that is already waiting for its code is not a pending edit: it has
  // its own panel with confirm / resend / cancel, and re-saving it would only
  // ask for the password again.
  const emailEdited = cleanEmail !== savedEmail && cleanEmail !== pendingEmail;
  const isProfileDirty =
    username.trim() !== user.username ||
    displayName.trim().replace(/\s+/g, " ") !== displayNameOf(user) ||
    bio.trim() !== (user.bio || "") ||
    birthDate !== (user.birth_date || "") ||
    birthdayVisible !== (user.birthday_visible !== false) ||
    allowGroupAdd !== (user.allow_group_add !== false) ||
    cleanTelegram !== (user.telegram_username || "") ||
    emailEdited;

  const requestClose = () => {
    if (isProfileDirty) {
      setPendingClose(true);
      return;
    }
    onClose();
  };

  useEffect(() => {
    if (!open) {
      // Drop the cropped preview (a base64 data URL) while the dialog is closed
      // instead of retaining it for the lifetime of the app.
      setPreviewUrl(null);
      setCropFile(null);
      setProfileErrors({});
      setEmailCheck("idle");
      setEmailNotice(undefined);
      setDeletePassword("");
      setDeleteError(null);
      setDeleteBusy(false);
      setDeleteConfirmOpen(false);
      return;
    }
    setDisplayName(displayNameOf(user));
    setUsername(user.username);
    setEmail(user.email || "");
    setBio(user.bio || "");
    setBirthDate(user.birth_date || "");
    setBirthdayVisible(user.birthday_visible !== false);
    setAllowGroupAdd(user.allow_group_add !== false);
    setTelegramUsername(user.telegram_username || "");
    setTelegramError(undefined);
    setEmailCheck("idle");
    setEmailNotice(undefined);
    setPendingClose(false);
    setUsernamePassword("");
    setProfileErrors({});
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPreviewUrl(null);
    setCropFile(null);
    setStatus(null);
    setDeletePassword("");
    setDeleteError(null);
    setDeleteBusy(false);
    setDeleteConfirmOpen(false);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    let active = true;
    setPushState("checking");
    if (!pushSupported()) {
      setPushState("unsupported");
      return;
    }
    if (pushPermission() === "denied") {
      setPushState("denied");
      return;
    }
    isPushSubscribed()
      .then((subscribed) => {
        if (active) setPushState(subscribed ? "enabled" : "disabled");
      })
      .catch(() => {
        if (active) setPushState("disabled");
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || cropFile || deleteConfirmOpen) return;
      if (pendingClose) {
        setPendingClose(false);
        return;
      }
      requestClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose, cropFile, pendingClose, isProfileDirty, deleteConfirmOpen]);

  // Ask the server about the address a moment after typing stops. Only a value
  // that is actually different from the saved / pending one is worth a request.
  useEffect(() => {
    if (!open) return;
    const candidate = email.trim().toLowerCase();
    const savedEmail = (user.email || "").toLowerCase();
    const pendingEmail = (user.pending_email || "").toLowerCase();
    if (
      !candidate ||
      candidate === savedEmail ||
      candidate === pendingEmail ||
      candidate.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)
    ) {
      setEmailCheck("idle");
      return;
    }
    setEmailCheck("checking");
    let active = true;
    const timer = window.setTimeout(() => {
      apiClient
        .checkEmailAvailability(candidate)
        .then((result) => {
          if (active) setEmailCheck(result.available ? "free" : "taken");
        })
        .catch(() => {
          // A failed check must not block saving: the server re-validates anyway.
          if (active) setEmailCheck("idle");
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [email, open, user.email, user.pending_email]);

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

  const cleanDisplayName = displayName.trim().replace(/\s+/g, " ");
  const cleanUsername = username.trim();
  const cleanBio = bio.trim();
  const usernameChanged = cleanUsername !== user.username;
  const displayNameChanged = cleanDisplayName !== displayNameOf(user);
  const bioChanged = cleanBio !== (user.bio || "");
  const birthDateChanged = birthDate !== (user.birth_date || "");
  const birthdayVisibleChanged = birthdayVisible !== (user.birthday_visible !== false);
  const allowGroupAddChanged = allowGroupAdd !== (user.allow_group_add !== false);
  const telegramChanged = cleanTelegram !== (user.telegram_username || "");
  const emailChanged = emailEdited;

  const validateProfile = () => {
    const next: {
      displayName?: string;
      username?: string;
      email?: string;
      password?: string;
    } = {};
    if (cleanDisplayName.length < 3) {
      next.displayName = t.display_name_too_short;
    } else if (cleanDisplayName.length > 50) {
      next.displayName = t.display_name_too_long;
    } else if (/[\x00-\x1F\x7F]/.test(cleanDisplayName)) {
      next.displayName = t.display_name_invalid_format;
    }

    if (cleanUsername.length < 3) {
      next.username = t.username_too_short;
    } else if (cleanUsername.length > 50) {
      next.username = t.username_too_long;
    } else if (/[\x00-\x1F\x7F]/.test(cleanUsername) || /\s{2,}/.test(cleanUsername)) {
      next.username = t.username_invalid_format;
    }

    if (cleanEmail && (cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail))) {
      next.email = t.email_invalid;
    }

    // The email is the password-recovery address, so the server asks for the
    // current password for either identity change; mirror that in the form.
    if ((usernameChanged || emailChanged) && !usernamePassword) {
      next.password = t.current_password_required;
    }
    if (cleanBio.length > 600) {
      next.displayName = t.bio_help;
    }
    return next;
  };

  const saveProfile = async (): Promise<boolean> => {
    if (telegramUsername.trim() && !isValidTelegramUsername(telegramUsername)) {
      setTelegramError(t.telegram_invalid);
      setStatus({ kind: "error", text: t.telegram_invalid });
      document.getElementById("account-telegram-input")?.focus();
      return false;
    }
    setTelegramError(undefined);
    const nextErrors = validateProfile();
    setProfileErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setStatus(null);
      return false;
    }
    if (!isProfileDirty) return true;

    setStatus(null);
    setProfileBusy(true);
    try {
      const updated = await apiClient.updateProfile({
        ...(displayNameChanged ? { display_name: cleanDisplayName } : {}),
        ...(usernameChanged ? { username: cleanUsername, current_password: usernamePassword } : {}),
        ...(emailChanged
          ? { email: cleanEmail || null, current_password: usernamePassword }
          : {}),
        ...(bioChanged ? { bio: cleanBio || null } : {}),
        ...(birthDateChanged ? { birth_date: birthDate || null } : {}),
        ...(birthdayVisibleChanged ? { birthday_visible: birthdayVisible } : {}),
        ...(allowGroupAddChanged ? { allow_group_add: allowGroupAdd } : {}),
        ...(telegramChanged ? { telegram_username: cleanTelegram || null } : {}),
      });
      setDisplayName(displayNameOf(updated));
      setUsername(updated.username);
      setEmail(updated.email || "");
      setBirthdayVisible(updated.birthday_visible !== false);
      setAllowGroupAdd(updated.allow_group_add !== false);
      setTelegramUsername(updated.telegram_username || "");
      await refreshUser();
      await refreshClassrooms();
      setUsernamePassword("");
      setProfileErrors({});
      setEmailNotice(undefined);
      // The new address is not saved yet: it waits for the code from the letter,
      // and the panel right below explains exactly that.
      setStatus({
        kind: "success",
        text: updated.pending_email
          ? t.email_pending_banner.replace("{email}", updated.pending_email)
          : t.profile_updated,
      });
      return true;
    } catch (err) {
      let fieldError: string | undefined;
      let target: "displayName" | "username" | "email" | "password" | null = null;
      if (err instanceof ApiError) {
        if (err.code === "INVALID_DISPLAY_NAME") {
          target = "displayName";
          fieldError = t.display_name_too_short;
        } else if (err.code === "INVALID_USERNAME" || err.code === "USERNAME_TAKEN") {
          target = "username";
          fieldError = getLocalizedApiError(err, lang, t.error_generic);
        } else if (err.code === "INVALID_EMAIL" || err.code === "EMAIL_TAKEN") {
          target = "email";
          fieldError =
            err.code === "EMAIL_TAKEN"
              ? t.email_taken
              : getLocalizedApiError(err, lang, t.email_invalid);
        } else if (err.code === "INVALID_CURRENT_PASSWORD") {
          target = "password";
          fieldError = getLocalizedApiError(err, lang, t.current_password_required);
        } else if (err.code === "INVALID_TELEGRAM_USERNAME") {
          setTelegramError(t.telegram_invalid);
          setStatus({ kind: "error", text: t.telegram_invalid });
          document.getElementById("account-telegram-input")?.focus();
          return false;
        }
      }
      if (target && fieldError) {
        setProfileErrors((current) => ({ ...current, [target]: fieldError }));
        setStatus(null);
      } else {
        showError(err, t.error_generic);
      }
      return false;
    } finally {
      setProfileBusy(false);
    }
  };

  const handleProfileSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void saveProfile();
  };

  const liveProfileErrors = validateProfile();
  const shownDisplayError = profileErrors.displayName ?? liveProfileErrors.displayName;
  const shownUsernameError = profileErrors.username ?? liveProfileErrors.username;
  const shownEmailError = profileErrors.email ?? liveProfileErrors.email;
  const shownPasswordError = profileErrors.password ?? liveProfileErrors.password;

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
          text: getLocalizedApiError(err, lang, t.error_generic),
        });
      } else {
        showError(err, t.error_generic);
      }
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleTogglePush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setStatus(null);
    try {
      if (pushState === "enabled") {
        await disablePush();
        setPushState("disabled");
        setStatus({ kind: "success", text: t.notifications_disabled });
      } else {
        const result = await enablePush();
        if (result === "enabled") {
          setPushState("enabled");
          setStatus({ kind: "success", text: t.notifications_enabled });
        } else if (result === "denied") {
          setPushState("denied");
          setStatus({ kind: "error", text: t.notifications_denied });
        } else if (result === "unsupported") {
          setPushState("unsupported");
          setStatus({ kind: "error", text: t.notifications_unsupported });
        } else {
          setStatus({ kind: "error", text: t.error_generic });
        }
      }
    } catch (err) {
      showError(err, t.error_generic);
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    if (pushBusy) return;
    setPushBusy(true);
    setStatus(null);
    try {
      const result = await apiClient.testPush();
      setStatus({
        kind: "success",
        text: result.sent > 0 ? t.notifications_test_sent : t.notifications_test_no_devices,
      });
    } catch (err) {
      showError(err, t.error_generic);
    } finally {
      setPushBusy(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (!deletePassword) {
      setDeleteError(t.delete_account_password);
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await apiClient.deleteAccount(deletePassword);
      setDeletePassword("");
      onClose();
      await logout();
    } catch (err) {
      setDeleteError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setDeleteBusy(false);
    }
  };

  const deleteConfirmState: ConfirmModalState | null = deleteConfirmOpen
    ? {
        title: t.delete_account_confirm_title,
        message: t.delete_account_confirm_desc,
        confirmLabel: t.delete_account_confirm,
        onConfirm: handleDeleteAccount,
      }
    : null;

  return (
    <>
      <div
        id="account-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-modal-title"
        className="fixed inset-0 z-[90] flex items-center justify-center bg-zinc-950/40 p-0 backdrop-blur-xl sm:p-4"
        onClick={requestClose}
      >
        <div
          onClick={(event) => event.stopPropagation()}
          className="my-auto h-[100dvh] w-full max-w-3xl overflow-y-auto rounded-none border border-white/70 bg-white/90 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/90 sm:h-[calc(100dvh-2rem)] sm:rounded-[28px]"
        >
          <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-zinc-200/70 bg-white/70 px-5 pb-4 pt-[calc(1rem+env(safe-area-inset-top))] backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-900/70 sm:px-6 sm:pt-4">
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
              onClick={requestClose}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-zinc-100"
              aria-label={t.close}
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mx-auto w-full max-w-3xl space-y-4 p-4 pb-10 sm:space-y-5 sm:p-6">
            {status && (
              <div
                id="account-status"
                role={status.kind === "error" ? "alert" : "status"}
                aria-live={status.kind === "error" ? "assertive" : "polite"}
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
                username={displayNameOf(user)}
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
                  className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-zinc-900 px-3.5 py-2 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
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

            <div className={`${sectionClass} space-y-3`}>
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
                  {pushState === "enabled" ? (
                    <BellRing className="h-4 w-4" />
                  ) : (
                    <Bell className="h-4 w-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                    {t.notifications_title}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.notifications_desc}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-extrabold ${
                    pushState === "enabled"
                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                      : pushState === "denied"
                      ? "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300"
                      : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                  }`}
                >
                  {pushState === "enabled"
                    ? t.notifications_on
                    : pushState === "denied"
                    ? t.notifications_denied_short
                    : pushState === "unsupported"
                    ? t.notifications_unsupported_short
                    : t.notifications_off}
                </span>
              </div>

              <div className="rounded-xl bg-zinc-50 px-3 py-2 text-[10px] leading-relaxed text-zinc-500 dark:bg-zinc-800/60 dark:text-zinc-400">
                {t.notifications_sound_hint}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  id="account-push-toggle"
                  type="button"
                  disabled={pushBusy || pushState === "unsupported" || pushState === "denied"}
                  onClick={handleTogglePush}
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                    pushState === "enabled"
                      ? "border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                      : "bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  }`}
                >
                  {pushBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Bell className="h-3.5 w-3.5" />
                  )}
                  {pushState === "enabled"
                    ? t.notifications_disable
                    : t.notifications_enable}
                </button>
                {pushState === "enabled" && (
                  <button
                    id="account-push-test"
                    type="button"
                    disabled={pushBusy}
                    onClick={handleTestPush}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  >
                    {t.notifications_test}
                  </button>
                )}
              </div>
              {pushState === "denied" && (
                <p className="text-[10px] leading-relaxed text-red-600 dark:text-red-400">
                  {t.notifications_denied_help}
                </p>
              )}
            </div>

            <form onSubmit={handleProfileSubmit} noValidate className={`${sectionClass} space-y-4`}>
              <div className="flex items-center gap-2 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                <UserRound className="h-4 w-4" />
                {t.profile_details_title}
              </div>
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.profile_details_desc}
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-bio-input"
                  className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  <NotepadText className="h-3.5 w-3.5" />
                  {t.bio_label}
                </label>
                <textarea
                  id="account-bio-input"
                  rows={4}
                  maxLength={600}
                  value={bio}
                  onChange={(event) => setBio(event.target.value)}
                  placeholder={t.bio_placeholder}
                  className={`${fieldClass} resize-y`}
                />
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {t.bio_help}
                  </p>
                  <span className="shrink-0 text-[10px] tabular-nums text-zinc-400">
                    {bio.length}/600
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-telegram-input"
                  className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  <Send className="h-3.5 w-3.5" />
                  {t.telegram_label}
                </label>
                <div className="relative">
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3.5 text-sm font-bold text-zinc-400 dark:text-zinc-500"
                  >
                    @
                  </span>
                  <input
                    id="account-telegram-input"
                    type="text"
                    maxLength={32}
                    inputMode="text"
                    autoComplete="username"
                    placeholder="username"
                    value={telegramUsername}
                    aria-invalid={Boolean(telegramError)}
                    aria-describedby="account-telegram-help"
                    onChange={(event) => {
                      setTelegramUsername(stripTelegramAt(event.target.value));
                      if (telegramError) setTelegramError(undefined);
                      if (status?.kind === "error" && status.text === t.telegram_invalid) {
                        setStatus(null);
                      }
                    }}
                    onBlur={() => {
                      if (telegramUsername.trim() && !isValidTelegramUsername(telegramUsername)) {
                        setTelegramError(t.telegram_invalid);
                        setStatus({ kind: "error", text: t.telegram_invalid });
                      }
                    }}
                    className={`${telegramError ? fieldErrorClass : fieldClass} pl-8`}
                  />
                </div>
                <p
                  id="account-telegram-help"
                  role={telegramError ? "alert" : undefined}
                  className={telegramError ? errorTextClass : "text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400"}
                >
                  {telegramError ? (
                    <>
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{telegramError}</span>
                    </>
                  ) : (
                    t.telegram_help
                  )}
                </p>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-birth-date-input"
                  className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  <Cake className="h-3.5 w-3.5" />
                  {t.birth_date_label}
                </label>
                <input
                  id="account-birth-date-input"
                  type="date"
                  min="1900-01-01"
                  max={new Date().toISOString().slice(0, 10)}
                  value={birthDate}
                  onChange={(event) => setBirthDate(event.target.value)}
                  className={fieldClass}
                />
                <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.birth_date_help}
                </p>
                <label
                  htmlFor="account-birthday-visible"
                  className="mt-2 flex cursor-pointer items-start gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-700/70 dark:bg-zinc-800/40"
                >
                  <input
                    id="account-birthday-visible"
                    type="checkbox"
                    checked={birthdayVisible}
                    onChange={(event) => setBirthdayVisible(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-rose-600"
                  />
                  <span>
                    <span className="block text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                      {t.birthday_visible_label}
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {t.birthday_visible_help}
                    </span>
                  </span>
                </label>
                <label
                  htmlFor="account-allow-group-add"
                  className="mt-2 flex cursor-pointer items-start gap-3 rounded-2xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-700/70 dark:bg-zinc-800/40"
                >
                  <input
                    id="account-allow-group-add"
                    type="checkbox"
                    checked={allowGroupAdd}
                    onChange={(event) => setAllowGroupAdd(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-zinc-900 dark:accent-zinc-100"
                  />
                  <span>
                    <span className="block text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                      {t.allow_group_add_label}
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {t.allow_group_add_help}
                    </span>
                  </span>
                </label>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-display-name-input"
                  className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  {t.display_name_label}
                </label>
                <input
                  id="account-display-name-input"
                  type="text"
                  maxLength={50}
                  autoComplete="nickname"
                  value={displayName}
                  aria-invalid={Boolean(shownDisplayError)}
                  aria-describedby={
                    shownDisplayError
                      ? "account-display-name-help account-display-name-error"
                      : "account-display-name-help"
                  }
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                    setProfileErrors((current) => ({ ...current, displayName: undefined }));
                  }}
                  className={shownDisplayError ? fieldErrorClass : fieldClass}
                />
                <p
                  id="account-display-name-help"
                  className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400"
                >
                  {t.display_name_help}
                </p>
                {shownDisplayError && (
                  <p id="account-display-name-error" role="alert" className={errorTextClass}>
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{shownDisplayError}</span>
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-username-input"
                  className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  {t.username_label}
                </label>
                <input
                  id="account-username-input"
                  type="text"
                  maxLength={50}
                  autoComplete="username"
                  value={username}
                  aria-invalid={Boolean(shownUsernameError)}
                  aria-describedby={
                    shownUsernameError
                      ? "account-username-help account-username-error"
                      : "account-username-help"
                  }
                  onChange={(event) => {
                    setUsername(event.target.value);
                    setProfileErrors((current) => ({ ...current, username: undefined }));
                  }}
                  className={shownUsernameError ? fieldErrorClass : fieldClass}
                />
                <p
                  id="account-username-help"
                  className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400"
                >
                  {t.username_help}
                </p>
                {shownUsernameError && (
                  <p id="account-username-error" role="alert" className={errorTextClass}>
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{shownUsernameError}</span>
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="account-email-input"
                  className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  <Mail className="h-3.5 w-3.5" />
                  {t.email_label}
                  {user.email && (
                    <span
                      data-testid="email-status-badge"
                      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${
                        user.email_verified === false
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200"
                          : "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-200"
                      }`}
                    >
                      {user.email_verified === false
                        ? t.email_status_unconfirmed
                        : t.email_status_verified}
                    </span>
                  )}
                </label>
                <input
                  id="account-email-input"
                  type="email"
                  maxLength={254}
                  autoComplete="email"
                  inputMode="email"
                  placeholder="name@example.com"
                  value={email}
                  aria-invalid={Boolean(shownEmailError)}
                  aria-describedby={
                    shownEmailError ? "account-email-help account-email-error" : "account-email-help"
                  }
                  onChange={(event) => {
                    setEmail(event.target.value);
                    setProfileErrors((current) => ({ ...current, email: undefined }));
                  }}
                  className={shownEmailError ? fieldErrorClass : fieldClass}
                />
                <p
                  id="account-email-help"
                  className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400"
                >
                  {t.email_help}
                </p>
                {emailCheck !== "idle" && !shownEmailError && (
                  <p
                    data-testid="email-availability-hint"
                    className={`flex items-center gap-1.5 text-[11px] font-semibold ${
                      emailCheck === "taken"
                        ? "text-red-700 dark:text-red-400"
                        : emailCheck === "free"
                          ? "text-emerald-700 dark:text-emerald-400"
                          : "text-zinc-500 dark:text-zinc-400"
                    }`}
                  >
                    {emailCheck === "free" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : emailCheck === "taken" ? (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    )}
                    <span>
                      {emailCheck === "free"
                        ? t.email_available
                        : emailCheck === "taken"
                          ? t.email_occupied
                          : t.email_checking}
                    </span>
                  </p>
                )}
                {user.email && user.email_verified === false && (
                  <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
                    {t.email_unconfirmed_warning}
                  </p>
                )}
                {shownEmailError && (
                  <p id="account-email-error" role="alert" className={errorTextClass}>
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{shownEmailError}</span>
                  </p>
                )}
                {user.pending_email && (
                  <EmailVerifyPanel
                    pendingEmail={user.pending_email}
                    notice={emailNotice}
                    onVerified={async () => {
                      setEmailNotice(undefined);
                      await refreshUser();
                    }}
                    onCancelled={async () => {
                      setEmailNotice(undefined);
                      await refreshUser();
                      setStatus({ kind: "success", text: t.email_verify_cancel });
                    }}
                  />
                )}
              </div>

              {(usernameChanged || emailChanged) && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="account-username-password"
                    className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                  >
                    {t.current_password}
                  </label>
                  <input
                    id="account-username-password"
                    type="password"
                    autoComplete="current-password"
                    placeholder={t.current_password}
                    value={usernamePassword}
                    aria-invalid={Boolean(shownPasswordError)}
                    aria-describedby={
                      shownPasswordError
                        ? "account-username-password-help account-username-password-error"
                        : "account-username-password-help"
                    }
                    onChange={(event) => {
                      setUsernamePassword(event.target.value);
                      setProfileErrors((current) => ({ ...current, password: undefined }));
                    }}
                    className={shownPasswordError ? fieldErrorClass : fieldClass}
                  />
                  <p
                    id="account-username-password-help"
                    className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400"
                  >
                    {t.profile_password_hint}
                  </p>
                  {shownPasswordError && (
                    <p id="account-username-password-error" role="alert" className={errorTextClass}>
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{shownPasswordError}</span>
                    </p>
                  )}
                </div>
              )}

              <button
                id="account-save-username"
                type="submit"
                disabled={profileBusy || !isProfileDirty}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {profileBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {profileBusy ? t.saving : t.save}
              </button>
            </form>

            <KeyDatesEditor />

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
                minLength={10}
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
                minLength={10}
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
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {passwordBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {passwordBusy ? t.saving : t.change_password}
              </button>
            </form>

            <div id="account-mobile-controls" className={`${sectionClass} space-y-3 sm:hidden`}>
              <div className="flex min-h-11 items-center justify-between gap-3">
                <span className="text-xs font-extrabold text-zinc-800 dark:text-zinc-100">
                  {t.choose_language}
                </span>
                <LanguagePickerButton className="inline-flex h-10 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 text-xs font-bold text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100" />
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  void logout();
                }}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              >
                <LogOut className="h-4 w-4" />
                {t.logout}
              </button>
            </div>

            <div
              id="account-danger-zone"
              className={`${sectionClass} space-y-3 border-red-200/90 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/20`}
            >
              <div className="flex items-center gap-2 text-xs font-extrabold text-red-800 dark:text-red-300">
                <Trash2 className="h-4 w-4" />
                {t.account_danger_zone}
              </div>
              <p className="text-[11px] leading-relaxed text-red-800/80 dark:text-red-200/80">
                {t.delete_account_desc}
              </p>
              <label
                htmlFor="account-delete-password"
                className="block text-[11px] font-semibold text-red-900/80 dark:text-red-200/80"
              >
                {t.delete_account_password}
              </label>
              <input
                id="account-delete-password"
                type="password"
                autoComplete="current-password"
                maxLength={128}
                value={deletePassword}
                onChange={(event) => {
                  setDeletePassword(event.target.value);
                  setDeleteError(null);
                }}
                aria-invalid={deleteError ? true : undefined}
                aria-describedby={deleteError ? "account-delete-error" : undefined}
                className={deleteError ? fieldErrorClass : fieldClass}
              />
              {deleteError && (
                <p id="account-delete-error" role="alert" className={errorTextClass}>
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{deleteError}</span>
                </p>
              )}
              <button
                id="account-delete-btn"
                type="button"
                disabled={deleteBusy || !deletePassword}
                onClick={() => {
                  setDeleteError(null);
                  setDeleteConfirmOpen(true);
                }}
                className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-red-600/20 transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {deleteBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                {deleteBusy ? t.deleting_account : t.delete_account}
              </button>
            </div>
          </div>
        </div>
      </div>

      {pendingClose && (
        <div
          id="account-unsaved-overlay"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="account-unsaved-title"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-zinc-950/50 p-4 backdrop-blur-sm"
          onClick={() => setPendingClose(false)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-sm rounded-[28px] border border-white/70 bg-white/95 p-5 shadow-2xl backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/95"
          >
            <h3
              id="account-unsaved-title"
              className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
            >
              {t.unsaved_changes_title}
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
              {t.unsaved_changes_desc}
            </p>
            <div className="mt-5 grid gap-2">
              <button
                id="account-save-before-close"
                type="button"
                disabled={profileBusy}
                onClick={async () => {
                  const saved = await saveProfile();
                  if (saved) {
                    setPendingClose(false);
                    onClose();
                  }
                }}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {profileBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t.save_changes}
              </button>
              <div className="grid grid-cols-2 gap-2">
                <button
                  id="account-discard-changes"
                  type="button"
                  onClick={() => {
                    setPendingClose(false);
                    onClose();
                  }}
                  className="min-h-[44px] rounded-2xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-bold text-red-700 transition hover:bg-red-100 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                >
                  {t.discard_changes}
                </button>
                <button
                  type="button"
                  onClick={() => setPendingClose(false)}
                  className="min-h-[44px] rounded-2xl border border-zinc-200 bg-white px-3 py-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                >
                  {t.cancel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        id="account-delete-confirm"
        state={deleteConfirmState}
        cancelLabel={t.cancel}
        onClose={() => setDeleteConfirmOpen(false)}
      />

      <AvatarCropModal
        file={cropFile}
        busy={avatarBusy}
        onCancel={() => setCropFile(null)}
        onSave={handleCropSave}
      />
    </>
  );
};
