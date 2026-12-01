/**
 * Horizontal swipe detection that deliberately ignores vertical scrolling and
 * short jitter. Returns `1` for "next" (finger moved right-to-left), `-1` for
 * "previous", and `0` when the gesture is not a decisive horizontal swipe.
 */
export function swipeDirection(
  dx: number,
  dy: number,
  minDistance = 45
): -1 | 0 | 1 {
  if (Math.abs(dx) < minDistance) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.3) return 0;
  return dx < 0 ? 1 : -1;
}

/**
 * Direction of a calendar page turn. In RTL the next month/week lives on the
 * left, so the gesture is mirrored; taps on arrows keep their logical meaning.
 */
export function periodDirection(
  dx: number,
  dy: number,
  rtl = false,
  minDistance = 45
): -1 | 0 | 1 {
  const direction = swipeDirection(dx, dy, minDistance);
  if (!rtl || direction === 0) return direction;
  return direction === 1 ? -1 : 1;
}
