import { checkSignatureTimestamp, parseStripeSignatureHeader } from "@dispatchly/shared";
import Stripe from "stripe";

/** Why a webhook delivery was refused before anything was read. The ONLY thing logged about a refused delivery (docs/PAYMENTS.md §2 step 3). */
export type WebhookRefusal = "body" | "header" | "timestamp" | "signature";

/** The HMAC check itself: stripe.webhooks.constructEvent on the RAW bytes. Injectable so a test can prove the order of the checks. */
export type ConstructEvent = (payload: Buffer, header: string, secret: string, tolerance: number) => unknown;

export const stripeConstructEvent: ConstructEvent = (payload, header, secret, tolerance) => Stripe.webhooks.constructEvent(payload, header, secret, tolerance);

/**
 * Verifies one delivery, in this order (§2 steps 1 and 3, §14 API item 2):
 *   1. the body is a non-empty Buffer (express.raw ran first; anything else means the parser order is wrong);
 *   2. `parseStripeSignatureHeader`: exactly one `t`, at least one well-formed v1 (v0 is ignored, so no downgrade), at most 4 KiB;
 *   3. `checkSignatureTimestamp` with the configured tolerance: too old or in the future is refused before any crypto runs;
 *   4. constructEvent(rawBuffer, header, secret, SAME tolerance). Never a string re-serialized from parsed JSON.
 * Then the VERIFIED bytes are parsed as JSON. Returns the parsed JSON or the refusal reason; never throws, never returns the error text.
 */
export function verifyStripeWebhook(
  body: unknown,
  header: string | string[] | undefined,
  secret: string,
  toleranceSeconds: number,
  nowSeconds: number,
  construct: ConstructEvent = stripeConstructEvent,
): { ok: true; json: unknown } | { ok: false; reason: WebhookRefusal } {
  if (!Buffer.isBuffer(body) || body.length === 0) return { ok: false, reason: "body" };
  // Node joins a repeated unknown header with ", ", so a duplicated Stripe-Signature arrives as one string with two `t=` and is refused here.
  if (typeof header !== "string") return { ok: false, reason: "header" };
  const parsed = parseStripeSignatureHeader(header);
  if (parsed === null) return { ok: false, reason: "header" };
  let when: ReturnType<typeof checkSignatureTimestamp>;
  try {
    when = checkSignatureTimestamp(parsed.timestamp, nowSeconds, toleranceSeconds);
  } catch {
    return { ok: false, reason: "timestamp" };
  }
  if (when !== "ok") return { ok: false, reason: "timestamp" };
  try {
    construct(body, header, secret, toleranceSeconds);
  } catch {
    return { ok: false, reason: "signature" };
  }
  try {
    return { ok: true, json: JSON.parse(body.toString("utf8")) as unknown };
  } catch {
    // constructEvent parses too, so this cannot happen for a correctly signed body; refuse it the same way if it ever does.
    return { ok: false, reason: "signature" };
  }
}
