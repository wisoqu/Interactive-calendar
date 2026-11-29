import type { Request, Response } from "express";

/**
 * Rejects requests that contain fields the route does not understand.
 *
 * The old handlers destructured only known fields, so an extra `role: "admin"`
 * was silently ignored. That was not a privilege escalation, but it made the API
 * ambiguous and would become dangerous if a future handler ever spread the body
 * into SQL. Failing loudly keeps the contract explicit and testable.
 */
export function rejectUnknownFields(
  req: Request,
  res: Response,
  allowedFields: readonly string[]
): boolean {
  const body = req.body;

  if (body === undefined || body === null) {
    res.status(400).json({
      code: "INVALID_BODY",
      detail: "Тело запроса должно быть JSON-объектом.",
    });
    return false;
  }

  if (typeof body !== "object" || Array.isArray(body)) {
    res.status(400).json({
      code: "INVALID_BODY",
      detail: "Тело запроса должно быть JSON-объектом.",
    });
    return false;
  }

  const allowed = new Set(allowedFields);
  const unknown = Object.keys(body as Record<string, unknown>).filter((key) => !allowed.has(key));

  if (unknown.length > 0) {
    res.status(400).json({
      code: "UNKNOWN_FIELD",
      detail: `Неизвестные поля запроса: ${unknown.slice(0, 10).join(", ")}.`,
      fields: unknown.slice(0, 10),
    });
    return false;
  }

  return true;
}
