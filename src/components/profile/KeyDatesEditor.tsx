import React, { useEffect, useState } from "react";
import { AlertCircle, CalendarHeart, Loader2, Plus, Trash2 } from "lucide-react";
import { ApiError, apiClient } from "../../api/client.ts";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import { localeFor } from "../../i18n/languages.ts";
import { getLocalizedApiError } from "../../utils/errorMessages.ts";
import type { KeyDate } from "../../types.ts";

function formatDate(dateAt: string, recurring: boolean, lang: ReturnType<typeof useThemeLanguage>["lang"]) {
  const date = new Date(`${dateAt}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return dateAt;
  return date.toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "long",
    ...(recurring ? {} : { year: "numeric" }),
  });
}

/** Personal key dates are private: only the signed-in account can read them. */
export const KeyDatesEditor: React.FC = () => {
  const { lang, t } = useThemeLanguage();
  const [dates, setDates] = useState<KeyDate[]>([]);
  const [title, setTitle] = useState("");
  const [dateAt, setDateAt] = useState("");
  const [recurring, setRecurring] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiClient
      .listKeyDates()
      .then((items) => {
        if (active) setDates(items);
      })
      .catch((err) => {
        if (active) setError(getLocalizedApiError(err, lang, t.error_generic));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const cleanTitle = title.trim().replace(/\s+/g, " ");
    if (!cleanTitle || !dateAt) {
      setError(t.key_date_empty);
      setSuccess(null);
      return;
    }
    if (dates.length >= 20) {
      setError(t.key_date_limit);
      setSuccess(null);
      return;
    }

    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const created = await apiClient.createKeyDate({
        title: cleanTitle,
        date_at: dateAt,
        recurring,
      });
      setDates((previous) =>
        [...previous, created].sort((a, b) => a.date_at.slice(5).localeCompare(b.date_at.slice(5)))
      );
      setTitle("");
      setDateAt("");
      setRecurring(true);
      setSuccess(t.key_date_saved);
    } catch (err) {
      if (err instanceof ApiError && err.code === "KEY_DATE_LIMIT") {
        setError(t.key_date_limit);
      } else {
        setError(getLocalizedApiError(err, lang, t.error_generic));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await apiClient.deleteKeyDate(id);
      setDates((previous) => previous.filter((item) => item.id !== id));
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      id="key-dates-section"
      className="rounded-3xl border border-zinc-200/80 bg-white/60 p-4 shadow-sm backdrop-blur-sm dark:border-zinc-700/70 dark:bg-zinc-800/40"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
          <CalendarHeart className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
            {t.key_dates_title}
          </h3>
          <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.key_dates_desc}
          </p>
        </div>
      </div>

      {loading ? (
        <p className="mt-4 flex items-center gap-2 text-xs font-semibold text-zinc-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t.chat_loading}
        </p>
      ) : (
        <ul id="key-dates-list" className="mt-4 space-y-2">
          {dates.length === 0 && (
            <li className="rounded-2xl border border-dashed border-zinc-300 px-3 py-3 text-center text-[11px] text-zinc-500 dark:border-zinc-600 dark:text-zinc-400">
              {t.key_date_empty}
            </li>
          )}
          {dates.map((item) => (
            <li
              key={item.id}
              className="flex items-center gap-3 rounded-2xl border border-zinc-200 bg-white/80 px-3 py-2.5 dark:border-zinc-700 dark:bg-zinc-900/60"
            >
              <span className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
                <span className="text-[11px] font-extrabold leading-none tabular-nums">
                  {item.date_at.slice(8, 10)}
                </span>
                <span className="mt-0.5 text-[8px] font-bold uppercase leading-none opacity-70">
                  {new Date(`${item.date_at}T00:00:00.000Z`).toLocaleDateString(localeFor(lang), {
                    month: "short",
                  })}
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                  {item.title}
                </span>
                <span className="mt-0.5 block text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {formatDate(item.date_at, item.recurring, lang)}
                  {item.recurring ? ` · ${t.key_date_recurring_short}` : ""}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleDelete(item.id)}
                className="shrink-0 rounded-full p-2 text-zinc-400 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-40 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                title={t.key_date_delete}
                aria-label={t.key_date_delete}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={handleAdd} className="mt-3 grid gap-2 sm:grid-cols-[1fr_150px_auto]">
        <input
          id="key-date-title"
          type="text"
          maxLength={80}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={t.key_date_title_label}
          className="rounded-xl border border-zinc-200 bg-white/80 px-3 py-2 text-xs font-semibold text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300"
        />
        <input
          id="key-date-date"
          type="date"
          min="1900-01-01"
          max="2100-12-31"
          value={dateAt}
          onChange={(event) => setDateAt(event.target.value)}
          aria-label={t.key_date_date_label}
          className="rounded-xl border border-zinc-200 bg-white/80 px-3 py-2 text-xs font-semibold text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300"
        />
        <button
          id="key-date-add"
          type="submit"
          disabled={busy || !title.trim() || !dateAt}
          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-2 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          {t.key_date_add}
        </button>
        <label className="flex items-center gap-2 text-[11px] font-semibold text-zinc-600 sm:col-span-3 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={recurring}
            onChange={(event) => setRecurring(event.target.checked)}
            className="h-3.5 w-3.5 rounded border-zinc-300 accent-zinc-900 dark:accent-zinc-100"
          />
          {t.key_date_recurring}
        </label>
      </form>

      {error && (
        <p role="alert" className="mt-2 flex items-start gap-1.5 text-[11px] font-semibold text-red-700 dark:text-red-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {error}
        </p>
      )}
      {success && (
        <p className="mt-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
          {success}
        </p>
      )}
    </section>
  );
};
