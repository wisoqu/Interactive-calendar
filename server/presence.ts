import type Database from "better-sqlite3";

/**
 * Presence is intentionally lightweight: any authenticated request refreshes
 * `users.last_seen_at`, but writes are throttled in memory so a busy polling
 * client cannot turn presence into a write-amplification problem.
 */
const PRESENCE_WRITE_INTERVAL_MS = 30_000;
const MAX_TRACKED_USERS = 50_000;
const lastWriteByUser = new Map<string, number>();

export function touchPresence(
  db: Database.Database,
  userId: string,
  now: number = Date.now()
): string | null {
  const previous = lastWriteByUser.get(userId);
  if (previous !== undefined && now - previous < PRESENCE_WRITE_INTERVAL_MS) {
    lastWriteByUser.delete(userId);
    lastWriteByUser.set(userId, previous);
    return previous ? new Date(previous).toISOString() : null;
  }
  // Delete first so Map insertion order stays a real LRU queue instead of
  // evicting the oldest-created entry while it is still active.
  lastWriteByUser.delete(userId);
  lastWriteByUser.set(userId, now);
  if (lastWriteByUser.size > MAX_TRACKED_USERS) {
    const oldest = lastWriteByUser.keys().next().value;
    if (typeof oldest === "string" && oldest !== userId) lastWriteByUser.delete(oldest);
  }
  const iso = new Date(now).toISOString();
  db.prepare("UPDATE users SET last_seen_at = ? WHERE id = ?").run(iso, userId);
  return iso;
}

/** Test seam: allows a test to exercise the first write without waiting 30 s. */
export function resetPresenceThrottleForTests(): void {
  lastWriteByUser.clear();
}
