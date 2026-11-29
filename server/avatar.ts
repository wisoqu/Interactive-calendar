export interface DetectedImage {
  extension: "jpg" | "png";
  mimeType: "image/jpeg" | "image/png";
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function readPngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const chunkType = buffer.toString("ascii", 12, 16);
  if (chunkType !== "IHDR") return null;
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function readJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;

  let offset = 2;
  while (offset + 3 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    let marker = buffer[offset + 1];
    while (marker === 0xff && offset + 2 < buffer.length) {
      offset += 1;
      marker = buffer[offset + 1];
    }

    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    if (offset + 4 > buffer.length) return null;
    const segmentLength = buffer.readUInt16BE(offset + 2);
    if (segmentLength < 2 || offset + 2 + segmentLength > buffer.length) return null;

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7) return null;
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
      };
    }

    offset += 2 + segmentLength;
  }

  return null;
}

/**
 * Detects only the two image formats the browser canvas uploader produces.
 * This avoids trusting the client-provided MIME type and rejects arbitrary files
 * renamed to .jpg/.png. Dimensions are read from the header without decoding the
 * whole image, so a compressed decompression bomb cannot reach the browser.
 */
export function detectAvatarImage(buffer: Buffer): DetectedImage | null {
  const png = readPngDimensions(buffer);
  if (png) {
    return { extension: "png", mimeType: "image/png", ...png };
  }

  const jpeg = readJpegDimensions(buffer);
  if (jpeg) {
    return { extension: "jpg", mimeType: "image/jpeg", ...jpeg };
  }

  return null;
}

export function isAcceptableAvatarDimensions(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 16 &&
    height >= 16 &&
    width <= 1024 &&
    height <= 1024
  );
}
