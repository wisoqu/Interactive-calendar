import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, FileSpreadsheet, Upload, X } from "lucide-react";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import {
  MAX_CSV_ROWS,
  parseScheduleCsv,
  type ScheduleCsvRow,
} from "../../utils/scheduleCsv.ts";

interface ScheduleImportDialogProps {
  open: boolean;
  onClose: () => void;
  onImport: (rows: ScheduleCsvRow[]) => Promise<number>;
}

/**
 * CSV import with a mandatory preview. Nothing is written until the person
 * sees how many events will be created and which lines are invalid.
 */
export const ScheduleImportDialog: React.FC<ScheduleImportDialogProps> = ({
  open,
  onClose,
  onImport,
}) => {
  const { t } = useThemeLanguage();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setText("");
    setFileName(null);
    setBusy(false);
    setError(null);
    setDone(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, busy, onClose]);

  const parsed = useMemo(() => parseScheduleCsv(text), [text]);
  const preview = parsed.rows.slice(0, 8);
  const hasText = text.trim().length > 0;

  if (!open) return null;

  const pickFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    setDone(null);
    setFileName(file.name);
    try {
      const content = await file.text();
      setText(content);
    } catch {
      setError(t.error_generic);
    }
  };

  const submit = async () => {
    if (parsed.rows.length === 0 || parsed.errors.length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const count = await onImport(parsed.rows);
      setDone(count);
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
      aria-labelledby="schedule-import-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-t-[28px] border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 sm:rounded-[28px]">
        <div className="flex items-start gap-3 border-b border-zinc-200 p-4 dark:border-zinc-800">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900">
            <FileSpreadsheet className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="schedule-import-title"
              className="text-sm font-extrabold text-zinc-900 dark:text-zinc-100"
            >
              {t.schedule_import}
            </h2>
            <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.schedule_import_desc}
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

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {done !== null ? (
            <div className="space-y-3">
              <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                {t.schedule_import_done.replace("{n}", String(done))}
              </p>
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
              <label className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-zinc-50 px-3 py-3 text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800/50 dark:text-zinc-200 dark:hover:bg-zinc-800">
                <Upload className="h-4 w-4" />
                {fileName || t.schedule_import_choose}
                <input
                  type="file"
                  accept=".csv,.tsv,text/csv,text/tab-separated-values"
                  className="sr-only"
                  onChange={(event) => void pickFile(event.target.files?.[0] || null)}
                />
              </label>

              <textarea
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setDone(null);
                }}
                placeholder={t.schedule_import_format}
                rows={6}
                spellCheck={false}
                className="w-full rounded-xl border border-zinc-200 bg-white p-3 font-mono text-[11px] leading-relaxed text-zinc-800 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
              />

              <p className="text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.schedule_import_format} {t.schedule_import_limit}
              </p>

              {hasText && parsed.rows.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-extrabold text-zinc-800 dark:text-zinc-100">
                    {t.schedule_import_preview.replace("{n}", String(parsed.rows.length))}
                  </p>
                  <ul className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-zinc-200 p-2 dark:border-zinc-700">
                    {preview.map((row, index) => (
                      <li
                        key={`${row.date}-${row.start}-${index}`}
                        className="flex items-center gap-2 text-[10px] text-zinc-600 dark:text-zinc-300"
                      >
                        <span className="font-mono tabular-nums text-zinc-400">{row.date}</span>
                        <span className="font-mono tabular-nums">
                          {row.start}–{row.end}
                        </span>
                        <span className="truncate font-semibold text-zinc-800 dark:text-zinc-100">
                          {row.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {parsed.rows.length > preview.length && (
                    <p className="text-[10px] text-zinc-400">
                      +{parsed.rows.length - preview.length} / {MAX_CSV_ROWS}
                    </p>
                  )}
                </div>
              )}

              {hasText && parsed.errors.length > 0 && (
                <div className="space-y-1 rounded-xl border border-red-200 bg-red-50 p-2.5 text-[10px] font-semibold text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                  <p className="flex items-center gap-1.5 font-extrabold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {t.schedule_import_invalid}
                  </p>
                  {parsed.errors.slice(0, 6).map((line, index) => (
                    <p key={`${line}-${index}`}>{line}</p>
                  ))}
                </div>
              )}

              {hasText && parsed.rows.length === 0 && parsed.errors.length === 0 && (
                <p className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {t.schedule_import_empty}
                </p>
              )}

              {error && (
                <p className="rounded-lg bg-red-50 px-2.5 py-2 text-[10px] font-semibold text-red-700 dark:bg-red-950/30 dark:text-red-300">
                  {error}
                </p>
              )}
            </>
          )}
        </div>

        {done === null && (
          <div className="flex items-center justify-end gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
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
              id="schedule-import-confirm"
              onClick={() => void submit()}
              disabled={busy || parsed.rows.length === 0 || parsed.errors.length > 0}
              className="inline-flex min-h-11 items-center justify-center rounded-full bg-zinc-900 px-5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {busy ? t.saving : t.schedule_import_confirm}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
