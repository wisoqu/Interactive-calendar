import React, { useEffect, useRef, useState } from "react";
import { AlertCircle, Download, ImagePlus, Loader2, Trash2, X } from "lucide-react";
import type { ClassScheduleImage } from "../../types.ts";
import type { Translations } from "../../store/ThemeLanguageContext.tsx";
import { imageFileFromTransfer, prepareImageDataUrl } from "../../utils/imageUpload.ts";
import { formatLocalDatePart } from "../../utils/calendarDate.ts";

interface SchedulePhotoDialogProps {
  open: boolean;
  date: Date;
  image: ClassScheduleImage | null;
  canManage: boolean;
  t: Translations;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onUpload: (dateAt: string, dataUrl: string) => Promise<void>;
  onDelete: (image: ClassScheduleImage) => Promise<void>;
}

export const SchedulePhotoDialog: React.FC<SchedulePhotoDialogProps> = ({
  open,
  date,
  image,
  canManage,
  t,
  busy,
  error,
  onClose,
  onUpload,
  onDelete,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [dateAt, setDateAt] = useState(formatLocalDatePart(date));
  const [preview, setPreview] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDateAt(formatLocalDatePart(date));
    setPreview(null);
    setLocalError(null);
  }, [open, date]);

  if (!open) return null;

  const applyFile = async (file: File) => {
    setLocalError(null);
    setLocalBusy(true);
    try {
      setPreview(await prepareImageDataUrl(file));
    } catch {
      setLocalError(t.chat_photo_too_large);
    } finally {
      setLocalBusy(false);
    }
  };

  const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void applyFile(file);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    if (!canManage) return;
    const file = imageFileFromTransfer(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    if (!busy && !localBusy) void applyFile(file);
  };

  const submit = async () => {
    if (!preview) return;
    setLocalError(null);
    try {
      await onUpload(dateAt, preview);
      setPreview(null);
    } catch {
      // The parent exposes the localized API error through `error`.
    }
  };

  return (
    <div
      id="schedule-photo-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={t.schedule_title}
      onPaste={handlePaste}
      className="fixed inset-0 z-[95] flex items-stretch justify-center bg-zinc-950/60 backdrop-blur-sm sm:items-center sm:p-6"
    >
      <div className="h-[100dvh] w-full overflow-y-auto bg-white p-4 dark:bg-zinc-900 sm:h-auto sm:max-h-[92vh] sm:max-w-xl sm:rounded-[30px] sm:border sm:border-zinc-200 sm:p-6 sm:shadow-2xl dark:sm:border-zinc-700">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
              {t.schedule_title}
            </h2>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.schedule_upload_hint}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-white"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {(error || localError) && (
          <p
            role="alert"
            className="mb-3 flex items-start gap-1.5 rounded-2xl border border-red-200 bg-red-50 px-3 py-2.5 text-[11px] font-semibold text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {error || localError}
          </p>
        )}

        {canManage && (
          <label className="mb-3 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
            {t.key_date_date_label}
            <input
              type="date"
              value={dateAt}
              onChange={(event) => setDateAt(event.target.value)}
              className="mt-1 block w-full rounded-xl border border-zinc-200 bg-white/80 px-3 py-2.5 text-sm font-medium text-zinc-900 outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100"
            />
          </label>
        )}

        <div
          className="overflow-hidden rounded-3xl border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800/50"
          onDoubleClick={() => {
            if (canManage && !busy && !localBusy) fileRef.current?.click();
          }}
          title={canManage ? t.paste_photo_hint : undefined}
        >
          {preview || image ? (
            <img
              src={preview || image?.image_url || ""}
              alt={t.schedule_label}
              className="max-h-[52vh] w-full select-none object-contain"
            />
          ) : (
            <div className="flex h-48 flex-col items-center justify-center gap-2 text-zinc-400">
              <ImagePlus className="h-7 w-7" />
              <span className="text-[11px] font-bold">{t.schedule_empty}</span>
            </div>
          )}
        </div>
        {canManage && (
          <p className="mt-2 text-[10px] leading-relaxed text-zinc-400 dark:text-zinc-500">
            {t.paste_photo_hint}
          </p>
        )}

        {canManage && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              id="schedule-photo-input"
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={handleFile}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy || localBusy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              {localBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
              {t.schedule_add}
            </button>
            {preview && (
              <button
                id="schedule-photo-upload"
                type="button"
                onClick={submit}
                disabled={busy || localBusy || !dateAt}
                className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-900 px-3 py-2.5 text-xs font-bold text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {busy ? t.saving : t.save}
              </button>
            )}
            {image && (
              <>
                <a
                  href={`${image.image_url}?download=1`}
                  download
                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t.chat_photo_download}
                </a>
                <button
                  type="button"
                  onClick={() => onDelete(image)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-50 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t.schedule_delete}
                </button>
              </>
            )}
          </div>
        )}
        {!canManage && (
          <p className="mt-3 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
            {t.schedule_only_admins}
          </p>
        )}
      </div>
    </div>
  );
};
