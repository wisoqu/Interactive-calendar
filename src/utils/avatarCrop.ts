export interface CropViewport {
  width: number;
  height: number;
}

export interface CropOffset {
  x: number;
  y: number;
}

export interface CropLayout {
  /** CSS pixels per source pixel. */
  scale: number;
  drawWidth: number;
  drawHeight: number;
  /** Largest allowed absolute offset so the viewport never shows empty space. */
  maxOffsetX: number;
  maxOffsetY: number;
}

export interface CropTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  outputSize: number;
}

export const MIN_CROP_ZOOM = 1;
export const MAX_CROP_ZOOM = 4;

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_CROP_ZOOM;
  return Math.min(MAX_CROP_ZOOM, Math.max(MIN_CROP_ZOOM, value));
}

/**
 * Cover layout: the image always fills the square viewport. `zoom` above 1
 * magnifies it, which is what messenger-style croppers expose as a slider.
 */
export function getCropLayout(
  imageWidth: number,
  imageHeight: number,
  viewport: CropViewport,
  zoom: number
): CropLayout {
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return { scale: 0, drawWidth: 0, drawHeight: 0, maxOffsetX: 0, maxOffsetY: 0 };
  }

  const baseScale = Math.max(viewport.width / imageWidth, viewport.height / imageHeight);
  const scale = baseScale * clampZoom(zoom);
  const drawWidth = imageWidth * scale;
  const drawHeight = imageHeight * scale;

  return {
    scale,
    drawWidth,
    drawHeight,
    maxOffsetX: Math.max(0, (drawWidth - viewport.width) / 2),
    maxOffsetY: Math.max(0, (drawHeight - viewport.height) / 2),
  };
}

/** Keeps the image covering the whole viewport after dragging or zooming. */
export function clampCropOffset(layout: CropLayout, offset: CropOffset): CropOffset {
  const x = Math.min(layout.maxOffsetX, Math.max(-layout.maxOffsetX, offset.x));
  const y = Math.min(layout.maxOffsetY, Math.max(-layout.maxOffsetY, offset.y));
  // Normalise negative zero so geometry can be compared and serialised safely.
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

/**
 * Converts the on-screen crop into canvas units. The returned values are meant
 * for `ctx.translate(outputSize/2 + offsetX, ...); ctx.scale(scale, scale)` and
 * then drawing the image centred at (0, 0).
 */
export function getCropTransform(
  imageWidth: number,
  imageHeight: number,
  viewport: CropViewport,
  zoom: number,
  offset: CropOffset,
  outputSize: number
): CropTransform {
  const layout = getCropLayout(imageWidth, imageHeight, viewport, zoom);
  const clamped = clampCropOffset(layout, offset);
  const ratio = viewport.width > 0 ? outputSize / viewport.width : 0;

  return {
    scale: layout.scale * ratio,
    offsetX: clamped.x * ratio,
    offsetY: clamped.y * ratio,
    outputSize,
  };
}
