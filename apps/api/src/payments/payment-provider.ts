/**
 * The payment provider behind an injection token (docs/PAYMENTS.md §10). Production: Stripe, TEST MODE ONLY. CI and the HTTP tests use a
 * FakePaymentProvider (no network, no keys). Every call here runs OUTSIDE any database transaction (§2 step 9, §6, §7).
 *
 * What crosses this port is ids, amounts and statuses only: no customer data is ever sent, and nothing the provider returns beyond the
 * fields below is kept. Errors are reduced to `ProviderError` (type, code, request id) so `StripeError.raw` (it carries the request
 * params) can never reach a log or a response.
 */

export const PAYMENT_PROVIDER = Symbol("PAYMENT_PROVIDER");

export interface CheckoutSessionInput {
  /** Our payment id: the client_reference_id, the dashboard-only metadata, and the idempotency key `checkout:<paymentId>`. */
  paymentId: string;
  /** Shown on the Stripe page as "Invoice INV-000123". The ONLY descriptive text sent: no customer data. */
  invoiceNumber: string;
  /** From the stored payment (the database computed it from the locked invoice). Never from a client. */
  amountMinor: number;
  /** Unix seconds. */
  expiresAt: number;
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  id: string;
  url: string;
  /** Unix seconds, as Stripe stored it. */
  expiresAt: number;
}

export type CheckoutSessionState = "open" | "complete" | "expired";

export interface RefundInput {
  /** Our refund id: metadata `dispatchly_refund_id` (a lookup hint, always verified) and the idempotency key `refund:<refundId>`. */
  refundId: string;
  paymentIntent: string;
  amountMinor: number;
}

/** A provider refund as the sweeper and the refund route see it. */
export interface ProviderRefund {
  id: string;
  amountMinor: number;
  currency: string;
  status: string;
  paymentIntent: string | null;
  /** Unix seconds. */
  created: number;
  /** `metadata.dispatchly_refund_id`, when present. */
  refundHint: string | null;
}

/**
 * Why a provider call failed. `refused`: the provider answered and did NOT do it (an explicit 4xx: invalid request or card
 * error). `unknown`: a bad or restricted key, a timeout, a network error, a 5xx, a rate limit or an idempotency clash: it may or may not have happened, so
 * nothing is marked failed (§7 refund step 4).
 */
export class ProviderError extends Error {
  constructor(
    readonly outcome: "refused" | "unknown",
    /** e.g. "StripeInvalidRequestError". Safe to log. */
    readonly providerType: string,
    /** Stripe's short error code, e.g. "resource_missing". Safe to log. */
    readonly providerCode: string | null,
    readonly requestId: string | null,
  ) {
    super(`payment provider ${outcome}: ${providerType}${providerCode ? ` (${providerCode})` : ""}`);
    this.name = "ProviderError";
  }

  /** What a log line may carry (§12): type, code and the request id only. */
  toLog(): Record<string, string | null> {
    return { outcome: this.outcome, type: this.providerType, code: this.providerCode, requestId: this.requestId };
  }
}

export interface PaymentProvider {
  /** stripe.checkout.sessions.create with idempotency key `checkout:<paymentId>`. */
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult>;
  /** stripe.checkout.sessions.expire. "complete" = the customer already paid (the webhook credits it). */
  expireCheckoutSession(sessionId: string): Promise<CheckoutSessionState>;
  retrieveCheckoutSessionState(sessionId: string): Promise<CheckoutSessionState>;
  /**
   * The newest event of one type that `match` accepts (stripe.events.list, page after page over the 30 days Stripe keeps, SEC-61), as raw
   * JSON, or null. The caller accepts only `livemode: false` events whose object is
   * the session it asked about, then feeds them through the same signature-free but authenticated path (§6 step 5, SEC-45).
   */
  findEvent(type: string, match: (event: unknown) => boolean): Promise<unknown>;
  /** stripe.refunds.create with idempotency key `refund:<refundId>`. */
  createRefund(input: RefundInput): Promise<ProviderRefund>;
  /** stripe.refunds.list({ payment_intent }): for the SEC-50 sweep of refunds that never got a reference. */
  listRefunds(paymentIntent: string): Promise<ProviderRefund[]>;
}

/** Payments are off (no Stripe keys). The routes answer 503 before reaching it; "unknown" means nothing is ever marked refused by mistake. */
export class DisabledPaymentProvider implements PaymentProvider {
  private off(): Promise<never> {
    return Promise.reject(new ProviderError("unknown", "PaymentsDisabled", null, null));
  }
  createCheckoutSession(): Promise<CheckoutSessionResult> {
    return this.off();
  }
  expireCheckoutSession(): Promise<CheckoutSessionState> {
    return this.off();
  }
  retrieveCheckoutSessionState(): Promise<CheckoutSessionState> {
    return this.off();
  }
  findEvent(): Promise<unknown> {
    return this.off();
  }
  createRefund(): Promise<ProviderRefund> {
    return this.off();
  }
  listRefunds(): Promise<ProviderRefund[]> {
    return this.off();
  }
}
