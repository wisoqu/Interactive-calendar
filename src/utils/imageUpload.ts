export const MAX_SOURCE_IMAGE_BYTES = 12 * 1024 * 1024;
export const MAX_UPLOAD_IMAGE_SIDE = 1600;
export const MAX_PREPARED_IMAGE_BYTES = 2 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("READ_FAILED"));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new window.Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("IMAGE_DECODE_FAILED"));
    image.src = src;
  });
}

/** First PNG/JPEG file from a paste or drop, if the clipboard has one. */
export function imageFileFromTransfer(transfer: DataTransfer | null): File | null {
  if (!transfer) return null;
  for (const item of Array.from(transfer.items || [])) {
    if (item.kind !== "file" || !/^image\/(jpeg|png)$/i.test(item.type)) continue;
    const file = item.getAsFile();
    if (file) return file;
  }
  for (const file of Array.from(transfer.files || [])) {
    if (/^image\/(jpeg|png)$/i.test(file.type)) return file;
  }
  return null;
}

export function dataUrlByteSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  const payload = dataUrl.slice(comma + 1).replace(/\s/g, "");
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

/**
 * Browser-side resize before upload keeps phone photos practical and respects
 * the server's 2 MB chat / 3 MB schedule ceilings without multipart parsing.
 */
export async function prepareImageDataUrl(
  file: File,
  options: { maxSide?: number; quality?: number } = {}
): Promise<string> {
  if (!/^image\/(jpeg|png)$/i.test(file.type)) {
    throw new Error("UNSUPPORTED_IMAGE_TYPE");
  }
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const source = await readAsDataUrl(file);
  const image = await loadImage(source);
  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error("IMAGE_DECODE_FAILED");
  }

  const maxSide = Math.max(320, options.maxSide || MAX_UPLOAD_IMAGE_SIDE);
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("CANVAS_UNAVAILABLE");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  let quality = options.quality ?? 0.84;
  let result = canvas.toDataURL("image/jpeg", quality);
  while (dataUrlByteSize(result) > MAX_PREPARED_IMAGE_BYTES && quality > 0.45) {
    quality -= 0.08;
    result = canvas.toDataURL("image/jpeg", quality);
  }
  if (dataUrlByteSize(result) > MAX_PREPARED_IMAGE_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }
  return result;
}

export function remainingRetention(
  expiresAt: string | null | undefined,
  now = Date.now()
): { expired: boolean; days: number; hours: number; minutes: number } {
  const target = expiresAt ? new Date(expiresAt).getTime() : Number.NaN;
  if (Number.isNaN(target)) {
    return { expired: true, days: 0, hours: 0, minutes: 0 };
  }
  const delta = target - now;
  if (delta <= 0) return { expired: true, days: 0, hours: 0, minutes: 0 };
  const totalMinutes = Math.ceil(delta / 60_000);
  return {
    expired: false,
    days: Math.floor(totalMinutes / 1440),
    hours: Math.floor((totalMinutes % 1440) / 60),
    minutes: totalMinutes % 60,
  };
}
