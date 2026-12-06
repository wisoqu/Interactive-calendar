/**
 * Clipboard API first (HTTPS/localhost), then a hidden textarea fallback for
 * plain-HTTP installations such as `http://IP:3000`.
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/** Extracts a usable http(s) link from pasted text, HTML or rich-text snippets. */
const HTTP_URL = /https?:\/\/[^\s<>"'`]+/i;

export function extractClipboardUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const href = value.match(/href\s*=\s*["'](https?:\/\/[^"']+)["']/i);
  const raw = href?.[1] || value.match(HTTP_URL)?.[0];
  if (!raw) return null;
  // Sentence punctuation is pasted along with a link far more often than a
  // genuine URL ends in it; trimming keeps "Ссылка: https://x.ru." usable.
  const cleaned = raw.replace(/[),.;:!?]+$/g, "");
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
};

/** Clipboard images often arrive with an empty or generic `image.png` name. */
export function clipboardFileName(
  originalName: string | null | undefined,
  mimeType: string,
  index = 0
): string {
  const base = (originalName || "").split(/[\\/]/).pop()?.trim() || "";
  if (base && /\.[a-z0-9]{2,5}$/i.test(base)) return base;
  const extension = MIME_EXTENSIONS[mimeType.toLowerCase()] || "png";
  return `clipboard-${Date.now()}-${index}.${extension}`;
}

export function normalizeClipboardFile(file: File, index = 0): File {
  if (/\.[a-z0-9]{2,5}$/i.test(file.name || "")) return file;
  return new File([file], clipboardFileName(file.name, file.type, index), {
    type: file.type,
    lastModified: file.lastModified,
  });
}

/** Reads the first file item from a paste event or a DataTransfer drop. */
export function firstClipboardFile(data: DataTransfer | null | undefined): File | null {
  if (!data) return null;
  const direct = Array.from(data.files || [])[0];
  if (direct) return direct;
  const items = Array.from(data.items || []);
  for (const item of items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) return file;
  }
  return null;
}
