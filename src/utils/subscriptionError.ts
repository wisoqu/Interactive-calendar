import type { Translations } from "../i18n/types.ts";

const ADDRESS_ERRORS = new Set([
  "INVALID_URL",
  "INSECURE_URL",
  "BLOCKED_HOST",
  "BLOCKED_ADDRESS",
  "URL_TOO_LONG",
  "ICS_BAD_REDIRECT",
]);

const NETWORK_ERRORS = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "EPROTO",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ICS_TIMEOUT",
]);

/**
 * Turns the stable error code stored on a subscription into an actionable
 * sentence. The raw code stays visible in the UI next to the sentence: it is
 * the only clue an operator gets from a screenshot, and hiding it made the
 * original import failure impossible to diagnose.
 */
export function subscriptionErrorText(
  code: string | null | undefined,
  t: Translations
): string | null {
  const normalized = (code || "").trim().toUpperCase();
  if (!normalized) return null;

  const http = /^ICS_HTTP_(\d{3})$/.exec(normalized);
  if (http) {
    const status = Number(http[1]);
    if (status === 401 || status === 403) return t.subscription_error_access;
    if (status === 404 || status === 410) return t.subscription_error_link;
    return t.subscription_error_remote.replace("{status}", String(status));
  }
  if (normalized === "ICS_NOT_A_CALENDAR") return t.subscription_error_format;
  if (normalized === "ICS_TOO_LARGE") return t.subscription_error_too_large;
  if (NETWORK_ERRORS.has(normalized) || normalized.startsWith("ERR_TLS_")) {
    return t.subscription_error_network;
  }
  if (ADDRESS_ERRORS.has(normalized)) return t.subscription_error_link;
  return null;
}
