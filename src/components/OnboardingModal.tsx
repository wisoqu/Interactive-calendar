import React, { useState } from "react";
import {
  AlertCircle,
  CalendarDays,
  Cake,
  MessageSquare,
  ChevronRight,
  Images,
  Loader2,
  NotepadText,
  Send,
} from "lucide-react";
import { apiClient } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { isValidTelegramUsername, stripTelegramAt } from "../utils/telegram.ts";
import { KeyDatesEditor } from "./profile/KeyDatesEditor.tsx";

/**
 * Full-screen, skippable registration follow-up. It asks for the same profile
 * details as the account dialog, then sends the person into the calendar.
 */
export const OnboardingModal: React.FC = () => {
  const { user, refreshUser, refreshClassrooms, currentClassroom, classrooms } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [step, setStep] = useState(0);
  const [bio, setBio] = useState(user?.bio || "");
  const [birthDate, setBirthDate] = useState(user?.birth_date || "");
  const [telegramUsername, setTelegramUsername] = useState(user?.telegram_username || "");
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null;

  const finish = async (save: boolean, skipProfile: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (save && !skipProfile) {
        const cleanBio = bio.trim();
        if (telegramUsername.trim() && !isValidTelegramUsername(telegramUsername)) {
          setTelegramError(t.telegram_invalid);
          setError(t.telegram_invalid);
          document.getElementById("onboarding-telegram")?.focus();
          setBusy(false);
          return;
        }
        const cleanTelegram = stripTelegramAt(telegramUsername);
        const updates: {
          bio?: string | null;
          birth_date?: string | null;
          telegram_username?: string | null;
        } = {};
        if (cleanBio !== (user.bio || "")) updates.bio = cleanBio || null;
        if (birthDate !== (user.birth_date || "")) updates.birth_date = birthDate || null;
        if (cleanTelegram !== (user.telegram_username || "")) {
          updates.telegram_username = cleanTelegram || null;
        }
        if (Object.keys(updates).length > 0) {
          await apiClient.updateProfile(updates);
        }
      }
      await apiClient.completeOnboarding();
      await refreshUser();
      const available = await refreshClassrooms();
      const target = currentClassroom || available[0] || classrooms[0];
      window.location.hash = target
        ? `#/classroom/${encodeURIComponent(target.id)}/calendar`
        : "#/";
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
      setBusy(false);
    }
  };

  return (
    <div
      id="onboarding-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-[100] overflow-y-auto bg-zinc-950/60 p-0 backdrop-blur-md"
    >
      <div className="flex min-h-[100dvh] items-stretch justify-center">
        <div className="flex min-h-[100dvh] w-full max-w-3xl flex-col bg-white shadow-2xl dark:bg-zinc-900">
          <header className="flex items-start justify-between gap-4 border-b border-zinc-200/80 px-5 pb-5 pt-[calc(1.25rem+env(safe-area-inset-top))] dark:border-zinc-800 sm:px-8 sm:pt-5">
            <div className="min-w-0">
              <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-400">
                {t.app_title}
              </p>
              <h2
                id="onboarding-title"
                className="mt-1 text-xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-2xl"
              >
                {step === 0 ? t.onboarding_welcome : t.onboarding_title}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {step === 0 ? t.onboarding_desc : t.onboarding_profile_hint}
              </p>
            </div>
            <button
              id="onboarding-skip"
              type="button"
              onClick={() => finish(false, true)}
              disabled={busy}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-zinc-200 px-4 py-2.5 text-[11px] font-bold text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {t.onboarding_skip}
            </button>
          </header>

          <div className="flex-1 px-5 py-5 sm:px-8">
            {step === 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  { icon: CalendarDays, text: t.onboarding_feature_calendar },
                  { icon: MessageSquare, text: t.onboarding_feature_chat },
                  { icon: Images, text: t.onboarding_feature_photos },
                  { icon: Cake, text: t.onboarding_feature_schedule },
                ].map(({ icon: Icon, text }) => (
                  <div
                    key={text}
                    className="flex items-start gap-3 rounded-3xl border border-zinc-200 bg-zinc-50/80 p-4 dark:border-zinc-700 dark:bg-zinc-800/50"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
                      <Icon className="h-5 w-5" />
                    </span>
                    <p className="pt-1 text-xs font-bold leading-relaxed text-zinc-800 dark:text-zinc-100">
                      {text}
                    </p>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-3xl border border-zinc-200/80 bg-white/60 p-4 dark:border-zinc-700/70 dark:bg-zinc-800/40">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="onboarding-bio"
                      className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                    >
                      <NotepadText className="h-3.5 w-3.5" />
                      {t.bio_label}
                    </label>
                    <textarea
                      id="onboarding-bio"
                      rows={4}
                      maxLength={600}
                      value={bio}
                      onChange={(event) => setBio(event.target.value)}
                      placeholder={t.bio_placeholder}
                      className="w-full resize-y rounded-xl border border-zinc-200 bg-white/80 px-3 py-2.5 text-sm font-medium text-zinc-900 outline-none transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300"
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
                  <div className="mt-4 space-y-1.5">
                    <label
                      htmlFor="onboarding-birth-date"
                      className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                    >
                      <Cake className="h-3.5 w-3.5" />
                      {t.birth_date_label}
                    </label>
                    <input
                      id="onboarding-birth-date"
                      type="date"
                      min="1900-01-01"
                      max={new Date().toISOString().slice(0, 10)}
                      value={birthDate}
                      onChange={(event) => setBirthDate(event.target.value)}
                      className="w-full rounded-xl border border-zinc-200 bg-white/80 px-3 py-2.5 text-sm font-medium text-zinc-900 outline-none transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300"
                    />
                    <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {t.birth_date_help}
                    </p>
                  </div>
                  <div className="mt-4 space-y-1.5">
                    <label
                      htmlFor="onboarding-telegram"
                      className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {t.telegram_label}
                    </label>
                    <div className="relative">
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-sm font-bold text-zinc-400 dark:text-zinc-500"
                      >
                        @
                      </span>
                      <input
                        id="onboarding-telegram"
                        type="text"
                        maxLength={32}
                        autoComplete="username"
                        placeholder="username"
                        value={telegramUsername}
                        aria-invalid={Boolean(telegramError)}
                        aria-describedby="onboarding-telegram-help"
                        onChange={(event) => {
                          setTelegramUsername(stripTelegramAt(event.target.value));
                          if (telegramError) setTelegramError(null);
                          if (error === t.telegram_invalid) setError(null);
                        }}
                        onBlur={() => {
                          if (
                            telegramUsername.trim() &&
                            !isValidTelegramUsername(telegramUsername)
                          ) {
                            setTelegramError(t.telegram_invalid);
                            setError(t.telegram_invalid);
                          }
                        }}
                        className={`w-full rounded-xl border bg-white/80 py-2.5 pl-8 pr-3 text-sm font-medium text-zinc-900 outline-none transition focus:ring-2 dark:bg-zinc-800/80 dark:text-zinc-100 ${
                          telegramError
                            ? "border-red-500 focus:border-red-600 focus:ring-red-500/15 dark:border-red-500"
                            : "border-zinc-200 focus:border-zinc-900 focus:ring-zinc-900/10 dark:border-zinc-700 dark:focus:border-zinc-300"
                        }`}
                      />
                    </div>
                    <p
                      id="onboarding-telegram-help"
                      role={telegramError ? "alert" : undefined}
                      className={`text-[11px] leading-relaxed ${
                        telegramError
                          ? "font-semibold text-red-700 dark:text-red-400"
                          : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      {telegramError || t.telegram_help}
                    </p>
                  </div>
                </div>
                <KeyDatesEditor />
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="mt-4 flex items-start gap-1.5 rounded-2xl border border-red-200 bg-red-50 px-3 py-2.5 text-[11px] font-semibold text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {error}
              </p>
            )}
          </div>

          <footer className="flex flex-col-reverse gap-2 border-t border-zinc-200/80 px-5 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-4 dark:border-zinc-800 sm:flex-row sm:items-center sm:justify-between sm:px-8 sm:py-4">
            <button
              type="button"
              onClick={() => setStep((value) => Math.max(0, value - 1))}
              disabled={step === 0 || busy}
              className="min-h-[44px] rounded-full border border-zinc-200 px-4 py-2.5 text-xs font-bold text-zinc-600 transition hover:bg-zinc-100 disabled:invisible dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              {t.cancel}
            </button>
            {step === 0 ? (
              <button
                id="onboarding-continue"
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {t.onboarding_continue}
                <ChevronRight className="h-4 w-4" />
              </button>
            ) : (
              <button
                id="onboarding-finish"
                type="button"
                onClick={() => finish(true, false)}
                disabled={busy}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {busy ? t.saving : t.onboarding_finish}
                {!busy && <ChevronRight className="h-4 w-4" />}
              </button>
            )}
          </footer>
        </div>
      </div>
    </div>
  );
};
