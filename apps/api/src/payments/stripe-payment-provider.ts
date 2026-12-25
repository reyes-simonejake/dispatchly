import Stripe from "stripe";
import {
  type CheckoutSessionInput,
  type CheckoutSessionResult,
  type CheckoutSessionState,
  type PaymentProvider,
  ProviderError,
  type ProviderRefund,
  type RefundInput,
} from "./payment-provider.js";

/** One Stripe call never holds a request longer than this (the SDK retries once, reusing the same idempotency key). */
export const STRIPE_TIMEOUT_MS = 15_000;

/** Stripe keeps events for 30 days. A search reads at most this many (100 a page) before it gives up. */
const EVENT_HISTORY_DAYS = 30;
const EVENT_SEARCH_LIMIT = 10_000;

/**
 * Stripe error types that mean "Stripe answered and did not do it". Everything else is an unknown outcome (§7 refund step 4). An auth or
 * permission error is NOT here (SEC-54): it says nothing about an earlier try with the same key that may have gone through.
 */
const REFUSED_TYPES = new Set(["StripeInvalidRequestError", "StripeCardError"]);

/** Pure. Reduces any thrown value to a ProviderError holding only the type, the code and the request id (never `raw`, never the message). */
export function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  const e = (typeof err === "object" && err !== null ? err : {}) as { type?: unknown; code?: unknown; requestId?: unknown; statusCode?: unknown };
  const type = typeof e.type === "string" && /^Stripe\w{1,60}$/.test(e.type) ? e.type : "UnknownError";
  const code = typeof e.code === "string" && /^[a-z0-9_]{1,80}$/.test(e.code) ? e.code : null;
  const requestId = typeof e.requestId === "string" && /^req_[A-Za-z0-9]{1,80}$/.test(e.requestId) ? e.requestId : null;
  const status = typeof e.statusCode === "number" ? e.statusCode : null;
  const refused = REFUSED_TYPES.has(type) && (status === null || (status >= 400 && status < 500 && status !== 409 && status !== 429));
  return new ProviderError(refused ? "refused" : "unknown", type, code, requestId);
}

/**
 * Pure. A session's status as one of ours. Stripe types it as an open set; a value we do not know is an unknown outcome, never "expired"
 * (which would close a payment) and never "complete".
 */
export function sessionState(status: string | null): CheckoutSessionState {
  if (status === "open" || status === "complete" || status === "expired") return status;
  throw new ProviderError("unknown", "StripeUnexpectedResponse", null, null);
}

function refundOf(r: Stripe.Refund): ProviderRefund {
  const pi = typeof r.payment_intent === "string" ? r.payment_intent : (r.payment_intent?.id ?? null);
  const hint = r.metadata?.["dispatchly_refund_id"];
  return {
    id: r.id,
    amountMinor: r.amount,
    currency: r.currency,
    status: r.status ?? "pending",
    paymentIntent: pi,
    created: r.created,
    refundHint: typeof hint === "string" ? hint : null,
  };
}

/**
 * The real provider: Stripe, test mode only (the boot check refuses anything but `sk_test_`/`rk_test_` keys, and the webhook refuses
 * `livemode` events). Recommended key: a RESTRICTED test key limited to Checkout Sessions write, Refunds write and Events read.
 */
export class StripePaymentProvider implements PaymentProvider {
  private readonly stripe: Stripe;

  constructor(secretKey: string) {
    this.stripe = new Stripe(secretKey, { timeout: STRIPE_TIMEOUT_MS, maxNetworkRetries: 1, telemetry: false });
  }

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    try {
      const s = await this.stripe.checkout.sessions.create(checkoutSessionParams(input), { idempotencyKey: `checkout:${input.paymentId}` });
      if (typeof s.url !== "string" || typeof s.expires_at !== "number") throw new ProviderError("unknown", "StripeUnexpectedResponse", null, null);
      return { id: s.id, url: s.url, expiresAt: s.expires_at };
    } catch (err) {
      throw toProviderError(err);
    }
  }

  async expireCheckoutSession(sessionId: string): Promise<CheckoutSessionState> {
    try {
      const s = await this.stripe.checkout.sessions.expire(sessionId);
      return sessionState(s.status);
    } catch (err) {
      const pe = toProviderError(err);
      // Stripe refuses to expire a session that is no longer open: read what it became (complete = paid, the webhook credits it).
      if (pe.outcome === "refused") return this.retrieveCheckoutSessionState(sessionId);
      throw pe;
    }
  }

  async retrieveCheckoutSessionState(sessionId: string): Promise<CheckoutSessionState> {
    try {
      const s = await this.stripe.checkout.sessions.retrieve(sessionId);
      return sessionState(s.status);
    } catch (err) {
      throw toProviderError(err);
    }
  }

  async findEvent(type: string, match: (event: unknown) => boolean): Promise<unknown> {
    try {
      const since = Math.floor(Date.now() / 1000) - EVENT_HISTORY_DAYS * 24 * 3600;
      let seen = 0;
      for await (const event of this.stripe.events.list({ type, limit: 100, created: { gte: since } })) {
        if (match(event)) return event;
        if (++seen >= EVENT_SEARCH_LIMIT) break;
      }
      return null;
    } catch (err) {
      throw toProviderError(err);
    }
  }

  async createRefund(input: RefundInput): Promise<ProviderRefund> {
    try {
      const r = await this.stripe.refunds.create(
        { payment_intent: input.paymentIntent, amount: input.amountMinor, metadata: { dispatchly_refund_id: input.refundId } },
        { idempotencyKey: `refund:${input.refundId}` },
      );
      return refundOf(r);
    } catch (err) {
      throw toProviderError(err);
    }
  }

  async listRefunds(paymentIntent: string): Promise<ProviderRefund[]> {
    try {
      const page = await this.stripe.refunds.list({ payment_intent: paymentIntent, limit: 100 });
      return page.data.map(refundOf);
    } catch (err) {
      throw toProviderError(err);
    }
  }
}

/**
 * Pure. The exact Checkout Session parameters (docs/PAYMENTS.md §6 step 2, §14 API item 6). Card only, PHP, one line for the stored
 * amount. Card only is `allowed_payment_method_types` (this SDK version removed `payment_method_types`): a filter on the methods
 * enabled in the Stripe dashboard, so cards must be enabled there. DELIBERATELY OFF: promotion codes, automatic tax, adjustable quantity and customer_email are not set, and adaptive pricing is
 * disabled, so nothing can change the amount, the currency or who the payer is.
 */
export function checkoutSessionParams(input: CheckoutSessionInput): Stripe.Checkout.SessionCreateParams {
  return {
    mode: "payment",
    allowed_payment_method_types: ["card"],
    line_items: [{ quantity: 1, price_data: { currency: "php", unit_amount: input.amountMinor, product_data: { name: `Invoice ${input.invoiceNumber}` } } }],
    client_reference_id: input.paymentId,
    metadata: { dispatchly_payment_id: input.paymentId },
    expires_at: input.expiresAt,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    adaptive_pricing: { enabled: false },
  };
}
