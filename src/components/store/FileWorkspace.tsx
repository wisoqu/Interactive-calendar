import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  ClipboardPaste,
  Download,
  FileImage,
  FileText,
  FolderOpen,
  Link2,
  List as ListIcon,
  Loader2,
  Plus,
  RotateCcw,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import type { StoreFile } from "../../types.ts";
import { ApiError, apiClient } from "../../api/client.ts";
import { useAuth } from "../../store/AuthContext.tsx";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import type { Translations } from "../../i18n/types.ts";
import { localeFor } from "../../i18n/languages.ts";
import { getLocalizedApiError } from "../../utils/errorMessages.ts";
import {
  clipboardFileName,
  extractClipboardUrl,
  firstClipboardFile,
  normalizeClipboardFile,
} from "../../utils/clipboard.ts";

import { ConfirmModal, type ConfirmModalState } from "../ConfirmModal.tsx";
import { NoticeModal, type NoticeModalState } from "../NoticeModal.tsx";

// Matter.js is only needed when the cube view is open; keep it out of the
// initial bundle so opening a calendar on a phone stays fast.
const FilePhysicsSpace = React.lazy(async () => {
  const module = await import("./FilePhysicsSpace.tsx");
  return { default: module.FilePhysicsSpace };
});

/** Mirrors the server allowlist so a wrong file is rejected before upload. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const ALLOWED_EXTENSIONS = /\.(pdf|png|jpe?g|docx|xlsx|pptx|txt|csv)$/i;

interface FileWorkspaceProps {
  classroomId: string;
  role: string;
  t: Translations;
  onCountChange?: (count: number) => void;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/** Safari/Chrome can put a WebP or GIF on the clipboard; the server stores PNG/JPEG. */
async function prepareClipboardFile(file: File, index = 0): Promise<File> {
  const normalized = normalizeClipboardFile(file, index);
  if (normalized.type === "image/png" || normalized.type === "image/jpeg") return normalized;
  if (!normalized.type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return normalized;
  }
  try {
    const bitmap = await createImageBitmap(normalized);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) return normalized;
    context.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png")
    );
    if (!blob) return normalized;
    return new File([blob], clipboardFileName("", "image/png", index), {
      type: "image/png",
      lastModified: Date.now(),
    });
  } catch {
    return normalized;
  }
}

export const FileWorkspace: React.FC<FileWorkspaceProps> = ({
  classroomId,
  role,
  t,
  onCountChange,
}) => {
  const { user } = useAuth();
  const { lang } = useThemeLanguage();
  const [files, setFiles] = useState<StoreFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [mode, setMode] = useState<"file" | "link">("file");
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<NoticeModalState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);
  const [layout, setLayout] = useState<"cubes" | "list">("cubes");
  const [shakeSignal, setShakeSignal] = useState(0);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [pasteFieldOpen, setPasteFieldOpen] = useState(false);
  const [cubeCount, setCubeCount] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const list = await apiClient.listStoreFiles(classroomId, signal);
        if (!signal?.aborted) setFiles(list);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) return;
        if (!signal?.aborted) {
          setNotice({
            variant: "error",
            title: t.error_generic,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [classroomId, lang, t.error_generic]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    onCountChange?.(files.length);
  }, [files.length, onCountChange]);

  const chooseFile = useCallback(
    (picked: File | null, suggestedTitle?: string) => {
      if (!picked) return;
      setError(null);
      if (picked.size > MAX_FILE_BYTES) {
        setError(t.store_file_too_large);
        return;
      }
      if (!ALLOWED_EXTENSIONS.test(picked.name)) {
        setError(t.store_file_unsupported);
        return;
      }
      setFile(picked);
      setMode("file");
      setFormOpen(true);
      setPasteFieldOpen(false);
      setTitle((current) =>
        current.trim() ? current : suggestedTitle || picked.name.replace(/\.[^.]+$/, "").slice(0, 120)
      );
    },
    [t.store_file_too_large, t.store_file_unsupported]
  );

  const openLinkForm = useCallback((value: string) => {
    setError(null);
    setUrl(value);
    setMode("link");
    setFormOpen(true);
    setPasteFieldOpen(false);
    try {
      const suggested = new URL(value).hostname.replace(/^www\./, "").slice(0, 120);
      setTitle((current) => (current.trim() ? current : suggested));
    } catch {
      /* The submit handler reports an invalid link. */
    }
  }, []);

  /** Handles text/URI-list links and clipboard files from paste or drop. */
  const processClipboardData = useCallback(
    (data: DataTransfer | null | undefined): boolean => {
      if (!data) return false;
      const file = firstClipboardFile(data);
      if (file) {
        void prepareClipboardFile(file)
          .then((prepared) => chooseFile(prepared, t.store_pasted_file))
          .catch(() => setError(t.store_file_unsupported));
        return true;
      }
      for (const type of ["text/uri-list", "text/plain", "text/html"]) {
        const found = extractClipboardUrl(data.getData(type));
        if (found) {
          openLinkForm(found);
          return true;
        }
      }
      return false;
    },
    [chooseFile, openLinkForm, t.store_file_unsupported, t.store_pasted_file]
  );

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null;
      // Let the browser paste into form fields; a modal owns the shortcut otherwise.
      if (
        target &&
        typeof target.closest === "function" &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;
      if (processClipboardData(event.clipboardData)) event.preventDefault();
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [processClipboardData]);

  const pasteFromClipboard = async () => {
    if (pasteBusy) return;
    setError(null);
    setPasteBusy(true);
    let handled = false;
    try {
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (clipboard?.read) {
        try {
          const items = await clipboard.read();
          for (let index = 0; index < items.length && !handled; index += 1) {
            const item = items[index];
            const fileType = item.types.find(
              (type) => type.startsWith("image/") || type === "application/pdf"
            );
            if (fileType) {
              const blob = await item.getType(fileType);
              const prepared = await prepareClipboardFile(
                new File([blob], clipboardFileName("", fileType, index), { type: fileType }),
                index
              );
              chooseFile(prepared, t.store_pasted_file);
              handled = true;
              break;
            }
            if (item.types.includes("text/plain")) {
              const text = await (await item.getType("text/plain")).text();
              const found = extractClipboardUrl(text);
              if (found) {
                openLinkForm(found);
                handled = true;
              }
            }
          }
        } catch {
          /* Permission denied or an unsupported clipboard item; try readText. */
        }
      }
      if (!handled && clipboard?.readText) {
        try {
          const text = await clipboard.readText();
          const found = extractClipboardUrl(text);
          if (found) {
            openLinkForm(found);
            handled = true;
          }
        } catch {
          /* Ignore and offer the manual paste field below. */
        }
      }
      if (!handled) {
        setPasteFieldOpen(true);
        setError(t.store_paste_empty);
      }
    } catch {
      setPasteFieldOpen(true);
      setError(t.store_paste_empty);
    } finally {
      setPasteBusy(false);
    }
  };

  const resetForm = () => {
    setFile(null);
    setTitle("");
    setDescription("");
    setUrl("");
    setError(null);
    setFormOpen(false);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const cleanTitle = title.trim() || (mode === "link" ? url.trim() : file?.name || "");
    if (!cleanTitle) {
      setError(t.store_title_required);
      return;
    }
    if (mode === "file" && !file) {
      setError(t.store_choose_file);
      return;
    }
    if (mode === "link" && !/^https?:\/\//i.test(url.trim())) {
      setError(t.store_link_invalid);
      return;
    }

    setBusy(true);
    try {
      const created =
        mode === "link"
          ? await apiClient.createStoreFile(classroomId, {
              kind: "link",
              title: cleanTitle,
              description: description.trim() || null,
              url: url.trim(),
            })
          : await apiClient.createStoreFile(classroomId, {
              kind: "file",
              title: cleanTitle,
              description: description.trim() || null,
              data_url: await readAsDataUrl(file!),
              file_name: file!.name,
              mime_type: file!.type,
            });
      setFiles((previous) => [created, ...previous]);
      resetForm();
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setBusy(false);
    }
  };

  const requestDelete = (entry: StoreFile) => {
    setConfirmState({
      title: t.store_delete,
      message: t.store_delete_confirm.replace("{title}", entry.title),
      confirmLabel: t.store_delete,
      onConfirm: async () => {
        try {
          await apiClient.deleteStoreFile(classroomId, entry.id);
          setFiles((previous) => previous.filter((item) => item.id !== entry.id));
        } catch (err) {
          setNotice({
            variant: "error",
            title: t.error_generic,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        }
      },
    });
  };

  const canDelete = (entry: StoreFile) =>
    entry.uploader_id === user?.id || role === "owner" || role === "admin";

  const expiryLabel = (entry: StoreFile) => {
    const remainingMs = new Date(entry.expires_at).getTime() - Date.now();
    const days = Math.max(0, Math.ceil(remainingMs / 86_400_000));
    return t.store_expires_in.replace("{n}", String(days));
  };

  const shownCubeCount = cubeCount > 0 ? cubeCount : files.length;

  const openEntry = (entry: StoreFile) => {
    const href = entry.kind === "link" ? entry.url : entry.content_url;
    if (href) window.open(href, "_blank", "noopener,noreferrer");
  };

  return (
    <div id="store-files-view" className="space-y-4">
      <div
        data-testid="store-drop-zone"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          // Dropping a link from a browser address bar or another page puts
          // text/uri-list on the dataTransfer, not a File object.
          processClipboardData(event.dataTransfer);
        }}
        className={`rounded-[26px] border-2 border-dashed p-5 text-center transition ${
          dragging
            ? "border-zinc-900 bg-zinc-100/80 dark:border-zinc-100 dark:bg-zinc-800/80"
            : "border-zinc-300 bg-white/70 dark:border-zinc-700 dark:bg-zinc-900/50"
        }`}
      >
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900">
          <UploadCloud className="h-5 w-5" />
        </div>
        <h2 className="mt-2.5 text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
          {t.store_drop_title}
        </h2>
        <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {t.store_drop_help}
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-zinc-900 px-4 text-xs font-bold text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.store_add_file}
          </button>
          <button
            type="button"
            onClick={() => openLinkForm("")}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-300 bg-white px-4 text-xs font-bold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <Link2 className="h-3.5 w-3.5" />
            {t.store_add_link}
          </button>
          <button
            type="button"
            id="store-paste-button"
            onClick={() => void pasteFromClipboard()}
            disabled={pasteBusy}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-900/15 bg-zinc-100 px-4 text-xs font-bold text-zinc-800 transition hover:bg-zinc-200 disabled:opacity-60 dark:border-zinc-100/20 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            {pasteBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ClipboardPaste className="h-3.5 w-3.5" />
            )}
            {t.paste_from_clipboard}
          </button>
        </div>
        {pasteFieldOpen && (
          <div className="mx-auto mt-2 flex max-w-md items-center gap-1.5">
            <input
              id="store-paste-input"
              autoFocus
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              onPaste={(event) => {
                if (processClipboardData(event.clipboardData)) event.preventDefault();
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                const found = extractClipboardUrl(url);
                if (found) openLinkForm(found);
                else setError(t.store_paste_empty);
              }}
              placeholder="https://"
              aria-label={t.store_link_url}
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-zinc-200 bg-white px-3 text-base text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 sm:text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <button
              type="button"
              onClick={() => {
                const found = extractClipboardUrl(url);
                if (found) openLinkForm(found);
                else setError(t.store_paste_empty);
              }}
              className="min-h-11 rounded-xl bg-zinc-900 px-3 text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              {t.store_add_link}
            </button>
          </div>
        )}
        <p className="mx-auto mt-2 max-w-md text-[10px] leading-relaxed text-zinc-400 dark:text-zinc-500">
          {t.store_paste_hint}
        </p>
        <p className="mt-1 text-[10px] font-semibold text-zinc-400 dark:text-zinc-500">
          {t.store_retention_hint}
        </p>
        <input
          ref={inputRef}
          type="file"
          className="sr-only"
          accept=".pdf,.png,.jpg,.jpeg,.docx,.xlsx,.pptx,.txt,.csv"
          onChange={(event) => {
            chooseFile(event.target.files?.[0] || null);
            event.target.value = "";
          }}
        />
      </div>

      {formOpen && (
        <form
          onSubmit={submit}
          className="space-y-3 rounded-[24px] border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                {mode === "link" ? t.store_add_link : t.store_add_file}
              </h3>
              <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                {mode === "link" ? t.store_link_help : t.store_file_help}
              </p>
            </div>
            <button
              type="button"
              onClick={resetForm}
              disabled={busy}
              className="flex h-9 w-9 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
              aria-label={t.close}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {mode === "file" && file && (
            <div className="flex items-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 dark:border-zinc-700 dark:bg-zinc-800/60">
              <FileText className="h-4 w-4 shrink-0 text-zinc-500" />
              <span className="min-w-0 flex-1 truncate text-xs font-bold text-zinc-800 dark:text-zinc-200">
                {file.name}
              </span>
              <span className="shrink-0 text-[10px] font-semibold tabular-nums text-zinc-400">
                {formatSize(file.size)}
              </span>
            </div>
          )}

          {mode === "link" && (
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                {t.store_link_url}
              </span>
              <input
                id="store-link-url"
                type="url"
                required
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://"
                className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </label>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                {t.store_title_label}
              </span>
              <input
                id="store-file-title"
                type="text"
                maxLength={120}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={t.store_title_placeholder}
                className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-zinc-700 dark:text-zinc-300">
                {t.store_description_label}
              </span>
              <input
                id="store-file-description"
                type="text"
                maxLength={1000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t.store_description_placeholder}
                className="block w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
              />
            </label>
          </div>

          {error && (
            <p className="flex items-center gap-1.5 rounded-xl bg-red-50 px-3 py-2 text-[11px] font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={resetForm}
              disabled={busy}
              className="min-h-11 rounded-full border border-zinc-200 px-4 text-xs font-bold text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              id="store-file-submit"
              disabled={busy}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-zinc-900 px-5 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {busy ? t.saving : t.store_add}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <div
              key={index}
              className="h-32 animate-pulse rounded-[22px] border border-zinc-200 bg-white/60 dark:border-zinc-800 dark:bg-zinc-900/60"
            />
          ))}
        </div>
      ) : files.length === 0 ? (
        <div className="rounded-[24px] border border-zinc-200 bg-white/60 px-6 py-10 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
          <FolderOpen className="mx-auto h-8 w-8 text-zinc-300 dark:text-zinc-600" />
          <p className="mt-2 text-sm font-extrabold text-zinc-800 dark:text-zinc-100">
            {t.store_files_empty_title}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {t.store_files_empty_desc}
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] border border-zinc-200 bg-white/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
            <p className="min-w-[200px] flex-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {layout === "cubes" ? t.store_cubes_hint : t.store_paste_hint}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {layout === "cubes" && (
                <button
                  type="button"
                  id="store-shake-btn"
                  onClick={() => setShakeSignal((value) => value + 1)}
                  className="inline-flex min-h-9 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 motion-reduce:hidden dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t.store_shake}
                </button>
              )}
              <div
                role="group"
                aria-label={t.store_view_cubes}
                className="flex rounded-full border border-zinc-200 bg-zinc-100/70 p-0.5 dark:border-zinc-700 dark:bg-zinc-800/70"
              >
                <button
                  type="button"
                  id="store-layout-cubes"
                  aria-pressed={layout === "cubes"}
                  onClick={() => setLayout("cubes")}
                  className={`inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition ${
                    layout === "cubes"
                      ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-zinc-50"
                      : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  }`}
                >
                  <Boxes className="h-3.5 w-3.5" />
                  {t.store_view_cubes}
                </button>
                <button
                  type="button"
                  id="store-layout-list"
                  aria-pressed={layout === "list"}
                  onClick={() => setLayout("list")}
                  className={`inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-[11px] font-bold transition ${
                    layout === "list"
                      ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-zinc-50"
                      : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                  }`}
                >
                  <ListIcon className="h-3.5 w-3.5" />
                  {t.list}
                </button>
              </div>
            </div>
          </div>
          {layout === "cubes" ? (
            <>
              <React.Suspense
                fallback={
                  <div className="h-[430px] animate-pulse rounded-[28px] border border-zinc-200 bg-white/60 sm:h-[540px] dark:border-zinc-800 dark:bg-zinc-900/60" />
                }
              >
                <FilePhysicsSpace
                  files={files}
                  canDelete={canDelete}
                  onOpen={openEntry}
                  onDelete={requestDelete}
                  shakeSignal={shakeSignal}
                  lang={lang}
                  t={t}
                  onVisibleCountChange={setCubeCount}
                />
              </React.Suspense>
              {files.length > shownCubeCount && (
                <p className="text-center text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {t.store_cubes_overflow
                    .replace("{n}", String(shownCubeCount))
                    .replace("{total}", String(files.length))}{" "}
                  <button
                    type="button"
                    onClick={() => setLayout("list")}
                    className="underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 dark:hover:text-zinc-100"
                  >
                    {t.list}
                  </button>
                </p>
              )}
            </>
          ) : (
        <ul id="store-files-list" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {files.map((entry) => {
            const href = entry.kind === "link" ? entry.url : entry.content_url;
            return (
              <li
                key={entry.id}
                id={`store-file-${entry.id}`}
                className="group relative overflow-hidden rounded-[22px] border border-zinc-200 bg-white p-3.5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900"
              >
                {entry.kind === "image" && entry.content_url ? (
                  <a
                    href={entry.content_url}
                    target="_blank"
                    rel="noreferrer"
                    className="block h-28 overflow-hidden rounded-xl bg-zinc-100 dark:bg-zinc-800"
                  >
                    <img
                      src={entry.content_url}
                      alt={entry.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                    />
                  </a>
                ) : (
                  <div className="flex h-16 items-center gap-2.5">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {entry.kind === "link" ? (
                        <Link2 className="h-4 w-4" />
                      ) : entry.kind === "image" ? (
                        <FileImage className="h-4 w-4" />
                      ) : (
                        <FileText className="h-4 w-4" />
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-extrabold text-zinc-900 dark:text-zinc-50">
                        {entry.file_name || t.store_link}
                      </span>
                      {entry.size_bytes > 0 && (
                        <span className="block text-[10px] font-semibold tabular-nums text-zinc-400">
                          {formatSize(entry.size_bytes)}
                        </span>
                      )}
                    </span>
                  </div>
                )}

                <div className="mt-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="line-clamp-2 text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
                      {entry.title}
                    </h3>
                    {entry.description && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                        {entry.description}
                      </p>
                    )}
                  </div>
                  {canDelete(entry) && (
                    <button
                      type="button"
                      onClick={() => requestDelete(entry)}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40"
                      title={t.store_delete}
                      aria-label={t.store_delete}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-semibold text-zinc-400 dark:text-zinc-500">
                  <span className="truncate">{entry.uploader_display_name}</span>
                  <span aria-hidden="true">·</span>
                  <span
                    className="rounded-full bg-amber-50 px-1.5 py-0.5 font-bold text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
                    title={new Intl.DateTimeFormat(localeFor(lang), {
                      dateStyle: "medium",
                    }).format(new Date(entry.expires_at))}
                  >
                    {expiryLabel(entry)}
                  </span>
                </div>

                {href && (
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2.5 inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3 text-[11px] font-bold text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  >
                    {entry.kind === "link" ? (
                      <Link2 className="h-3.5 w-3.5" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {entry.kind === "link" ? t.store_open_link : t.store_download}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
          )}
        </>
      )}

      <ConfirmModal
        id="store-file-confirm"
        state={confirmState}
        cancelLabel={t.cancel}
        onClose={() => setConfirmState(null)}
      />
      <NoticeModal
        notice={notice}
        onClose={() => setNotice(null)}
        defaultActionLabel={t.got_it}
      />
    </div>
  );
};
