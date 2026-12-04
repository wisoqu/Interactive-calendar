import crypto from "crypto";
import { promisify } from "util";

const pbkdf2Async = promisify(crypto.pbkdf2);

/**
 * OWASP's current floor for PBKDF2-HMAC-SHA256 is 600,000 iterations. Keeping
 * the iteration count in the hash makes an upgrade gradual: every successful
 * sign-in rehashes an older record with the current parameters, while existing
 * passwords keep working exactly as before.
 */
export const PASSWORD_HASH_ITERATIONS = 600_000;
const PBKDF2_KEYLEN = 64;
const PBKDF2_DIGEST = "sha256";

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 128;

export type PasswordPolicyErrorCode =
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_TOO_LONG"
  | "PASSWORD_TOO_WEAK";

export interface PasswordPolicyError {
  code: PasswordPolicyErrorCode;
  detail: string;
}

/**
 * Only well-known values are listed. The check normalises case, punctuation
 * and separators first, so "Password123!", "p@ssword123" and "password 123"
 * all resolve to the same weak base. A short list is intentional: it catches
 * the passwords that actually dominate credential-stuffing lists without
 * pulling a large wordlist into the server bundle.
 */
const COMMON_PASSWORD_WORDS = [
  "123456",
  "1234567",
  "12345678",
  "123456789",
  "1234567890",
  "111111",
  "000000",
  "qwerty",
  "qwertyuiop",
  "asdfgh",
  "asdfghjkl",
  "zxcvbn",
  "zxcvbnm",
  "abc123",
  "password",
  "passw0rd",
  "letmein",
  "welcome",
  "admin",
  "administrator",
  "login",
  "iloveyou",
  "monkey",
  "dragon",
  "football",
  "baseball",
  "sunshine",
  "princess",
  "school",
  "student",
  "teacher",
  "classroom",
  "class",
  "calendar",
  "interactivecalendar",
  "parol",
  "privet",
  "shkola",
  "uchitel",
  "uchenik",
  "klass",
  "kalendar",
  "yacuken",
  "пароль",
  "привет",
  "школа",
  "учитель",
  "ученик",
  "класс",
  "календарь",
  "йцукен",
] as const;

const SEQUENTIAL_PATTERNS = [
  /012345/i,
  /123456/i,
  /234567/i,
  /345678/i,
  /456789/i,
  /567890/i,
  /abcdef/i,
  /bcdefg/i,
  /cdefgh/i,
  /qwerty/i,
  /asdfgh/i,
  /zxcvbn/i,
  /йцукен/i,
  /фывапр/i,
  /ячсмит/i,
];

function normalizedPassword(password: string): string {
  return password.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Leaves digits in place so the numeric suffix remains visible, but folds the
 * most common symbol substitutions back into letters: P@ssw0rd -> passw0rd.
 */
function leetCandidate(password: string): string {
  return password
    .toLowerCase()
    .replace(/@/g, "a")
    .replace(/\$/g, "s")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

const LEET_LETTERS: Record<string, string> = {
  a: "[a@4]",
  b: "[b8]",
  e: "[e3]",
  g: "[g9]",
  i: "[i1]",
  o: "[o0]",
  s: "[s$5]",
  t: "[t7]",
};

const COMMON_PASSWORD_PATTERNS = COMMON_PASSWORD_WORDS.map((word) => {
  const body = Array.from(word)
    .map((letter) => LEET_LETTERS[letter] || letter)
    .join("");
  return new RegExp(`^${body}\\d{0,6}$`, "u");
});

function normalizedIdentity(value: string | undefined): string {
  if (!value) return "";
  const localPart = value.includes("@") ? value.slice(0, value.indexOf("@")) : value;
  return normalizedPassword(localPart);
}

/**
 * Validates a password that is being created or changed. It must not be used
 * while signing in: existing accounts keep their current password and are only
 * migrated to the stronger hash after a successful verification.
 */
export function validateNewPassword(
  password: string,
  context: { username?: string; email?: string } = {}
): PasswordPolicyError | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      code: "PASSWORD_TOO_SHORT",
      detail: `Пароль должен содержать не менее ${MIN_PASSWORD_LENGTH} символов.`,
    };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      code: "PASSWORD_TOO_LONG",
      detail: `Пароль не должен быть длиннее ${MAX_PASSWORD_LENGTH} символов.`,
    };
  }
  if (/[\x00-\x1f\x7f]/.test(password)) {
    return {
      code: "PASSWORD_TOO_WEAK",
      detail: "Пароль не должен содержать управляющие символы.",
    };
  }

  const normalized = normalizedPassword(password);
  const candidate = leetCandidate(password);
  const weak: PasswordPolicyError = {
    code: "PASSWORD_TOO_WEAK",
    detail:
      "Пароль слишком простой. Не используйте популярные слова, повторяющиеся символы, последовательности или своё имя пользователя.",
  };

  if (!normalized) return weak;
  if (/^\d+$/.test(normalized)) return weak;
  if (new Set(normalized).size < 4) return weak;
  if (/(.)\1{3,}/u.test(normalized)) return weak;
  if (SEQUENTIAL_PATTERNS.some((pattern) => pattern.test(normalized))) return weak;

  if (COMMON_PASSWORD_PATTERNS.some((pattern) => pattern.test(candidate))) {
    return weak;
  }

  const identities = [context.username, context.email]
    .map(normalizedIdentity)
    .filter((value) => value.length >= 3);
  if (
    identities.some(
      (identity) =>
        normalized === identity ||
        (normalized.startsWith(identity) &&
          /^\d{0,6}$/.test(normalized.slice(identity.length)))
    )
  ) {
    return weak;
  }

  return null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await pbkdf2Async(
    password,
    salt,
    PASSWORD_HASH_ITERATIONS,
    PBKDF2_KEYLEN,
    PBKDF2_DIGEST
  );
  return `pbkdf2_sha256$${PASSWORD_HASH_ITERATIONS}$${salt}$${derived.toString("hex")}`;
}

/** True when a valid old hash should be replaced after a successful login. */
export function passwordHashNeedsRehash(hashed: string): boolean {
  const parts = hashed.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = parseInt(parts[1], 10);
  return Number.isFinite(iterations) && iterations < PASSWORD_HASH_ITERATIONS;
}

export async function verifyPassword(password: string, hashed: string): Promise<boolean> {
  try {
    if (password.length > MAX_PASSWORD_LENGTH) {
      return false;
    }
    const parts = hashed.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
      return false;
    }
    const iterations = parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 1_000_000) {
      return false;
    }
    const salt = parts[2];
    const storedHex = parts[3];
    const storedBuf = Buffer.from(storedHex, "hex");
    if (storedBuf.length === 0) {
      return false;
    }

    const calculatedBuf = await pbkdf2Async(
      password,
      salt,
      iterations,
      storedBuf.length,
      PBKDF2_DIGEST
    );
    if (calculatedBuf.length !== storedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(calculatedBuf, storedBuf);
  } catch {
    return false;
  }
}

export function hashResetCode(code: string): string {
  return crypto.createHash("sha256").update(code).digest("hex");
}

/**
 * Session cookies are 256-bit random tokens, so a fast one-way hash is enough
 * to make a stolen SQLite snapshot useless for session replay. The prefix keeps
 * old plaintext rows distinguishable during the compatibility upgrade.
 */
export function hashSessionToken(token: string): string {
  return `sha256$${crypto.createHash("sha256").update(token).digest("hex")}`;
}

export function verifyResetCodeHash(code: string, storedHash: string): boolean {
  try {
    const calculatedHex = hashResetCode(code);
    const storedBuf = Buffer.from(storedHash, "hex");
    const calculatedBuf = Buffer.from(calculatedHex, "hex");
    if (storedBuf.length === 0 || storedBuf.length !== calculatedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(storedBuf, calculatedBuf);
  } catch {
    return false;
  }
}
