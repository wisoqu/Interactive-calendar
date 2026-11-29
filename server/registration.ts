import crypto from "crypto";

/**
 * Registration policy for the whole instance.
 *
 * - open:    anyone may create an account (the historical default);
 * - invite:  registration requires REGISTRATION_INVITE_CODE, a shared secret
 *            configured by the operator;
 * - closed:  no new accounts.
 *
 * Existing users can always sign in. The mode is read on every request so the
 * setting can be changed by editing .env and restarting the container.
 *
 * `invite` intentionally uses one operator-held code rather than per-user
 * invite records: it closes open registration without requiring a global admin
 * panel. If per-person invites are needed later, this module is the single
 * place to replace.
 */
export type RegistrationMode = "open" | "invite" | "closed";

let warnedAboutInvalidMode = false;

export interface RegistrationStatus {
  mode: RegistrationMode;
  requires_invite: boolean;
  available: boolean;
}

export function getRegistrationMode(): RegistrationMode {
  const raw = (process.env.REGISTRATION_MODE || "").trim().toLowerCase();
  if (!raw) return "open";
  if (raw === "open" || raw === "invite" || raw === "closed") return raw;
  // A typo must not silently leave the instance open.
  if (!warnedAboutInvalidMode) {
    warnedAboutInvalidMode = true;
    console.warn(
      `[auth] Неизвестный REGISTRATION_MODE="${raw}". Регистрация закрыта; допустимые значения: open, invite, closed.`
    );
  }
  return "closed";
}

export function getRegistrationInviteCode(): string {
  return (process.env.REGISTRATION_INVITE_CODE || "").trim();
}

export function getRegistrationStatus(): RegistrationStatus {
  const mode = getRegistrationMode();
  const hasInviteCode = getRegistrationInviteCode().length > 0;
  return {
    mode,
    requires_invite: mode === "invite",
    available: mode === "open" || (mode === "invite" && hasInviteCode),
  };
}

/** Constant-time comparison that never throws on different lengths. */
export function isRegistrationInviteCodeValid(supplied: unknown): boolean {
  if (typeof supplied !== "string") return false;
  const expected = getRegistrationInviteCode();
  if (!expected) return false;
  const candidate = supplied.trim();
  if (candidate.length === 0 || candidate.length > 256) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
