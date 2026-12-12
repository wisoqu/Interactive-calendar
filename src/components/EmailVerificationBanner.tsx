import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, MailWarning, X } from "lucide-react";
import { ApiError, apiClient } from "../api/client.ts";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";

/**
 * Handles the `?verify_email=<token>` link from the confirmation letter.
 *
 * The component renders a short toast and nothing else: the link may be opened
 * on a phone where nobody is signed in, so the token alone does the job. The
 * token is single-use, therefore it is stripped from the address bar immediately
 * — a refresh, a bookmark or a screenshot must not replay it.
 */
export const EmailLinkVerifier: React.FC<{ onVerified: () => void }> = ({ onVerified }) => {
  const { t } = useThemeLanguage();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const startedRef = useRef(false);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    let token: string | null = null;
    try {
      const params = new URLSearchParams(window.location.search);
      token = params.get("verify_email");
      if (!token) return;
      params.delete("verify_email");
      const query = params.toString();
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`
      );
    } catch {
      return;
    }

    let active = true;
    apiClient
      .verifyEmailLink(token)
      .then((response) => {
        if (!active) return;
        setResult({ ok: true, text: t.email_link_ok.replace("{email}", response.email) });
        onVerified();
      })
      .catch((err: unknown) => {
        if (!active) return;
        const code = err instanceof ApiError ? err.code : undefined;
        const text =
          code === "EMAIL_CODE_EXPIRED"
            ? t.email_code_expired
            : code === "EMAIL_TAKEN"
              ? t.email_taken_elsewhere
              : t.email_link_failed;
        setResult({ ok: false, text });
      });
    return () => {
      active = false;
    };
  }, [onVerified, t]);

  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 12000);
    return () => window.clearTimeout(timer);
  }, [result]);

  if (!result) return null;

  return (
    <div
      data-testid="email-link-result"
      role="status"
      className="fixed inset-x-0 top-3 z-[70] mx-auto flex w-[calc(100%-1.5rem)] max-w-md items-start gap-2 rounded-2xl border-2 border-zinc-900 bg-white p-3 text-[12px] font-semibold shadow-xl shadow-zinc-900/20 dark:border-zinc-100 dark:bg-zinc-900 dark:text-zinc-100"
    >
      {result.ok ? (
        <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
      ) : (
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
      )}
      <span className="flex-1 leading-relaxed">{result.text}</span>
      <button
        type="button"
        onClick={() => setResult(null)}
        aria-label={t.close}
        className="rounded-full p-0.5 text-zinc-500 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};

/**
 * A quiet reminder above the content while an address waits for its code. It is
 * dismissible for the current session: the account dialog still shows the panel,
 * so the reminder never traps anyone in a modal loop.
 */
export const EmailPendingBanner: React.FC<{ email: string; onOpenAccount: () => void }> = ({
  email,
  onOpenAccount,
}) => {
  const { t } = useThemeLanguage();
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(false);
  }, [email]);

  if (hidden) return null;

  return (
    <div
      data-testid="email-pending-banner"
      className="mx-auto mt-3 flex w-full max-w-7xl items-center gap-2 rounded-2xl border border-amber-300/80 bg-amber-50/80 px-3 py-2 text-[11px] font-semibold text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100 sm:px-4"
    >
      <MailWarning className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t.email_pending_banner.replace("{email}", email)}</span>
      <button
        type="button"
        onClick={onOpenAccount}
        className="shrink-0 rounded-lg border border-amber-400/70 px-2 py-1 text-[11px] font-bold transition hover:bg-amber-100 dark:border-amber-400/40 dark:hover:bg-amber-500/20"
      >
        {t.email_pending_banner_open}
      </button>
      <button
        type="button"
        onClick={() => setHidden(true)}
        aria-label={t.close}
        className="shrink-0 rounded-full p-0.5 transition hover:text-amber-950 dark:hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
