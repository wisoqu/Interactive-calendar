/**
 * Telegram handles are stored without the leading "@" so the database never
 * contains two spellings of the same account. The UI always shows the prefix,
 * which makes the expected format obvious without relying on placeholder text.
 *
 * Rules mirror Telegram's public usernames: 5–32 characters, a Latin letter
 * first, then letters, digits or underscores. The server enforces the same
 * pattern; this helper only provides immediate feedback.
 */
export const TELEGRAM_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;

/** Drop one optional leading @ pasted together with the handle. */
export function stripTelegramAt(raw: string): string {
  return raw.trim().replace(/^@/, "");
}

export function isValidTelegramUsername(raw: string): boolean {
  return TELEGRAM_USERNAME_PATTERN.test(stripTelegramAt(raw));
}
