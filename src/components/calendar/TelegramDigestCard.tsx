import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, RefreshCw, Send, Unlink } from "lucide-react";
import {
  apiClient,
  type TelegramDigestMode,
  type TelegramLinkCode,
  type TelegramLinkStatus,
} from "../../api/client.ts";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../../utils/errorMessages.ts";
import { copyTextWithFallback } from "../../utils/clipboard.ts";

const MODES: Array<{ value: TelegramDigestMode; labelKey: "telegram_off" | "telegram_personal" | "telegram_groups" }> = [
  { value: "off", labelKey: "telegram_off" },
  { value: "personal", labelKey: "telegram_personal" },
  { value: "groups", labelKey: "telegram_groups" },
];

/**
 * Optional Telegram subscription. The bot only mirrors what this user can
 * already see, and the UI makes it obvious how to turn it off again.
 */
export const TelegramDigestCard: React.FC = () => {
  const { lang, t } = useThemeLanguage();
  const [status, setStatus] = useState<TelegramLinkStatus | null>(null);
  const [code, setCode] = useState<TelegramLinkCode | null>(null);
  const [mode, setMode] = useState<TelegramDigestMode>("off");
  const [time, setTime] = useState("19:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const apply = (next: TelegramLinkStatus) => {
    setStatus(next);
    setMode(next.digest_mode);
    setTime(next.digest_time);
  };

  const load = async () => {
    try {
      apply(await apiClient.getTelegramLink());
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!code || status?.linked) return;
    const timer = window.setInterval(() => {
      void load();
    }, 5000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, status?.linked]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await apiClient.createTelegramLinkCode();
      setCode(next);
      window.open(next.deep_link, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await apiClient.updateTelegramLink({
        digest_mode: mode,
        digest_time: time,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      });
      setStatus((previous) =>
        previous ? { ...previous, ...next, digest_mode: next.digest_mode } : previous
      );
      setSaved(true);
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.unlinkTelegram();
      setCode(null);
      apply({
        configured: status?.configured ?? true,
        bot_username: status?.bot_username ?? null,
        linked: false,
        chat_username: null,
        digest_mode: "off",
        digest_time: "19:00",
        timezone: "UTC",
        linked_at: null,
      });
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!code) return;
    const ok = await copyTextWithFallback(code.deep_link);
    if (ok) setCopied(true);
  };

  // The Telegram bot is optional and lives entirely on the server side. While
  // the link status is unknown, or when no bot token is configured, the card
  // renders nothing at all: users should never see a feature they cannot use.
  // A linked chat is still shown even if the token was removed later, so that
  // the "unlink" button stays reachable.
  if (!status) return null;
  if (!status.configured && !status.linked) return null;

  return (
    <section
      id="telegram-digest-card"
      className="space-y-3 rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#229ed9] text-white">
          <Send className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
            {t.telegram_digest}
          </h3>
          <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.telegram_desc}
          </p>
        </div>
      </div>

      {status?.configured && !status.linked && (
        <div className="space-y-2">
          <button
            type="button"
            id="telegram-connect-btn"
            disabled={busy}
            onClick={() => void connect()}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#229ed9] px-3 py-2 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-[#1e8dbd] disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {t.telegram_connect}
          </button>
          <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.telegram_link_hint}
          </p>
          {code && (
            <div className="space-y-2 rounded-xl border border-zinc-200 p-2.5 dark:border-zinc-700">
              <a
                href={code.deep_link}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border border-zinc-300 px-3 py-2 text-[11px] font-bold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {t.telegram_open}
              </a>
              <div className="flex gap-1.5">
                <input
                  readOnly
                  value={code.deep_link}
                  onFocus={(event) => event.target.select()}
                  className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-2 font-mono text-[10px] text-zinc-700 outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                />
                <button
                  type="button"
                  onClick={() => void copy()}
                  className="inline-flex min-h-11 items-center justify-center gap-1 rounded-full border border-zinc-300 px-3 text-[10px] font-bold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? t.copied : t.telegram_copy}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {status?.linked && (
        <div className="space-y-3">
          <p className="inline-flex w-full items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2 text-[11px] font-bold text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
            <Check className="h-3.5 w-3.5" />
            {t.telegram_linked_as.replace("{name}", status.chat_username || "Telegram")}
          </p>

          <div>
            <span className="mb-1.5 block text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
              {t.telegram_mode}
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {MODES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={mode === option.value}
                  onClick={() => setMode(option.value)}
                  className={`min-h-10 rounded-full border px-2 text-[10px] font-bold transition ${
                    mode === option.value
                      ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                      : "border-zinc-200 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  }`}
                >
                  {t[option.labelKey]}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-end gap-2">
            <label className="min-w-0 flex-1 text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
              {t.telegram_time}
              <input
                type="time"
                value={time}
                onChange={(event) => setTime(event.target.value)}
                className="mt-1 block w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-semibold text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void save()}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-4 text-[11px] font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
              {saved ? t.telegram_saved : t.telegram_save}
            </button>
          </div>

          <button
            type="button"
            id="telegram-unlink-btn"
            disabled={busy}
            onClick={() => void unlink()}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border border-red-200 px-3 py-1.5 text-[10px] font-bold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/30"
            title={t.telegram_unlink_desc}
          >
            <Unlink className="h-3.5 w-3.5" />
            {t.telegram_unlink}
          </button>
        </div>
      )}

      {error && (
        <p className="rounded-lg bg-red-50 px-2.5 py-2 text-[10px] font-semibold text-red-700 dark:bg-red-950/30 dark:text-red-300">
          {error}
        </p>
      )}
    </section>
  );
};
