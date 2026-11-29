import React, { useEffect, useRef, useState } from "react";
import { Check, ImageIcon, Loader2, Minus, Plus, RotateCcw, X } from "lucide-react";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import {
  MAX_CROP_ZOOM,
  MIN_CROP_ZOOM,
  clampCropOffset,
  clampZoom,
  getCropLayout,
  getCropTransform,
  type CropOffset,
} from "../utils/avatarCrop.ts";

interface AvatarCropModalProps {
  file: File | null;
  busy?: boolean;
  onCancel: () => void;
  onSave: (dataUrl: string) => void;
}

const VIEWPORT = 320;
const OUTPUT_SIZE = 256;

/**
 * Messenger-style avatar cropper: the image fills a square viewport, can be
 * dragged with a pointer and zoomed from 1x to 4x. The visible frame is the
 * exact area that gets written to the 256×256 JPEG, so there is no surprise
 * crop after saving.
 */
export const AvatarCropModal: React.FC<AvatarCropModalProps> = ({
  file,
  busy = false,
  onCancel,
  onSave,
}) => {
  const { t } = useThemeLanguage();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    factor: number;
  } | null>(null);

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(MIN_CROP_ZOOM);
  const [offset, setOffset] = useState<CropOffset>({ x: 0, y: 0 });

  useEffect(() => {
    setZoom(MIN_CROP_ZOOM);
    setOffset({ x: 0, y: 0 });
    setImage(null);
    setFailed(false);
    if (!file) return;

    let active = true;
    const objectUrl = URL.createObjectURL(file);
    const nextImage = new Image();
    nextImage.onload = () => {
      if (active) setImage(nextImage);
    };
    nextImage.onerror = () => {
      if (active) setFailed(true);
    };
    nextImage.src = objectUrl;

    return () => {
      active = false;
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const layout = getCropLayout(image.naturalWidth, image.naturalHeight, {
      width: VIEWPORT,
      height: VIEWPORT,
    }, zoom);
    const safeOffset = clampCropOffset(layout, offset);

    context.clearRect(0, 0, VIEWPORT, VIEWPORT);
    context.fillStyle = "#e4e4e7";
    context.fillRect(0, 0, VIEWPORT, VIEWPORT);
    context.save();
    context.translate(VIEWPORT / 2 + safeOffset.x, VIEWPORT / 2 + safeOffset.y);
    context.scale(layout.scale, layout.scale);
    context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
    context.restore();
  }, [image, zoom, offset]);

  useEffect(() => {
    if (!file) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [file, busy, onCancel]);

  if (!file) return null;

  const updateZoom = (nextZoom: number) => {
    if (!image) return;
    const next = clampZoom(nextZoom);
    const layout = getCropLayout(
      image.naturalWidth,
      image.naturalHeight,
      { width: VIEWPORT, height: VIEWPORT },
      next
    );
    setZoom(next);
    setOffset((current) => clampCropOffset(layout, current));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!image || busy || event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const factor = rect.width > 0 ? VIEWPORT / rect.width : 1;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: offset.x,
      originY: offset.y,
      factor,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !image) return;
    const layout = getCropLayout(
      image.naturalWidth,
      image.naturalHeight,
      { width: VIEWPORT, height: VIEWPORT },
      zoom
    );
    setOffset(
      clampCropOffset(layout, {
        x: drag.originX + (event.clientX - drag.startX) * drag.factor,
        y: drag.originY + (event.clientY - drag.startY) * drag.factor,
      })
    );
  };

  const handlePointerEnd = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  const handleReset = () => {
    setZoom(MIN_CROP_ZOOM);
    setOffset({ x: 0, y: 0 });
  };

  const handleSave = () => {
    if (!image || busy) return;
    const output = document.createElement("canvas");
    output.width = OUTPUT_SIZE;
    output.height = OUTPUT_SIZE;
    const context = output.getContext("2d");
    if (!context) return;

    const transform = getCropTransform(
      image.naturalWidth,
      image.naturalHeight,
      { width: VIEWPORT, height: VIEWPORT },
      zoom,
      offset,
      OUTPUT_SIZE
    );

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
    context.save();
    context.translate(OUTPUT_SIZE / 2 + transform.offsetX, OUTPUT_SIZE / 2 + transform.offsetY);
    context.scale(transform.scale, transform.scale);
    context.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
    context.restore();

    onSave(output.toDataURL("image/jpeg", 0.9));
  };

  return (
    <div
      id="avatar-crop-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="avatar-crop-title"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-zinc-950/50 p-3 backdrop-blur-md sm:p-6"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-[28px] border border-white/70 bg-white/85 p-5 shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/85 sm:p-6"
      >
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900">
              <ImageIcon className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="avatar-crop-title"
                className="text-base font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
              >
                {t.crop_title}
              </h2>
              <p className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                {t.crop_hint}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-full p-1.5 text-zinc-400 transition-colors hover:bg-zinc-900/5 hover:text-zinc-900 disabled:opacity-40 dark:hover:bg-white/10 dark:hover:text-zinc-100"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="relative overflow-hidden rounded-[24px] bg-zinc-200 shadow-inner ring-1 ring-black/10 dark:bg-zinc-800 dark:ring-white/10">
          <canvas
            id="avatar-crop-canvas"
            ref={canvasRef}
            width={VIEWPORT}
            height={VIEWPORT}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            className="block aspect-square w-full cursor-grab touch-none select-none active:cursor-grabbing"
          />
          {(!image || failed) && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-100/80 text-center backdrop-blur-sm dark:bg-zinc-900/80">
              {failed ? (
                <span className="px-6 text-xs font-semibold text-red-600 dark:text-red-400">
                  {t.choose_image_error}
                </span>
              ) : (
                <Loader2 className="h-5 w-5 animate-spin text-zinc-500" />
              )}
            </div>
          )}
          <div className="pointer-events-none absolute inset-0 rounded-[24px] ring-1 ring-inset ring-white/50">
            <span className="absolute left-3 top-3 h-5 w-5 rounded-tl-lg border-l-2 border-t-2 border-white/90" />
            <span className="absolute right-3 top-3 h-5 w-5 rounded-tr-lg border-r-2 border-t-2 border-white/90" />
            <span className="absolute bottom-3 left-3 h-5 w-5 rounded-bl-lg border-b-2 border-l-2 border-white/90" />
            <span className="absolute bottom-3 right-3 h-5 w-5 rounded-br-lg border-b-2 border-r-2 border-white/90" />
          </div>
        </div>

        <div className="mt-4 flex items-center gap-3">
          <button
            type="button"
            onClick={() => updateZoom(zoom - 0.25)}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/80 text-zinc-700 shadow-sm ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-40 dark:bg-zinc-800/80 dark:text-zinc-200 dark:ring-zinc-700"
            aria-label={t.crop_zoom}
          >
            <Minus className="h-4 w-4" />
          </button>
          <input
            id="avatar-crop-zoom"
            type="range"
            min={MIN_CROP_ZOOM}
            max={MAX_CROP_ZOOM}
            step={0.05}
            value={zoom}
            onChange={(event) => updateZoom(Number(event.target.value))}
            className="h-1.5 flex-1 cursor-pointer accent-zinc-900 dark:accent-zinc-100"
            aria-label={t.crop_zoom}
          />
          <button
            type="button"
            onClick={() => updateZoom(zoom + 0.25)}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/80 text-zinc-700 shadow-sm ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-40 dark:bg-zinc-800/80 dark:text-zinc-200 dark:ring-zinc-700"
            aria-label={t.crop_zoom}
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            id="avatar-crop-reset"
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[11px] font-bold text-zinc-600 transition hover:bg-zinc-900/5 dark:text-zinc-300 dark:hover:bg-white/10"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t.crop_reset}
          </button>
        </div>

        <div className="mt-5 flex gap-2">
          <button
            id="avatar-crop-cancel"
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="flex-1 rounded-2xl bg-white/70 px-4 py-2.5 text-xs font-bold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-50 dark:bg-zinc-800/70 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-800"
          >
            {t.cancel}
          </button>
          <button
            id="avatar-crop-save"
            type="button"
            onClick={handleSave}
            disabled={busy || !image || failed}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-zinc-900/20 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {busy ? t.saving : t.crop_apply}
          </button>
        </div>
      </div>
    </div>
  );
};
