import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Globe2, X } from "lucide-react";
import { LANGUAGE_BY_CODE, LANGUAGE_OPTIONS } from "../i18n/languages.ts";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";

interface LanguageModalProps {
  open: boolean;
  onClose: () => void;
}

export const LanguageModal: React.FC<LanguageModalProps> = ({ open, onClose }) => {
  const { lang, setLang, t } = useThemeLanguage();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;

      const panel = panelRef.current;
      if (!panel) return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>("button:not([disabled]), [href], input, [tabindex]:not([tabindex='-1'])")
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.setTimeout(() => {
      panelRef.current?.querySelector<HTMLElement>(".language-option")?.focus();
    }, 60);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      window.clearTimeout(focusTimer);
      previouslyFocusedRef.current?.focus?.();
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      id="language-modal"
      className="fixed inset-0 z-[90] overflow-y-auto overscroll-contain bg-zinc-950/40 backdrop-blur-md"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="language-modal-title"
    >
      <div className="flex min-h-full items-center justify-center p-4">
        <div
          ref={panelRef}
          onClick={(event) => event.stopPropagation()}
          className="relative max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto overscroll-contain rounded-[32px] border border-white/70 bg-white/90 p-6 shadow-[0_32px_100px_-28px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/90"
        >
          <button
            type="button"
            id="language-modal-close"
            onClick={onClose}
            className="absolute end-4 top-4 rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 focus:outline-none dark:hover:bg-white/10 dark:hover:text-white"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>

          <div className="flex items-start gap-3 pe-8">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-lg shadow-zinc-900/20 dark:bg-zinc-100 dark:text-zinc-900">
              <Globe2 className="h-5 w-5" />
            </div>
            <div>
              <h2
                id="language-modal-title"
                className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
              >
                {t.choose_language}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.language_desc}
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {LANGUAGE_OPTIONS.map((option) => {
              const selected = option.code === lang;
              return (
                <button
                  key={option.code}
                  type="button"
                  id={`language-option-${option.code}`}
                  onClick={() => {
                    setLang(option.code);
                    onClose();
                  }}
                  aria-pressed={selected}
                  className={`language-option group flex items-center justify-between gap-3 rounded-2xl border p-3 text-start transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900/30 dark:focus-visible:ring-white/30 ${
                    selected
                      ? "border-zinc-900 bg-zinc-900 text-white shadow-lg shadow-zinc-900/15 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                      : "border-zinc-200 bg-white/80 text-zinc-900 hover:-translate-y-0.5 hover:border-zinc-400 hover:shadow-md dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-100 dark:hover:border-zinc-500"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-extrabold">{option.native}</span>
                    <span
                      className={`mt-0.5 block truncate text-[11px] font-medium ${
                        selected ? "text-white/70 dark:text-zinc-900/70" : "text-zinc-500 dark:text-zinc-400"
                      }`}
                    >
                      {option.english}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-1 font-mono text-[10px] font-bold tracking-wider ${
                        selected
                          ? "bg-white/15 text-white dark:bg-zinc-900/10 dark:text-zinc-900"
                          : "bg-zinc-100 text-zinc-500 dark:bg-zinc-700/70 dark:text-zinc-300"
                      }`}
                    >
                      {option.short}
                    </span>
                    {selected && <Check className="h-4 w-4" />}
                  </span>
                </button>
              );
            })}
          </div>

          <p className="mt-4 text-center text-[11px] font-medium text-zinc-400 dark:text-zinc-500">
            {LANGUAGE_BY_CODE[lang].native} · {LANGUAGE_BY_CODE[lang].short}
          </p>
        </div>
      </div>
    </div>,
    document.body
  );
};

interface LanguagePickerButtonProps {
  id?: string;
  className?: string;
  compact?: boolean;
}

export const LanguagePickerButton: React.FC<LanguagePickerButtonProps> = ({
  id,
  className,
  compact = false,
}) => {
  const { lang, t } = useThemeLanguage();
  const [open, setOpen] = useState(false);
  const option = LANGUAGE_BY_CODE[lang];

  return (
    <>
      <button
        id={id}
        type="button"
        onClick={() => setOpen(true)}
        className={
          className ??
          "inline-flex h-8 items-center justify-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:h-9"
        }
        title={t.choose_language}
        aria-label={t.choose_language}
        aria-haspopup="dialog"
      >
        <Globe2 className="h-3.5 w-3.5" />
        <span className={compact ? "sm:hidden" : ""}>{option.short}</span>
      </button>
      <LanguageModal open={open} onClose={() => setOpen(false)} />
    </>
  );
};
