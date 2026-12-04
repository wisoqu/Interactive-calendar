import React, { useEffect, useState } from "react";
import { CalendarPlus, Check, Copy, Download, ExternalLink, Link2, RefreshCw, Trash2 } from "lucide-react";
import { apiClient, type CalendarFeedInfo } from "../../api/client.ts";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../../utils/errorMessages.ts";
import { copyTextWithFallback } from "../../utils/clipboard.ts";

export function googleCalendarUrlFor(feedUrl: string): string {
  if (!feedUrl) return "";
  const webcalUrl = feedUrl.replace(/^https?:\/\//, "webcal://");
  return `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcalUrl)}`;
}

interface CalendarFeedCardProps {
  /** Render as a collapsible block so it fits the calendar page without noise. */
  collapsible?: boolean;
}

export const CalendarFeedCard: React.FC<CalendarFeedCardProps> = ({ collapsible = false }) => {
  const { lang, t } = useThemeLanguage();
  const [feed, setFeed] = useState<CalendarFeedInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    apiClient
      .getCalendarFeed()
      .then((info) => {
        if (active) setFeed(info);
      })
      .catch(() => {
        if (active) setFeed({ token: null, path: null, url: null });
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const feedUrl = (() => {
    if (!feed?.url) return "";
    try {
      return new URL(feed.url, window.location.origin).toString();
    } catch {
      return feed.url;
    }
  })();

  const googleCalendarUrl = googleCalendarUrlFor(feedUrl);
  const downloadUrl = feedUrl
    ? `${feedUrl}${feedUrl.includes("?") ? "&" : "?"}download=1`
    : "";

  const createFeed = async (rotate: boolean) => {
    setLoading(true);
    setMessage(null);
    try {
      const info = await apiClient.createCalendarFeed(rotate);
      setFeed(info);
      if (rotate) setMessage(t.calendar_feed_rotated);
    } catch (err) {
      setMessage(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setLoading(false);
    }
  };

  const copyFeed = async () => {
    if (!feedUrl) return;
    const ok = await copyTextWithFallback(feedUrl);
    if (ok) setCopied(true);
  };

  const deleteFeed = async () => {
    setLoading(true);
    setMessage(null);
    try {
      await apiClient.deleteCalendarFeed();
      setFeed({ token: null, path: null, url: null });
    } catch (err) {
      setMessage(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setLoading(false);
    }
  };

  const body = (
    <>
      <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        {t.calendar_feed_desc}
      </p>

      {feedUrl ? (
        <>
          <a
            id="calendar-google-link"
            href={googleCalendarUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#1a73e8] px-3 py-2.5 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-[#1765cc]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {t.calendar_google_add}
          </a>
          <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.calendar_google_hint}
          </p>
          <a
            id="calendar-download-link"
            href={downloadUrl}
            download="interactive-calendar.ics"
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-zinc-300 bg-white px-3 py-2 text-[11px] font-bold text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            <Download className="h-3.5 w-3.5" />
            {t.calendar_download}
          </a>
          <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
            {t.calendar_download_hint}
          </p>
          <details className="rounded-xl border border-zinc-200 dark:border-zinc-700">
            <summary className="cursor-pointer px-2.5 py-2 text-[10px] font-bold text-zinc-500 dark:text-zinc-400">
              {t.calendar_feed_copy}
            </summary>
            <div className="space-y-2 p-2.5 pt-0">
              <input
                id="calendar-feed-url"
                readOnly
                value={feedUrl}
                onFocus={(event) => event.target.select()}
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-2 font-mono text-[10px] text-zinc-700 outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
              />
              <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => void copyFeed()}
              className="inline-flex items-center justify-center gap-1.5 rounded-full border border-zinc-300 bg-white px-3 py-2 text-[11px] font-bold text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? t.copied : t.calendar_feed_copy}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void createFeed(true)}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-zinc-300 bg-white px-3 py-2 text-[11px] font-bold text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              {t.calendar_feed_rotate}
            </button>
          </div>
            </div>
          </details>
          <button
            type="button"
            disabled={loading}
            onClick={() => void deleteFeed()}
            className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full border border-red-200 px-3 py-1.5 text-[10px] font-bold text-red-600 transition hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950/30"
          >
            <Trash2 className="h-3 w-3" />
            {t.calendar_feed_delete}
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={loading}
          onClick={() => void createFeed(false)}
          className="inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-3 py-2 text-[11px] font-bold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          <CalendarPlus className="h-3.5 w-3.5" />
          {t.calendar_feed_create}
        </button>
      )}

      {message && (
        <p className="rounded-lg bg-zinc-100 px-2.5 py-2 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {message}
        </p>
      )}
      <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        {t.calendar_feed_hint}
      </p>
    </>
  );

  if (collapsible) {
    return (
      <details
        id="calendar-feed-card"
        className="rounded-[24px] border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 print:hidden"
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <Link2 className="h-3.5 w-3.5" />
          </span>
          {t.calendar_feed}
          <span className="ms-auto text-[10px] font-semibold text-zinc-400">
            {feedUrl ? "ICS" : "+"}
          </span>
        </summary>
        <div className="mt-3 space-y-3">{body}</div>
      </details>
    );
  }

  return (
    <section
      id="calendar-feed-card"
      className="space-y-3 rounded-[26px] border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
          <Link2 className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
            {t.calendar_feed}
          </h3>
        </div>
      </div>
      {body}
    </section>
  );
};
