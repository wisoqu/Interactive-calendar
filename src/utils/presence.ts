export const ONLINE_WINDOW_MS = 90_000;

export function isOnline(lastSeenAt?: string | null, now: number = Date.now()): boolean {
  if (!lastSeenAt) return false;
  const timestamp = new Date(lastSeenAt).getTime();
  if (!Number.isFinite(timestamp)) return false;
  return now - timestamp >= 0 && now - timestamp < ONLINE_WINDOW_MS;
}

export function lastSeenMinutes(lastSeenAt?: string | null, now: number = Date.now()): number {
  if (!lastSeenAt) return 0;
  const timestamp = new Date(lastSeenAt).getTime();
  if (!Number.isFinite(timestamp)) return 0;
  return Math.max(0, Math.floor((now - timestamp) / 60_000));
}
