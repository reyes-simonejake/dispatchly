import { createHash } from "node:crypto";
import { IdempotencyKey } from "@dispatchly/shared";
import { ProblemException } from "../common/problem-details.js";

/**
 * Pure. Canonical JSON (docs/PAYMENTS.md §4, "The request hash"): object keys sorted recursively, no whitespace, arrays in order. Only
 * plain JSON values reach it (the Zod-parsed body), so `undefined` keys are dropped exactly as JSON.stringify drops them.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    return text === undefined ? "null" : text;
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * Pure. SEC-43: sha256 hex (64, lower case) of `"<METHOD> <route template>\n<path id>\n<canonical JSON of the parsed body>"`. The route and
 * the target are in the hash even when the body is `{}` (pay links), so the same key can never replay onto another invoice or payment.
 */
export function requestHash(method: string, routeTemplate: string, pathId: string, body: unknown): string {
  const text = `${method.toUpperCase()} ${routeTemplate}\n${pathId.toLowerCase()}\n${canonicalJson(body)}`;
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The route templates the hash binds to (docs/PAYMENTS.md §4). */
export const PAY_LINK_ROUTE = "/invoices/{id}/payment-link";
export const MANUAL_PAYMENT_ROUTE = "/invoices/{id}/payments";
export const REFUND_ROUTE = "/payments/{id}/refunds";

/**
 * Pure. The `Idempotency-Key` header of a money-moving POST. Missing = 428 `idempotency_key_required`; badly shaped (not 8..255 of
 * letters, digits and `- _ : .`, or sent twice) = 400 `validation_failed`. The value is never echoed.
 */
export function parseIdempotencyKey(header: string | string[] | undefined): string {
  if (header === undefined || (typeof header === "string" && header.trim() === "")) {
    throw new ProblemException({
      type: "about:blank",
      title: "Precondition Required",
      status: 428,
      detail: "Send an Idempotency-Key header (a new UUID per action) so a retry never moves money twice.",
      code: "idempotency_key_required",
    });
  }
  const parsed = typeof header === "string" ? IdempotencyKey.safeParse(header.trim()) : null;
  if (!parsed?.success) {
    throw new ProblemException({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      detail: "The request is invalid.",
      code: "validation_failed",
      errors: [{ path: "headers.idempotency-key", message: "Use one key of 8 to 255 letters, digits and - _ : . (a UUID is ideal)." }],
    });
  }
  return parsed.data;
}

export function idempotencyKeyReused(): ProblemException {
  return new ProblemException({
    type: "about:blank",
    title: "Unprocessable Content",
    status: 422,
    detail: "This Idempotency-Key was already used for a different request. Use a new key for a new action.",
    code: "idempotency_key_reused",
  });
}
