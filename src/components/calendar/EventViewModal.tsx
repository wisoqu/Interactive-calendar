import React, { useEffect } from "react";
import { Clock, X } from "lucide-react";
import type { CalendarEvent } from "../../types.ts";
import type { Language, Translations } from "../../store/ThemeLanguageContext.tsx";

interface EventViewModalProps {
  event: CalendarEvent | null;
  lang: Language;
  t: Translations;
  onClose: () => void;
}

export const EventViewModal: React.FC<EventViewModalProps> = ({ event, lang, t, onClose }) => {
  useEffect(() => {
    if (!event) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [event, onClose]);

  if (!event) return null;

  const locale = lang === "ru" ? "ru-RU" : "en-US";

  return (
    <div
      id="event-details-overlay"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/45 p-4 backdrop-blur-md"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-md space-y-4 rounded-[28px] border border-white/70 bg-white/85 p-6 text-zinc-900 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85 dark:text-zinc-100"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 focus:outline-none dark:hover:bg-white/10 dark:hover:text-zinc-100"
          aria-label="Close"
        >
          <X className="h-5 w-5" />
        </button>

        <h3 className="text-lg font-extrabold tracking-tight pr-6">{event.title}</h3>

        <div className="space-y-1.5 rounded-2xl border border-zinc-200/80 bg-white/60 px-3 py-3 text-xs text-zinc-600 dark:border-zinc-700/70 dark:bg-zinc-800/40 dark:text-zinc-300">
          <div className="flex items-center gap-2 font-mono tabular-nums font-semibold">
            <Clock className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
            <span>
              {new Date(event.starts_at).toLocaleString(locale, {
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
              {" — "}
              {new Date(event.ends_at).toLocaleString(locale, {
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          </div>
          <div className="text-zinc-500 dark:text-zinc-400">
            {t.by}:{" "}
            <span className="font-semibold text-zinc-800 dark:text-zinc-200">
              {event.creator_username}
            </span>
          </div>
        </div>

        <p className="text-sm text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap leading-relaxed">
          {event.description || (lang === "ru" ? "Описание отсутствует." : "No description provided.")}
        </p>

        <div className="flex justify-end pt-2">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded-2xl bg-zinc-900 px-5 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {lang === "ru" ? "Закрыть" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
};
