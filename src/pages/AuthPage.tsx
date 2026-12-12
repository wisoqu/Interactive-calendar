import React, { useEffect, useState } from "react";
import { ApiError, apiClient } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { isValidTelegramUsername, stripTelegramAt } from "../utils/telegram.ts";
import { LanguagePickerButton } from "../components/LanguagePicker.tsx";
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Eye,
  EyeOff,
  KeyRound,
  LogIn,
  Mail,
  Moon,
  RefreshCcw,
  Sun,
  UserPlus,
} from "lucide-react";

type AuthTab = "login" | "register" | "forgot" | "confirm_reset";

const MIN_NEW_PASSWORD_LENGTH = 10;
const PASSWORD_POLICY_CODES = new Set([
  "INVALID_PASSWORD",
  "PASSWORD_TOO_SHORT",
  "PASSWORD_TOO_LONG",
  "PASSWORD_TOO_WEAK",
]);

export const AuthPage: React.FC = () => {
  const { applyUser, refreshUser } = useAuth();
  const { lang, theme, setTheme, t } = useThemeLanguage();
  const [tab, setTab] = useState<AuthTab>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [telegramUsername, setTelegramUsername] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [registerErrors, setRegisterErrors] = useState<{
    username?: string;
    password?: string;
    email?: string;
    telegram?: string;
  }>({});
  // Live "is this address free?" answer for the registration field.
  const [emailCheck, setEmailCheck] = useState<"idle" | "checking" | "free" | "taken">("idle");
  const [smtpConfigured, setSmtpConfigured] = useState<boolean | null>(null);
  const [registration, setRegistration] = useState({
    mode: "open" as "open" | "invite" | "closed",
    requires_invite: false,
    available: true,
  });
  const [inviteCode, setInviteCode] = useState("");

  useEffect(() => {
    let active = true;
    apiClient
      .getAuthConfig()
      .then((cfg) => {
        if (active) {
          setSmtpConfigured(cfg.smtp_configured);
          setRegistration({
            mode: cfg.registration_mode || "open",
            requires_invite: Boolean(cfg.registration_requires_invite),
            available: cfg.registration_available !== false,
          });
        }
      })
      .catch(() => {
        // Ignore if unreachable
      });
    return () => {
      active = false;
    };
  }, []);

  // Nobody should learn about a taken address only after filling the whole form:
  // the same availability endpoint the profile uses answers a moment after typing.
  useEffect(() => {
    if (tab !== "register") {
      setEmailCheck("idle");
      return;
    }
    const candidate = email.trim().toLowerCase();
    if (!candidate || candidate.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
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
          if (active) setEmailCheck("idle");
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [email, tab]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setError(null);
        setMessage(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const switchTab = (nextTab: AuthTab) => {
    setError(null);
    setMessage(null);
    setShowPassword(false);
    setRegisterErrors({});
    setTab(nextTab);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      await apiClient.login(username, password);
      await refreshUser(true);
    } catch (err) {
      setError(
        getLocalizedApiError(
          err,
          lang,
          t.error_generic
        )
      );
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);

    const cleanUsername = username.trim();
    const cleanTelegram = stripTelegramAt(telegramUsername);
    const nextErrors: { username?: string; password?: string; email?: string; telegram?: string } = {};
    if (cleanUsername.length < 3) {
      nextErrors.username = t.username_too_short;
    } else if (cleanUsername.length > 50) {
      nextErrors.username = t.username_too_long;
    } else if (/\s{2,}/.test(cleanUsername)) {
      nextErrors.username = t.username_invalid_format;
    }
    if (password.length < MIN_NEW_PASSWORD_LENGTH) {
      nextErrors.password = t.new_password_hint;
    }
    if (cleanTelegram && !isValidTelegramUsername(telegramUsername)) {
      nextErrors.telegram = t.telegram_invalid;
    }
    setRegisterErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      if (nextErrors.telegram) {
        setError(nextErrors.telegram);
        document.getElementById("register-telegram")?.focus();
      }
      return;
    }

    setLoading(true);
    try {
      const registered = await apiClient.register(
        username,
        password,
        email || undefined,
        registration.requires_invite ? inviteCode.trim() : undefined,
        cleanTelegram || undefined
      );
      // The server creates the session during registration. Apply the account
      // immediately so the onboarding screen opens over the calendar instead of
      // sending the person back to a login form.
      applyUser(registered);
      setShowPassword(false);
      setPassword("");
      setTelegramUsername("");
      setInviteCode("");
      setRegisterErrors({});
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "INVALID_USERNAME" || err.code === "USERNAME_TAKEN")
      ) {
        setRegisterErrors({ username: getLocalizedApiError(err, lang, t.error_generic) });
      } else if (
        err instanceof ApiError &&
        err.code &&
        PASSWORD_POLICY_CODES.has(err.code)
      ) {
        setRegisterErrors({ password: getLocalizedApiError(err, lang, t.error_generic) });
        document.getElementById("register-password")?.focus();
      } else if (err instanceof ApiError && err.code === "EMAIL_TAKEN") {
        setRegisterErrors({ email: t.email_taken });
        document.getElementById("register-email")?.focus();
      } else if (err instanceof ApiError && err.code === "INVALID_TELEGRAM_USERNAME") {
        setRegisterErrors({ telegram: t.telegram_invalid });
      } else {
        setError(getLocalizedApiError(err, lang, t.error_generic));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRequestReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      await apiClient.requestPasswordReset(email, lang);
      setMessage(t.reset_code_sent);
      setShowPassword(false);
      setTab("confirm_reset");
    } catch (err) {
      setError(
        getLocalizedApiError(
          err,
          lang,
          t.error_generic
        )
      );
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setLoading(true);

    try {
      await apiClient.confirmPasswordReset(email, code, newPassword);
      setMessage(t.password_updated);
      setShowPassword(false);
      setTab("login");
      setUsername("");
      setPassword("");
      setEmail("");
      setCode("");
      setNewPassword("");
    } catch (err) {
      setError(
        getLocalizedApiError(
          err,
          lang,
          t.error_generic
        )
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      id="auth-page-container"
      className="relative flex min-h-[100dvh] items-center justify-center bg-gradient-to-br from-zinc-100 via-white to-zinc-200 px-4 py-10 transition-colors duration-150 dark:from-zinc-950 dark:via-zinc-900 dark:to-zinc-950 sm:px-6 sm:py-12 lg:px-8"
    >
      {/* Theme & Language Toggles */}
      <div className="absolute right-4 top-[calc(1rem+env(safe-area-inset-top))] flex items-center gap-2">
        <button
          id="auth-theme-toggle-btn"
          type="button"
          onClick={() => setTheme(theme === "light" ? "dark" : "light")}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-zinc-200 bg-white/80 text-zinc-900 shadow-sm backdrop-blur transition-colors hover:bg-white dark:border-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
          title={t.toggle_theme}
          aria-label={t.toggle_theme}
        >
          {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
        </button>

        <LanguagePickerButton
          id="auth-lang-toggle-btn"
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-full border border-zinc-200 bg-white/80 px-3 text-xs font-bold text-zinc-900 shadow-sm backdrop-blur transition-colors hover:bg-white dark:border-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        />
      </div>

      <div
        id="auth-form-card"
        className="w-full max-w-md space-y-5 rounded-[28px] border border-zinc-200/80 bg-white/85 p-5 shadow-[0_24px_80px_-32px_rgba(24,24,27,0.35)] backdrop-blur-xl transition-colors duration-150 dark:border-zinc-800 dark:bg-zinc-900/85 sm:space-y-6 sm:rounded-[34px] sm:p-8"
      >
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-lg shadow-zinc-900/20 dark:bg-zinc-100 dark:text-zinc-900">
            <Calendar className="h-6 w-6" id="brand-logo" />
          </div>
          <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
            {t.app_title}
          </h1>
          <p className="mt-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
            {tab === "login" && t.login_title}
            {tab === "register" && t.register_title}
            {tab === "forgot" && t.forgot_title}
            {tab === "confirm_reset" && t.confirm_title}
          </p>
        </div>

        {error && (
          <div
            id="auth-error-panel"
            role="alert"
            aria-live="assertive"
            className="rounded-2xl border border-red-300 bg-red-50 p-3.5 text-xs font-semibold text-red-700 dark:bg-red-950/50 dark:text-red-300"
          >
            {error}
          </div>
        )}
        {message && (
          <div
            id="auth-success-panel"
            className="rounded-2xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            {message}
          </div>
        )}

        {/* Login Form */}
        {tab === "login" && (
          <form id="login-form" className="space-y-5" onSubmit={handleLogin}>
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="login-username"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.username}
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <LogIn className="h-4 w-4" />
                  </div>
                  <input
                    id="login-username"
                    type="text"
                    required
                    maxLength={50}
                    autoComplete="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                    placeholder={t.username_placeholder}
                  />
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-bold text-zinc-700 dark:text-zinc-300"
                  >
                    {t.password}
                  </label>
                  <button
                    type="button"
                    onClick={() => switchTab("forgot")}
                    className="text-xs font-semibold text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:underline cursor-pointer bg-transparent border-0"
                    id="go-forgot-pass"
                  >
                    {t.forgot_password}
                  </button>
                </div>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    required
                    maxLength={128}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-10 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                    placeholder={t.password_placeholder}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-zinc-400 dark:text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer bg-transparent border-0"
                    aria-label={showPassword ? t.hide_password : t.show_password}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <button
              id="login-submit-btn"
              type="submit"
              disabled={loading}
              className="flex w-full justify-center rounded-full bg-zinc-900 px-4 py-3 text-xs font-bold text-white shadow-lg shadow-zinc-900/20 transition-all hover:bg-zinc-800 hover:shadow-xl disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
            >
              {loading ? t.logging_in : t.log_in}
            </button>

            {registration.available ? (
              <div className="text-center text-xs">
                <span className="text-zinc-500 dark:text-zinc-400">{t.dont_have_account} </span>
                <button
                  type="button"
                  onClick={() => switchTab("register")}
                  className="font-bold text-zinc-900 dark:text-zinc-100 hover:underline cursor-pointer bg-transparent"
                  id="go-register"
                >
                  {t.sign_up}
                </button>
              </div>
            ) : (
              <div
                id="registration-closed"
                className="rounded-2xl border border-zinc-300/60 bg-zinc-100 p-3 text-xs font-semibold text-zinc-700 dark:bg-zinc-900/40 dark:text-zinc-200"
              >
                <p>{t.registration_closed_notice}</p>
                <p className="mt-1 font-medium text-zinc-600 dark:text-zinc-300">
                  {t.registration_closed_help}
                </p>
              </div>
            )}
          </form>
        )}

        {/* Register Form */}
        {tab === "register" && !registration.available && (
          <div
            id="register-unavailable"
            className="rounded-2xl border border-zinc-300/60 bg-zinc-100 p-4 text-xs font-semibold text-zinc-700 dark:bg-zinc-900/40 dark:text-zinc-200"
          >
            <p>{t.registration_closed_notice}</p>
            <p className="mt-1 font-medium text-zinc-600 dark:text-zinc-300">
              {t.registration_closed_help}
            </p>
            <button
              type="button"
              onClick={() => switchTab("login")}
              className="mt-3 rounded-full border border-zinc-900 bg-white px-4 py-1.5 text-xs font-bold text-zinc-900 dark:border-zinc-300 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {t.log_in}
            </button>
          </div>
        )}
        {tab === "register" && registration.available && (
          <form id="register-form" noValidate className="space-y-5" onSubmit={handleRegister}>
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="register-username"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.username} *
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <UserPlus className="h-4 w-4" />
                  </div>
                  <input
                    id="register-username"
                    type="text"
                    required
                    maxLength={50}
                    autoComplete="username"
                    value={username}
                    aria-invalid={Boolean(registerErrors.username)}
                    aria-describedby={registerErrors.username ? "register-username-error" : undefined}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setRegisterErrors((current) => ({ ...current, username: undefined }));
                    }}
                    className={`block w-full rounded-xl border bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:outline-none focus:ring-2 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 ${
                      registerErrors.username
                        ? "border-red-500 focus:border-red-600 focus:ring-red-500/15 dark:border-red-500"
                        : "border-zinc-200 focus:border-zinc-900 focus:ring-zinc-900/10 dark:border-zinc-700 dark:focus:border-zinc-300"
                    }`}
                    placeholder={t.at_least_3_chars}
                  />
                </div>
                {registerErrors.username && (
                  <p
                    id="register-username-error"
                    role="alert"
                    className="mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold text-red-700 dark:text-red-400"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{registerErrors.username}</span>
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="register-email"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.email}
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <Mail className="h-4 w-4" />
                  </div>
                  <input
                    id="register-email"
                    type="email"
                    maxLength={254}
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setRegisterErrors((current) => ({ ...current, email: undefined }));
                    }}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                    placeholder={t.email_recovery_help}
                  />
                </div>
                {registerErrors.email ? (
                  <p role="alert" className="mt-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400">
                    {registerErrors.email}
                  </p>
                ) : (
                  emailCheck !== "idle" && (
                    <p
                      data-testid="register-email-availability"
                      className={`mt-1.5 text-[11px] font-semibold ${
                        emailCheck === "taken"
                          ? "text-red-600 dark:text-red-400"
                          : emailCheck === "free"
                            ? "text-emerald-700 dark:text-emerald-400"
                            : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      {emailCheck === "free"
                        ? t.email_available
                        : emailCheck === "taken"
                          ? t.email_occupied
                          : t.email_checking}
                    </p>
                  )
                )}
              </div>

              <div>
                <label
                  htmlFor="register-telegram"
                  className="mb-1.5 block text-xs font-bold text-zinc-700 dark:text-zinc-300"
                >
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
                    id="register-telegram"
                    type="text"
                    maxLength={32}
                    autoComplete="username"
                    value={telegramUsername}
                    aria-invalid={Boolean(registerErrors.telegram)}
                    aria-describedby="register-telegram-help"
                    onChange={(e) => {
                      setTelegramUsername(stripTelegramAt(e.target.value));
                      if (registerErrors.telegram) {
                        setRegisterErrors((current) => ({ ...current, telegram: undefined }));
                      }
                      if (error === t.telegram_invalid) setError(null);
                    }}
                    onBlur={() => {
                      if (
                        telegramUsername.trim() &&
                        !isValidTelegramUsername(telegramUsername)
                      ) {
                        setRegisterErrors((current) => ({
                          ...current,
                          telegram: t.telegram_invalid,
                        }));
                      }
                    }}
                    className={`block w-full rounded-xl border bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:outline-none focus:ring-2 dark:bg-zinc-800 dark:text-zinc-100 ${
                      registerErrors.telegram
                        ? "border-red-500 focus:border-red-600 focus:ring-red-500/15"
                        : "border-zinc-200 focus:border-zinc-900 focus:ring-zinc-900/10 dark:border-zinc-700 dark:focus:border-zinc-300"
                    }`}
                    placeholder="username"
                  />
                </div>
                <p
                  id="register-telegram-help"
                  role={registerErrors.telegram ? "alert" : undefined}
                  className={`mt-1.5 text-[11px] leading-relaxed ${
                    registerErrors.telegram
                      ? "font-semibold text-red-700 dark:text-red-400"
                      : "text-zinc-500 dark:text-zinc-400"
                  }`}
                >
                  {registerErrors.telegram || t.telegram_help}
                </p>
              </div>

              {registration.requires_invite && (
                <div>
                  <label
                    htmlFor="register-invite-code"
                    className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                  >
                    {t.invite_code} *
                  </label>
                  <div className="relative">
                    <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                      <KeyRound className="h-4 w-4" />
                    </div>
                    <input
                      id="register-invite-code"
                      type="text"
                      required
                      maxLength={256}
                      autoComplete="off"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                      placeholder={t.invite_code_help}
                    />
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="register-password"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.password} *
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <input
                    id="register-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={MIN_NEW_PASSWORD_LENGTH}
                    maxLength={128}
                    autoComplete="new-password"
                    value={password}
                    aria-invalid={Boolean(registerErrors.password)}
                    aria-describedby={registerErrors.password ? "register-password-error" : undefined}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      setRegisterErrors((current) => ({ ...current, password: undefined }));
                    }}
                    className={`block w-full rounded-xl border bg-zinc-50 py-2.5 pl-10 pr-10 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:outline-none focus:ring-2 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 ${
                      registerErrors.password
                        ? "border-red-500 focus:border-red-600 focus:ring-red-500/15 dark:border-red-500"
                        : "border-zinc-200 focus:border-zinc-900 focus:ring-zinc-900/10 dark:border-zinc-700 dark:focus:border-zinc-300"
                    }`}
                    placeholder={t.new_password_hint}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-zinc-400 dark:text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer bg-transparent border-0"
                    aria-label={showPassword ? t.hide_password : t.show_password}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {registerErrors.password && (
                  <p
                    id="register-password-error"
                    role="alert"
                    className="mt-1.5 flex items-start gap-1.5 text-[11px] font-semibold text-red-700 dark:text-red-400"
                  >
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{registerErrors.password}</span>
                  </p>
                )}
              </div>
            </div>

            <button
              id="register-submit-btn"
              type="submit"
              disabled={loading}
              className="flex w-full justify-center rounded-full bg-zinc-900 px-4 py-3 text-xs font-bold text-white shadow-lg shadow-zinc-900/20 transition-all hover:bg-zinc-800 hover:shadow-xl disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
            >
              {loading ? t.creating_account : t.sign_up}
            </button>

            <div className="text-center text-xs">
              <span className="text-zinc-500 dark:text-zinc-400">{t.already_registered} </span>
              <button
                type="button"
                onClick={() => switchTab("login")}
                className="font-bold text-zinc-900 dark:text-zinc-100 hover:underline cursor-pointer bg-transparent"
                id="go-login"
              >
                {t.log_in}
              </button>
            </div>
          </form>
        )}

        {/* Password Reset Request Form */}
        {tab === "forgot" && (
          <form id="forgot-form" className="space-y-5" onSubmit={handleRequestReset}>
            {smtpConfigured === false && (
              <div className="flex items-start gap-2 rounded-2xl border border-zinc-300/60 bg-zinc-100 p-3 text-xs text-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-300 mt-0.5" />
                <span>
                  {t.smtp_not_configured_long}
                </span>
              </div>
            )}

            <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
              {t.note_recovery}
            </p>

            <div>
              <label
                htmlFor="forgot-email"
                className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                {t.registered_email}
              </label>
              <div className="relative">
                <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                  <Mail className="h-4 w-4" />
                </div>
                <input
                  id="forgot-email"
                  type="email"
                  required
                  maxLength={254}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                  placeholder={t.enter_recovery_email}
                />
              </div>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => switchTab("login")}
                className="w-1/2 rounded-full border border-zinc-300 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
              >
                {t.back}
              </button>
              <button
                id="forgot-submit-btn"
                type="submit"
                disabled={loading}
                className="w-1/2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
              >
                {loading ? t.sending_code : t.send_code}
              </button>
            </div>

            <div className="text-center text-xs">
              <button
                type="button"
                onClick={() => switchTab("confirm_reset")}
                className="font-semibold text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:underline cursor-pointer bg-transparent"
              >
                {t.already_have_code}
              </button>
            </div>
          </form>
        )}

        {/* Password Reset Confirmation Form */}
        {tab === "confirm_reset" && (
          <form id="confirm-reset-form" className="space-y-5" onSubmit={handleConfirmReset}>
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="reset-email"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.registered_email}
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <Mail className="h-4 w-4" />
                  </div>
                  <input
                    id="reset-email"
                    type="email"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-3 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                    placeholder={t.enter_recovery_email}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="reset-code"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.verification_code_label}
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <RefreshCcw className="h-4 w-4" />
                  </div>
                  <input
                    id="reset-code"
                    type="text"
                    inputMode="numeric"
                    required
                    maxLength={6}
                    pattern="\d{6}"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="block w-full rounded-xl border border-zinc-200 dark:border-zinc-700 py-2.5 pl-10 pr-3 text-sm font-mono tabular-nums tracking-widest focus:border-zinc-900 dark:focus:border-zinc-300 focus:outline-none transition-colors placeholder-zinc-400 dark:placeholder-zinc-500 bg-zinc-50 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-bold"
                    placeholder={t.verification_placeholder}
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="reset-new-password"
                  className="block text-xs font-bold text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  {t.new_password}
                </label>
                <div className="relative">
                  <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-zinc-400 dark:text-zinc-500">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <input
                    id="reset-new-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={MIN_NEW_PASSWORD_LENGTH}
                    maxLength={128}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-10 text-sm font-medium text-zinc-900 transition-colors placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500 dark:focus:border-zinc-300"
                    placeholder={t.new_password_placeholder}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-zinc-400 dark:text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200 cursor-pointer bg-transparent border-0"
                    aria-label={showPassword ? t.hide_password : t.show_password}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => switchTab("forgot")}
                className="w-1/2 rounded-full border border-zinc-300 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
              >
                {t.back}
              </button>
              <button
                id="confirm-reset-submit-btn"
                type="submit"
                disabled={loading}
                className="w-1/2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 cursor-pointer focus:outline-none"
              >
                {loading ? t.resetting : t.confirm_reset}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
