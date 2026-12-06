/**
 * Geometry helpers for the shared-storage cube playground.
 *
 * The actual rigid-body simulation is powered by matter-js in
 * `FilePhysicsSpace.tsx`. These helpers stay pure so they can be covered by the
 * fast verification suite without a browser.
 */

/** Rendering all 300 rows as live bodies would melt a phone; the rest is in list mode. */
export const CUBE_MAX_VISIBLE = 60;

const MIN_SIZE = 72;
const MAX_SIZE = 136;
const CUBE_GAP = 4;
const SIZE_LADDER = [136, 124, 112, 104, 96, 90, 86, 78, 72];

/**
 * Picks the biggest tile on the ladder that still fits every visible cube on
 * the floor. A phone cannot hold sixty 136 px tiles: without this the extra
 * bodies pile up above the stage and never fall into view.
 */
export function cubeLayoutForStage(
  stageWidth: number,
  stageHeight: number,
  total: number
): { size: number; count: number } {
  const wanted = Math.min(CUBE_MAX_VISIBLE, Math.max(0, total));
  if (wanted === 0) return { size: MAX_SIZE, count: 0 };
  if (stageWidth <= 0 || stageHeight <= 0) return { size: MAX_SIZE, count: wanted };

  for (const size of SIZE_LADDER) {
    const columns = Math.max(1, Math.floor((stageWidth + CUBE_GAP) / (size + CUBE_GAP)));
    const rows = Math.max(1, Math.floor((stageHeight + CUBE_GAP) / (size + CUBE_GAP)));
    if (columns * rows >= wanted) return { size, count: wanted };
  }

  const columns = Math.max(1, Math.floor((stageWidth + CUBE_GAP) / (MIN_SIZE + CUBE_GAP)));
  const rows = Math.max(1, Math.floor((stageHeight + CUBE_GAP) / (MIN_SIZE + CUBE_GAP)));
  return { size: MIN_SIZE, count: Math.min(wanted, columns * rows) };
}

/** A pointer flick in px/s, bounded so a cube cannot leave the solar system. */
export function throwCubeVelocity(
  dx: number,
  dy: number,
  seconds: number
): { vx: number; vy: number } {
  const dt = Math.max(0.008, seconds);
  const clamp = (value: number) => Math.min(2400, Math.max(-2400, value));
  return { vx: clamp(dx / dt), vy: clamp(dy / dt) };
}

/**
 * Spreads the initial drop across the full width. Without this, twenty files
 * would all enter through the same point and explode apart on the first frame.
 */
export function cubeSpawnPosition(
  index: number,
  stageWidth: number,
  size: number
): { x: number; y: number } {
  const usable = Math.max(0, stageWidth - size);
  const columns = Math.max(1, Math.floor((stageWidth + 2) / (size + 2)));
  const column = index % columns;
  const x =
    columns === 1
      ? usable / 2
      : Math.min(usable, (column / (columns - 1)) * usable);
  // Spawn inside the stage: the ceiling stops an upward throw immediately, so
  // starting above it would trap the first row outside the visible area.
  return {
    x: x + size / 2,
    y: size / 2 + 6 + (index % 4) * 10,
  };
}
