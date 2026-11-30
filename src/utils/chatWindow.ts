export interface ChatWindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const CHAT_WINDOW_STORAGE_KEY = "ic-chat-window";
export const CHAT_WINDOW_MIN_WIDTH = 360;
export const CHAT_WINDOW_MIN_HEIGHT = 420;
export const CHAT_WINDOW_MARGIN = 12;

export function defaultChatWindowGeometry(viewport: {
  width: number;
  height: number;
}): ChatWindowGeometry {
  const width = Math.min(460, Math.max(CHAT_WINDOW_MIN_WIDTH, viewport.width - 2 * CHAT_WINDOW_MARGIN));
  const height = Math.max(
    CHAT_WINDOW_MIN_HEIGHT,
    Math.min(760, viewport.height - 2 * CHAT_WINDOW_MARGIN)
  );
  return {
    x: Math.max(CHAT_WINDOW_MARGIN, viewport.width - width - CHAT_WINDOW_MARGIN),
    y: Math.max(CHAT_WINDOW_MARGIN, viewport.height - height - CHAT_WINDOW_MARGIN),
    width,
    height,
  };
}

/**
 * Keep at least the header strip and a meaningful part of the window on screen.
 * The chat panel is opened from a top-bar button, so losing it off-screen would
 * make the app look frozen on the next click.
 */
export function clampChatWindowGeometry(
  geometry: ChatWindowGeometry,
  viewport: { width: number; height: number }
): ChatWindowGeometry {
  const maxWidth = Math.max(CHAT_WINDOW_MIN_WIDTH, viewport.width - 2 * CHAT_WINDOW_MARGIN);
  const maxHeight = Math.max(CHAT_WINDOW_MIN_HEIGHT, viewport.height - 2 * CHAT_WINDOW_MARGIN);
  const width = Math.min(Math.max(CHAT_WINDOW_MIN_WIDTH, geometry.width), maxWidth);
  const height = Math.min(Math.max(CHAT_WINDOW_MIN_HEIGHT, geometry.height), maxHeight);
  const maxX = Math.max(CHAT_WINDOW_MARGIN, viewport.width - width - CHAT_WINDOW_MARGIN);
  const maxY = Math.max(CHAT_WINDOW_MARGIN, viewport.height - 64);
  return {
    width,
    height,
    x: Math.min(Math.max(-width + 120, geometry.x), maxX),
    y: Math.min(Math.max(0, geometry.y), maxY),
  };
}

export function parseChatWindowGeometry(raw: string | null): ChatWindowGeometry | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChatWindowGeometry>;
    if (
      typeof parsed.x !== "number" ||
      typeof parsed.y !== "number" ||
      typeof parsed.width !== "number" ||
      typeof parsed.height !== "number" ||
      !Number.isFinite(parsed.x) ||
      !Number.isFinite(parsed.y) ||
      !Number.isFinite(parsed.width) ||
      !Number.isFinite(parsed.height)
    ) {
      return null;
    }
    return { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height };
  } catch {
    return null;
  }
}
