import React, { useState } from "react";
import {
  ChevronDown,
  Info,
  Link2,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { CalendarSource } from "../../types.ts";
import type { Translations } from "../../store/ThemeLanguageContext.tsx";
import { eventColorOption } from "../../utils/eventColors.ts";
import { subscriptionErrorText } from "../../utils/subscriptionError.ts";
import { localeFor, type Language } from "../../i18n/languages.ts";

interface CalendarSourcesCardProps {
  sources: CalendarSource[];
  lang: Language;
  t: Translations;
  busyId?: string | null;
  error?: string | null;
  onAdd: (url: string, name: string) => Promise<void>;
  onSync: (sourceId: string) => Promise<void>;
  onDelete: (sourceId: string) => Promise<void>;
}

function formatWhen(iso: string | null, lang: Language): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(localeFor(lang), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Read-only calendar subscriptions.
 *
 * The whole flow is "paste one link, press one button": the server syncs
 * immediately, then refreshes every 30 minutes in the background. No OAuth app,
 * no file download, no repeated manual work. The link is a secret, so the card
 * says that once and never shows the address again after adding it.
 */
export const CalendarSourcesCard: React.FC<CalendarSourcesCardProps> = ({
  sources,
  lang,
  t,
  busyId = null,
  error = null,
  onAdd,
  onSync,
  onDelete,
}) => {
  // Collapsed on arrival: the calendar is the page, subscriptions are a
  // setting. An empty form used to greet every visit before the schedule.
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!url.trim()) {
      setLocalError(t.subscription_error_hint);
      return;
    }
    setAdding(true);
    setLocalError(null);
    try {
      await onAdd(url.trim(), name.trim());
      setUrl("");
      setName("");
    } catch (err) {
      setLocalError(err instanceof Error && err.message ? err.message : t.error_generic);
    } finally {
      setAdding(false);
    }
  };

  return (
    <section className="rounded-[24px] border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex min-h-12 w-full items-center justify-between gap-2 px-4 py-3 text-left"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Link2 className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400" />
          <span className="truncate text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
            {t.subscriptions_title}
          </span>
          {sources.length > 0 && (
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-bold tabular-nums text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
              {sources.length}
            </span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-zinc-400 transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.subscriptions_hint}
          </p>

          {sources.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-300 px-3 py-3 text-center text-[11px] font-semibold text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
              {t.subscription_empty}
            </p>
          ) : (
            <ul className="space-y-2">
              {sources.map((source) => {
                const color = eventColorOption(source.color);
                const busy = busyId === source.id;
                const failed = source.last_sync_status === "error";
                const errorDetail = failed
                  ? `${t.subscription_error} · ${
                      subscriptionErrorText(source.last_error, t) ?? t.subscription_error_hint
                    }${
                      source.last_error && source.last_error !== "SYNC_FAILED"
                        ? ` (${source.last_error})`
                        : ""
                    }`
                  : "";
                return (
                  <li
                    key={source.id}
                    className="flex items-center gap-2 rounded-xl border border-zinc-100 px-2.5 py-2 dark:border-zinc-800"
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color.hex }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-bold text-zinc-900 dark:text-zinc-100">
                        {source.name}
                      </p>
                      <p
                        className={`truncate text-[10px] font-semibold ${
                          failed
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-zinc-500 dark:text-zinc-400"
                        }`}
                      >
                        {failed
                          ? errorDetail
                          : source.last_synced_at
                            ? t.subscription_last_sync.replace(
                                "{when}",
                                formatWhen(source.last_synced_at, lang)
                              )
                            : t.subscription_never_synced}
                        {` · ${source.event_count}`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onSync(source.id)}
                      disabled={busy}
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      title={t.subscription_sync}
                      aria-label={t.subscription_sync}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDelete(source.id)}
                      disabled={busy}
                      className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-rose-600 transition hover:bg-rose-50 disabled:opacity-40 dark:text-rose-300 dark:hover:bg-rose-950/40"
                      title={t.delete}
                      aria-label={t.delete}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <form onSubmit={submit} className="space-y-2">
            <label htmlFor="ics-url" className="sr-only">
              {t.subscription_url}
            </label>
            <input
              id="ics-url"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"
              className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500"
            />
            <div className="flex gap-2">
              <input
                type="text"
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                placeholder={t.subscription_name}
                aria-label={t.subscription_name}
                className="block min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:placeholder-zinc-500"
              />
              <button
                type="submit"
                disabled={adding || !url.trim()}
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-zinc-900 px-3 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {adding ? t.saving : t.subscription_add}
              </button>
            </div>
          </form>

          {(() => {
            const message = localError || (error ? subscriptionErrorText(error, t) || error : null);
            if (!message) return null;
            return (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-200"
              >
                {message}
              </p>
            );
          })()}

          <details className="rounded-xl bg-zinc-50 px-3 py-2 dark:bg-zinc-800/60">
            <summary className="flex cursor-pointer items-center gap-1.5 text-[11px] font-bold text-zinc-700 dark:text-zinc-200">
              <Info className="h-3.5 w-3.5" />
              {t.how_to_get_ics}
            </summary>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-300">
              <li>{t.how_to_get_ics_google}</li>
              <li>{t.how_to_get_ics_outlook}</li>
              <li>{t.how_to_get_ics_other}</li>
            </ul>
          </details>

          <p className="flex items-start gap-1.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
            {t.subscription_secret_warning}
          </p>
        </div>
      )}
    </section>
  );
};
