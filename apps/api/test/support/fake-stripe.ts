import { createHmac, randomBytes } from "node:crypto";
import {
  type CheckoutSessionInput,
  type CheckoutSessionResult,
  type CheckoutSessionState,
  type PaymentProvider,
  ProviderError,
  type ProviderRefund,
  type RefundInput,
} from "../../src/payments/payment-provider.js";

/**
 * Stripe without Stripe (docs/PAYMENTS.md §10): a signer for the documented `t=<unix>,v1=<hmac>` scheme and a recording provider. No
 * network. Every key-shaped value is assembled at run time, so nothing in the tree looks like a credential to a secret scanner.
 */
const random = () => randomBytes(16).toString("hex");
export const fakeWebhookSecret = () => ["whsec", random()].join("_");
export const fakeStripeKey = () => ["sk", "test", random()].join("_");

export const nowSeconds = () => Math.floor(Date.now() / 1000);
export const signature = (body: string | Buffer, secret: string, t = nowSeconds()) => createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
export const signHeader = (body: string | Buffer, secret: string, t = nowSeconds()) => `t=${t},v1=${signature(body, secret, t)}`;

let n = 0;
/** A unique id with a Stripe prefix, recognisable in the database (`it4b`). */
export const stripeId = (prefix: string) => `${prefix}_it4b_${random()}${++n}`;

export function stripeEvent(type: string, object: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return { id: stripeId("evt"), object: "event", type, livemode: false, created: nowSeconds(), data: { object }, ...over };
}

export const checkoutSession = (id: string, amountMinor: number, intent: string, over: Record<string, unknown> = {}) => ({
  id,
  object: "checkout.session",
  mode: "payment",
  amount_total: amountMinor,
  currency: "php",
  payment_status: "paid",
  status: "complete",
  payment_intent: intent,
  customer_details: { email: "payer@example.test", name: "A Payer" },
  ...over,
});

export const refundObject = (id: string, amountMinor: number, intent: string, over: Record<string, unknown> = {}) => ({
  id,
  object: "refund",
  amount: amountMinor,
  currency: "php",
  status: "succeeded",
  payment_intent: intent,
  ...over,
});

/** Records every call; returns the same object for the same idempotency key, as Stripe does. `next` makes the next call of any kind fail. */
export class FakePaymentProvider implements PaymentProvider {
  sessionsCreated: CheckoutSessionInput[] = [];
  refundsCreated: RefundInput[] = [];
  next: "refuse" | "timeout" | null = null;
  sessionState: CheckoutSessionState = "open";
  /** Stripe refused to expire the session and it is still open. */
  expireFails = false;
  events: unknown[] = [];
  readonly sessions = new Map<string, CheckoutSessionResult>();
  private readonly inputs = new Map<string, string>();
  readonly refunds = new Map<string, ProviderRefund>();

  reset(): void {
    this.sessionsCreated = [];
    this.refundsCreated = [];
    this.next = null;
    this.sessionState = "open";
    this.expireFails = false;
    this.events = [];
  }

  private fail(): void {
    const mode = this.next;
    this.next = null;
    if (mode === "refuse") throw new ProviderError("refused", "StripeInvalidRequestError", "resource_missing", null);
    if (mode === "timeout") throw new ProviderError("unknown", "StripeConnectionError", null, null);
  }

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    this.sessionsCreated.push(input);
    // As Stripe: the same idempotency key with other parameters is an error (SEC-56).
    const same = JSON.stringify(input);
    if ((this.inputs.get(input.paymentId) ?? same) !== same) throw new ProviderError("unknown", "StripeIdempotencyError", null, null);
    this.inputs.set(input.paymentId, same);
    this.fail();
    const made = this.sessions.get(input.paymentId) ?? { id: stripeId("cs_test"), url: `https://checkout.stripe.com/c/pay/${random()}`, expiresAt: input.expiresAt };
    this.sessions.set(input.paymentId, made);
    return made;
  }
  async expireCheckoutSession(): Promise<CheckoutSessionState> {
    this.fail();
    if (this.expireFails) return "open";
    return this.sessionState === "open" ? "expired" : this.sessionState;
  }
  async retrieveCheckoutSessionState(): Promise<CheckoutSessionState> {
    this.fail();
    return this.sessionState;
  }
  async findEvent(_type: string, match: (event: unknown) => boolean): Promise<unknown> {
    this.fail();
    return this.events.find(match) ?? null;
  }
  async createRefund(input: RefundInput): Promise<ProviderRefund> {
    this.refundsCreated.push(input);
    this.fail();
    const made = this.refunds.get(input.refundId) ?? {
      id: stripeId("re"),
      amountMinor: input.amountMinor,
      currency: "php",
      status: "succeeded",
      paymentIntent: input.paymentIntent,
      created: nowSeconds(),
      refundHint: input.refundId,
    };
    this.refunds.set(input.refundId, made);
    return made;
  }
  async listRefunds(paymentIntent: string): Promise<ProviderRefund[]> {
    this.fail();
    return [...this.refunds.values()].filter((r) => r.paymentIntent === paymentIntent);
  }
}
