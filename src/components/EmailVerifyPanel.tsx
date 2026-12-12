import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, Clock3, MailCheck, Send, X } from "lucide-react";
import { ApiError, apiClient } from "../api/client.ts";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";

/**
 * The "an address is waiting for its code" panel.
 *
 * It is deliberately self-contained: the account dialog, the post-registration
 * banner and the tests all mount the same component, and every API call can be
 * replaced through props. The code is six digits, so the field accepts a paste of
 * "123 456" and sends only the digits.
 */
export interface EmailVerifyPanelProps {
  pendingEmail: string;
  /** Called after a successful confirmation so the parent can refresh /me. */
  onVerified: () => void | Promise<void>;
  /** Called after the pending address is dropped. */
  onCancelled?: () => void | Promise<void>;
  verifyCode?: (code: string) => Promise<unknown>;
  resendCode?: () => Promise<unknown>;
  cancelVerification?: () => Promise<unknown>;
  /** Shown under the field, e.g. after the parent saved other profile fields. */
  notice?: string;
}

type PanelStatus = { kind: "error" | "success" | "info"; text: string } | null;

const RESEND_COOLDOWN_SECONDS = 60;

export const EmailVerifyPanel: React.FC<EmailVerifyPanelProps> = ({
  pendingEmail,
  onVerified,
  onCancelled,
  verifyCode,
  resendCode,
  cancelVerification,
  notice,
}) => {
  const { t } = useThemeLanguage();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"verify" | "resend" | "cancel" | null>(null);
  const [status, setStatus] = useState<PanelStatus>(null);
  const [cooldown, setCooldown] = useState(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The letter was just sent when the panel appears, so the resend button starts
  // in its cooldown state instead of inviting a second identical message.
  useEffect(() => {
    setCode("");
    setStatus(null);
    setCooldown(RESEND_COOLDOWN_SECONDS);
  }, [pendingEmail]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const describeError = (err: unknown): string => {
    if (err instanceof ApiError) {
      switch (err.code) {
        case "INVALID_EMAIL_CODE":
          return t.email_code_invalid;
        case "EMAIL_CODE_EXPIRED":
          return t.email_code_expired;
        case "EMAIL_CODE_LOCKED":
          return t.email_code_locked;
        case "EMAIL_TAKEN":
          return t.email_taken_elsewhere;
        case "EMAIL_VERIFICATION_TOO_SOON":
          return err.message || t.error_generic;
        default:
          return err.message || t.error_generic;
      }
    }
    return t.error_generic;
  };

  // No <form> here: the panel lives inside larger forms (the profile section and
  // the registration screen), and a nested form would submit the parent instead.
  const submit = async (event?: React.FormEvent | React.MouseEvent | React.KeyboardEvent) => {
    event?.preventDefault();
    const digits = code.replace(/\D/g, "").slice(0, 6);
    if (digits.length !== 6 || busy) {
      setStatus({ kind: "error", text: t.email_code_invalid });
      return;
    }
    setBusy("verify");
    setStatus(null);
    try {
      await (verifyCode ?? ((value: string) => apiClient.verifyEmailCode(value)))(digits);
      if (!mountedRef.current) return;
      setStatus({ kind: "success", text: t.email_verified_ok });
      setCode("");
      await onVerified();
    } catch (err) {
      if (!mountedRef.current) return;
      setStatus({
        kind: "error",
        text: describeError(err),
      });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const resend = async () => {
    if (busy || cooldown > 0) return;
    setBusy("resend");
    setStatus(null);
    try {
      await (resendCode ?? (() => apiClient.resendEmailVerification()))();
      if (!mountedRef.current) return;
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setStatus({ kind: "info", text: t.email_resend_sent });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError && err.code === "EMAIL_VERIFICATION_TOO_SOON") {
        // The button was already counting down; a second click just restores the
        // remaining time instead of pretending a new letter went out.
        const retry = Number((err.meta as { retry_after?: number } | undefined)?.retry_after);
        setCooldown(Number.isFinite(retry) && retry > 0 ? retry : RESEND_COOLDOWN_SECONDS);
        setStatus(null);
      } else {
        setStatus({ kind: "error", text: describeError(err) });
      }
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const cancel = async () => {
    if (busy) return;
    setBusy("cancel");
    setStatus(null);
    try {
      await (cancelVerification ?? (() => apiClient.cancelEmailVerification()))();
      if (!mountedRef.current) return;
      await onCancelled?.();
    } catch (err) {
      if (!mountedRef.current) return;
      setStatus({ kind: "error", text: describeError(err) });
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const statusColor =
    status?.kind === "success"
      ? "text-emerald-700 dark:text-emerald-400"
      : status?.kind === "info"
        ? "text-zinc-600 dark:text-zinc-300"
        : "text-red-700 dark:text-red-400";

  return (
    <div
      className="space-y-2 rounded-2xl border border-amber-300/80 bg-amber-50/70 p-3 dark:border-amber-500/40 dark:bg-amber-500/10"
      data-testid="email-verify-panel"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2">
          <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
          <div>
            <p className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
              {t.email_pending_title}
            </p>
            <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
              {t.email_pending_hint.replace("{email}", pendingEmail)}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void cancel()}
          disabled={busy !== null}
          aria-label={t.email_verify_cancel}
          title={t.email_verify_cancel}
          className="rounded-full p-1 text-zinc-500 transition hover:bg-white/70 hover:text-zinc-800 disabled:opacity-50 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[140px] flex-1 space-y-1">
          <label
            htmlFor="account-email-code"
            className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
          >
            {t.email_code_label}
          </label>
          <input
            id="account-email-code"
            name="email-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={6}
            value={code}
            onChange={(event) => {
              setCode(event.target.value.replace(/\D/g, "").slice(0, 6));
              setStatus(null);
            }}
            placeholder="000000"
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void submit(event);
              }
            }}
            className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-center font-mono text-base tracking-[0.4em] outline-none transition focus:border-zinc-900 dark:border-zinc-600 dark:bg-zinc-900 dark:text-white dark:focus:border-zinc-100"
          />
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(event) => void submit(event)}
            disabled={busy !== null || code.length !== 6}
            className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            <Check className="h-3.5 w-3.5" />
            {t.email_verify_submit}
          </button>
          <button
            type="button"
            onClick={() => void resend()}
            disabled={busy !== null || cooldown > 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-2 text-[11px] font-bold text-zinc-700 transition hover:bg-white disabled:opacity-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {cooldown > 0 ? (
              <Clock3 className="h-3.5 w-3.5" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            {cooldown > 0 ? `${t.email_verify_resend} · ${cooldown}` : t.email_verify_resend}
          </button>
        </div>
      </div>

      {notice && (
        <p className="text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">{notice}</p>
      )}
      {status && (
        <p role="status" className={`flex items-start gap-1.5 text-[11px] font-semibold ${statusColor}`}>
          {status.kind === "error" ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : status.kind === "success" ? (
            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          ) : (
            <Clock3 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>{status.text}</span>
        </p>
      )}
    </div>
  );
};
