import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarPlus,
  CheckCircle2,
  Download,
  ExternalLink,
  FileUp,
  UploadCloud,
  X,
} from "lucide-react";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";

interface IcsImportDialogProps {
  open: boolean;
  onClose: () => void;
  onImport: (ics: string) => Promise<{ imported: number; skipped: number; total: number }>;
}

/** Google's public export entry point; it starts the .ics download. */
export const GOOGLE_CALENDAR_EXPORT_URL =
  "https://calendar.google.com/calendar/exporticalzip";

function countEvents(raw: string): number {
  return (raw.match(/BEGIN:VEVENT/gi) || []).length;
}

/**
 * Google Calendar exports an ICS archive, not a link, so the flow is:
 * download the file in a new tab, come back, then paste it or drop it here.
 */
export const IcsImportDialog: React.FC<IcsImportDialogProps> = ({
  open,
  onClose,
  onImport,
}) => {
  const { t } = useThemeLanguage();
  const [raw, setRaw] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number; skipped: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    setRaw("");
    setFileName(null);
    setDragging(false);
    setBusy(false);
    setError(null);
    setResult(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onClose]);

  const eventCount = useMemo(() => countEvents(raw), [raw]);

  if (!open) return null;

  const readFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size > 2 * 1024 * 1024) {
      setError(t.ics_too_large);
      return;
    }
    if (!/\.ics$/i.test(file.name) && file.type !== "text/calendar") {
      setError(t.ics_wrong_file);
      return;
    }
    try {
      const text = await file.text();
      setRaw(text);
      setFileName(file.name);
    } catch {
      setError(t.error_generic);
    }
  };

  const submit = async () => {
    if (!raw.trim() || eventCount === 0) return;
    setBusy(true);
    setError(null);
    try {
      const response = await onImport(raw);
      setResult({ imported: response.imported, skipped: response.skipped });
    } catch (err) {
      setError(err instanceof Error ? err.message : t.error_generic);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ics-import-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[28px] border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-[28px]">
        <div className="flex items-start gap-3 border-b border-zinc-200 p-4 dark:border-zinc-800">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1a73e8] text-white">
            <CalendarPlus className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="ics-import-title"
              className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100"
            >
              {t.ics_import_title}
            </h2>
            <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.ics_import_desc}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          {result ? (
            <div className="space-y-4 text-center">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
              <p className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100">
                {t.ics_import_done.replace("{n}", String(result.imported))}
              </p>
              {result.skipped > 0 && (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {t.ics_import_skipped.replace("{n}", String(result.skipped))}
                </p>
              )}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-zinc-900 px-4 text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-900"
              >
                {t.close}
              </button>
            </div>
          ) : (
            <>
              <ol className="space-y-3">
                <li className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-[10px] font-extrabold text-white dark:bg-zinc-100 dark:text-zinc-900">
                    1
                  </span>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                      {t.ics_step_one_title}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {t.ics_step_one_help}
                    </p>
                    <a
                      id="ics-google-export-link"
                      href={GOOGLE_CALENDAR_EXPORT_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[#1a73e8] px-4 text-[11px] font-extrabold text-white shadow-sm transition hover:bg-[#1765cc]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {t.ics_google_button}
                    </a>
                  </div>
                </li>
                <li className="flex gap-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-[10px] font-extrabold text-white dark:bg-zinc-100 dark:text-zinc-900">
                    2
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
                      {t.ics_step_two_title}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      {t.ics_step_two_help}
                    </p>
                  </div>
                </li>
              </ol>

              <div
                data-testid="ics-drop-zone"
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  void readFile(event.dataTransfer.files?.[0] || null);
                }}
                className={`rounded-2xl border-2 border-dashed px-4 py-5 text-center transition ${
                  dragging
                    ? "border-[#1a73e8] bg-blue-50 dark:bg-blue-950/30"
                    : "border-zinc-300 bg-zinc-50/70 dark:border-zinc-700 dark:bg-zinc-800/40"
                }`}
              >
                <UploadCloud className="mx-auto h-7 w-7 text-zinc-400" />
                <p className="mt-1.5 text-xs font-bold text-zinc-800 dark:text-zinc-100">
                  {t.ics_drop_title}
                </p>
                <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                  {t.ics_drop_help}
                </p>
                <label className="mt-2 inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-zinc-300 bg-white px-4 text-[11px] font-bold text-zinc-800 hover:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700">
                  <FileUp className="h-3.5 w-3.5" />
                  {fileName || t.ics_choose_file}
                  <input
                    type="file"
                    accept=".ics,text/calendar"
                    className="sr-only"
                    onChange={(event) => {
                      void readFile(event.target.files?.[0] || null);
                      event.target.value = "";
                    }}
                  />
                </label>
              </div>

              <div>
                <label
                  htmlFor="ics-paste-field"
                  className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
                >
                  <span>{t.ics_paste_label}</span>
                  {eventCount > 0 && (
                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                      {t.ics_events_found.replace("{n}", String(eventCount))}
                    </span>
                  )}
                </label>
                <textarea
                  id="ics-paste-field"
                  value={raw}
                  onChange={(event) => {
                    setRaw(event.target.value);
                    setFileName(null);
                    setResult(null);
                  }}
                  rows={6}
                  spellCheck={false}
                  placeholder={t.ics_paste_placeholder}
                  className="w-full rounded-xl border border-zinc-200 bg-white p-3 font-mono text-[10px] leading-relaxed text-zinc-800 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                />
              </div>

              {raw.trim() && eventCount === 0 && (
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
                  <Download className="mr-1 inline h-3.5 w-3.5" />
                  {t.ics_no_events}
                </p>
              )}

              {error && (
                <p className="flex items-start gap-1.5 rounded-xl bg-red-50 px-3 py-2 text-[11px] font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {error}
                </p>
              )}
            </>
          )}
        </div>

        {!result && (
          <div className="flex items-center justify-between gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
            <p className="hidden text-[10px] text-zinc-400 dark:text-zinc-500 sm:block">
              {t.ics_privacy_hint}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="min-h-11 rounded-full border border-zinc-200 px-4 text-xs font-bold text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                id="ics-import-confirm"
                onClick={() => void submit()}
                disabled={busy || eventCount === 0}
                className="inline-flex min-h-11 items-center justify-center rounded-full bg-zinc-900 px-5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {busy ? t.saving : t.ics_import_confirm.replace("{n}", String(eventCount))}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
