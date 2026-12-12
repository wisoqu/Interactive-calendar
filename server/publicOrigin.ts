import type express from "express";

/**
 * Canonical public origin of the app for links that must survive leaving the
 * current tab: ICS feed URLs and the email-confirmation link.
 *
 * Behind a TLS-terminating proxy Node sees plain HTTP, so the request alone
 * would produce an `http://` address in a message a person cannot safely click.
 * PUBLIC_ORIGIN (or an ALLOWED_ORIGINS entry for the same host) restores the
 * address the browser uses.
 */
export function publicOrigin(req: express.Request): string {
  const host = req.get("host") || "";
  const explicit = (process.env.PUBLIC_ORIGIN || "").trim();
  const candidates = [...(explicit ? [explicit] : []), ...(process.env.ALLOWED_ORIGINS || "").split(",")];
  for (const raw of candidates) {
    const value = raw.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      if (value === explicit || url.host === host) return url.origin;
    } catch {
      // Ignore a malformed entry: the request origin remains the fallback.
    }
  }
  return `${req.protocol}://${host}`;
}
