import { z } from "zod";
import { IsoDate, IsoDateTime, MAX_PAGE, Uuid } from "./common.js";
import { InvoiceStatus, JobStatus, PaymentKind, PaymentMethod, PaymentStatus, RefundKind, RefundStatus, type Role } from "./enums.js";
import { CURRENCY, CurrencyCode, MAX_MONEY_MINOR, NonNegativeMoney } from "./money.js";
import { CreateRefundInput, invoiceAmountDue, invoiceStatusAfterPayments, Payment, RecordPaymentInput } from "./invoice.js";

/**
 * Payments, webhooks and reconciliation (Phase 4b). Owner: backend. CONTRACT + PURE RULES ONLY: no endpoint uses this yet.
 * The design (webhook algorithm, transactions, status codes, env) is docs/PAYMENTS.md. Read it before changing anything here.
 *
 * THE RULES (SPEC §4.8, §6 rules 3 and 8):
 * 1. Stripe TEST mode only (`livemode: false`, `sk_test_` keys). A live event is never applied.
 * 2. The amount of a card payment comes ONLY from the server-side invoice (`paymentLinkPlan`), never from the client or from event
 *    metadata. A webhook credits the payment only when the event's amount and currency equal the stored payment (`verifyProviderAmount`).
 * 3. The same event applied twice changes nothing (webhook_events, unique on the Stripe event id). An event about an older or unknown
 *    state is a no-op (`decidePaymentEvent` is total: every input has exactly one answer, and it never throws).
 * 4. Card data is never stored or logged. Only Stripe object ids (cs_, pi_, re_, dp_) are kept.
 * 5. A job becomes PAID only when its invoice is PAID by recorded payments (`jobStatusAfterInvoice`).
 */

// ───────────────────────────── constants ─────────────────────────────

/** Owner: backend. Stripe's default signature tolerance (5 minutes). 0 would disable the check, so it is refused. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;
/** Owner: backend. Longest tolerance accepted by `checkSignatureTimestamp` (a config mistake cannot open a wide replay window). */
export const STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS = 600;
/** Owner: backend. How long a Checkout Session (the pay link) stays open. Stripe allows 30 minutes to 24 hours. */
export const PAYMENT_LINK_TTL_MINUTES = 24 * 60;
/** Owner: backend. An open link with less than this left is not handed out again; a new one is made once it has expired. */
export const PAYMENT_LINK_REUSE_MIN_MINUTES = 10;
/** Owner: backend. Minutes after `expiresAt` before the server closes an unpaid link itself (Stripe's own expiry event may be late). */
export const PAYMENT_LINK_EXPIRY_GRACE_MINUTES = 5;
/** Owner: backend. A PENDING payment older than this is flagged STALE_PENDING by reconciliation (the link lasts 24 h). */
export const STALE_PENDING_HOURS = 26;
/** Owner: backend. Widest reconciliation date range, in days. */
export const RECONCILIATION_MAX_DAYS = 366;
/** Owner: backend. How far in the future a manual payment's `receivedAt` may be (clock skew), in minutes. */
export const MANUAL_PAYMENT_FUTURE_SKEW_MINUTES = 5;
/** Owner: backend. How long ago a manual payment may have been received, in days. Older is almost always a mistyped year. */
export const MANUAL_PAYMENT_MAX_AGE_DAYS = 366;

/**
 * Owner: backend. Who may do what (enforced by the API guards AND by Postgres; the UI only hides buttons).
 * OPEN OWNER DECISION: cash recording by a CITY_MANAGER for their own cities. Default stays ADMIN only (as in 4a).
 */
export const PAYMENT_LINK_ROLES: readonly Role[] = ["ADMIN", "CITY_MANAGER"];
export const MANUAL_PAYMENT_ROLES: readonly Role[] = ["ADMIN"];
export const REFUND_ROLES: readonly Role[] = ["ADMIN"];
export const RECONCILIATION_ROLES: readonly Role[] = ["ADMIN", "CITY_MANAGER"];

/** Owner: backend. The Stripe event types the webhook endpoint is subscribed to. Anything else is answered 200 and ignored. */
export const STRIPE_HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "charge.refunded",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.closed",
] as const;
export const StripeHandledEventType = z.enum(STRIPE_HANDLED_EVENT_TYPES);
export type StripeHandledEventType = z.infer<typeof StripeHandledEventType>;

// ───────────────────────────── inputs and responses ─────────────────────────────

/**
 * Owner: backend. The `Idempotency-Key` header on every money-moving POST (pay link, manual payment, refund). 8 to 255 characters,
 * letters, digits and `-_:.` only (a UUID is ideal). Missing = 428 `idempotency_key_required`. The same key with a different body =
 * 422 `idempotency_key_reused`. The same key with the same body returns the first answer again and moves no money twice.
 */
export const IdempotencyKey = z
  .string()
  .min(8, "Use an idempotency key of at least 8 characters.")
  .max(255, "Keep the idempotency key under 255 characters.")
  .regex(/^[A-Za-z0-9_:.-]+$/, "Use letters, digits and - _ : . only.");
export type IdempotencyKey = z.infer<typeof IdempotencyKey>;

/**
 * Owner: backend. `POST /invoices/:id/payment-link` (ADMIN, CITY_MANAGER of the invoice's city). The body is EMPTY on purpose: the amount
 * is the invoice's amount due, read by the server (strict: sending `amountMinor` or anything else is 400 `validation_failed`).
 */
export const CreatePaymentLinkInput = z.strictObject({});
export type CreatePaymentLinkInput = z.infer<typeof CreatePaymentLinkInput>;

/**
 * Owner: backend. The answer to `POST /invoices/:id/payment-link`: a Stripe Checkout Session (test mode) for the amount due.
 * `reused` = an open link for this invoice already existed and is returned again (one open card payment per invoice).
 */
export const PaymentLink = z.object({
  paymentId: Uuid,
  invoiceId: Uuid,
  /** Stripe-hosted page (https). Share it with the customer; it carries no secret of ours. */
  url: z.url({ protocol: /^https$/ }),
  amountMinor: NonNegativeMoney.min(1),
  currency: CurrencyCode,
  status: PaymentStatus,
  expiresAt: IsoDateTime,
  reused: z.boolean(),
});
export type PaymentLink = z.infer<typeof PaymentLink>;

/**
 * Owner: backend. `POST /invoices/:id/payments`: money received outside Stripe (cash, bank transfer, other). The same schema as 4a's
 * `RecordPaymentInput` (CARD is refused: cards go through Stripe only). Needs an `Idempotency-Key`. Roles: `MANUAL_PAYMENT_ROLES`.
 * Server checks: `checkManualPayment` (payable invoice, not above the amount due, not in the future, no open card link).
 */
export const RecordCashPaymentInput = RecordPaymentInput;
export type RecordCashPaymentInput = RecordPaymentInput;

/**
 * Owner: backend. `POST /payments/:id/refunds` (ADMIN): the 4a `CreateRefundInput` body plus a required `Idempotency-Key` header,
 * which is also sent to Stripe so a retry never refunds twice. Checked by `checkRefundRequest` under a row lock.
 */
export const RefundInput = CreateRefundInput;
export type RefundInput = CreateRefundInput;

/** Owner: backend. Why a payment FAILED (stored, short). PROPOSED column `payments.failureCode` (see the db handoff). */
export const PaymentFailureCode = z.enum([
  /** The pay link expired unpaid (Stripe event, or the server after the grace period). */
  "expired",
  /** An asynchronous payment method failed after checkout. */
  "async_failed",
  /** Stripe reported a different amount than the stored payment: NOT credited, flagged for a refund at Stripe. */
  "amount_mismatch",
  /** Stripe reported a currency other than PHP: NOT credited, flagged. */
  "currency_mismatch",
  /** The link could not be created at Stripe (network, configuration). No money moved. */
  "provider_error",
  /** A manager cancelled the open link before it was paid. */
  "cancelled",
]);
export type PaymentFailureCode = z.infer<typeof PaymentFailureCode>;

/** Owner: backend. One row of `GET /payments` (ADMIN all cities, CITY_MANAGER own cities). No card data, no provider ids. */
export const PaymentListItem = Payment.extend({
  cityId: Uuid,
  invoiceNumber: z.string().nullable(),
  /** ERASED_CUSTOMER_NAME after an erasure. */
  customerName: z.string(),
  failureCode: PaymentFailureCode.nullable(),
  /** True while the pay link of a PENDING card payment is still open. */
  linkOpen: z.boolean(),
  /** Refunds asked for and not settled yet (minor units). It is already taken off what can still be refunded. 0 when none. */
  pendingRefundMinor: z.number().int().min(0),
  /** Money the customer disputed with their bank and that is not decided yet (minor units, 0 when none). Not a refund; it cannot be refunded meanwhile. */
  pendingDisputeMinor: z.number().int().min(0),
});
export type PaymentListItem = z.infer<typeof PaymentListItem>;

/** Owner: backend. `GET /payments`. City-scoped by the server whatever `cityId` says. Dates filter `createdAt` (UTC days). */
export const PaymentListQuery = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: PaymentStatus.optional(),
  method: PaymentMethod.optional(),
  kind: PaymentKind.optional(),
  cityId: Uuid.optional(),
  invoiceId: Uuid.optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
});
export type PaymentListQuery = z.infer<typeof PaymentListQuery>;

// ───────────────────────────── reconciliation types ─────────────────────────────

/**
 * Owner: backend. What reconciliation can flag on one invoice. Order = display order (most serious first).
 */
export const ReconciliationMismatchKind = z.enum([
  /** Stored paid amount differs from its payments, or Stripe reported a different amount than the stored payment. */
  "AMOUNT_MISMATCH",
  /** The invoice (or its job) says paid but no received payment supports it (SPEC rule 3). */
  "MISSING_PAYMENT",
  /** Money exists that is not credited to this invoice: a payment attached elsewhere, or a late or rejected Stripe payment. */
  "ORPHAN_PAYMENT",
  /** The same provider payment counted twice, or two card payments that together pay more than the total. */
  "DUPLICATE",
  /** Something is not in PHP. */
  "CURRENCY_MISMATCH",
  /** A refund that does not add up: unknown payment, sums that differ from the payment's refunded amount, or refunded money not received. */
  "REFUND_UNMATCHED",
  /** A dispute was opened (PENDING) or lost (SUCCEEDED) on one of the payments. */
  "CHARGEBACK",
  /** More was received than the total (a credit to give back). */
  "OVERPAID",
  /** The stored invoice or payment status is not what the money says it should be. */
  "STATUS_MISMATCH",
  /** A card payment has been PENDING longer than STALE_PENDING_HOURS (its link should have expired). */
  "STALE_PENDING",
]);
export type ReconciliationMismatchKind = z.infer<typeof ReconciliationMismatchKind>;

/** Owner: backend. MATCHED = settled and nothing flagged; OPEN = still owing, nothing flagged; MISMATCH = at least one flag. */
export const ReconciliationState = z.enum(["MATCHED", "OPEN", "MISMATCH"]);
export type ReconciliationState = z.infer<typeof ReconciliationState>;

export const ReconciliationMismatch = z.object({
  kind: ReconciliationMismatchKind,
  paymentId: Uuid.nullable(),
  refundId: Uuid.nullable(),
  /** What the records say it should be (minor units), when a number applies. */
  expectedMinor: z.number().int().nullable(),
  /** What was found. */
  actualMinor: z.number().int().nullable(),
});
export type ReconciliationMismatch = z.infer<typeof ReconciliationMismatch>;

/** Owner: backend. One invoice in the reconciliation view (`GET /reconciliation`). */
export const ReconciliationRow = z.object({
  invoiceId: Uuid,
  invoiceNumber: z.string(),
  cityId: Uuid,
  customerName: z.string(),
  status: InvoiceStatus,
  totalMinor: NonNegativeMoney,
  /** As stored on the invoice. */
  paidMinor: NonNegativeMoney,
  /** Recomputed from the payments and refunds (what `paidMinor` should be). */
  computedPaidMinor: NonNegativeMoney,
  receivedMinor: NonNegativeMoney,
  refundedMinor: NonNegativeMoney,
  amountDueMinor: NonNegativeMoney,
  creditMinor: NonNegativeMoney,
  state: ReconciliationState,
  mismatches: z.array(ReconciliationMismatch).max(200),
});
export type ReconciliationRow = z.infer<typeof ReconciliationRow>;

export const ReconciliationSummary = z.object({
  invoiceCount: z.number().int().min(0),
  matched: z.number().int().min(0),
  open: z.number().int().min(0),
  mismatched: z.number().int().min(0),
  /** How many invoices carry each kind (an invoice with two DUPLICATE flags counts once). Every kind is present, 0 when none. */
  byKind: z.record(ReconciliationMismatchKind, z.number().int().min(0)),
  invoicedMinor: z.number().int().min(0),
  receivedMinor: z.number().int().min(0),
  refundedMinor: z.number().int().min(0),
  outstandingMinor: z.number().int().min(0),
  creditMinor: z.number().int().min(0),
});
export type ReconciliationSummary = z.infer<typeof ReconciliationSummary>;

/** Owner: backend. `GET /reconciliation`. Invoices ISSUED in [from, to] (UTC days, inclusive), at most RECONCILIATION_MAX_DAYS. */
export const ReconciliationQuery = z
  .object({
    from: IsoDate,
    to: IsoDate,
    cityId: Uuid.optional(),
    state: ReconciliationState.optional(),
    kind: ReconciliationMismatchKind.optional(),
    page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine((q) => q.from <= q.to, { message: "The start date must be on or before the end date.", path: ["from"] })
  .refine((q) => daysBetween(q.from, q.to) <= RECONCILIATION_MAX_DAYS, {
    message: `Choose at most ${RECONCILIATION_MAX_DAYS} days.`,
    path: ["to"],
  });
export type ReconciliationQuery = z.infer<typeof ReconciliationQuery>;

/** Owner: backend. `GET /reconciliation`: the summary covers the whole filtered range; `items` is one page. */
export const ReconciliationReport = z.object({
  summary: ReconciliationSummary,
  items: z.array(ReconciliationRow),
  total: z.number().int().min(0),
});
export type ReconciliationReport = z.infer<typeof ReconciliationReport>;

/** Owner: backend. More invoices than this in one reconciliation range answers 422 `reconciliation_too_large` (narrow the dates or pick a city). */
export const RECONCILIATION_MAX_INVOICES = 5_000;

/**
 * Owner: backend. One stored anomaly (`payment_anomalies`): what the webhook or the sweeper found wrong with money, for a person to check.
 * Never deleted; an ADMIN resolves it once with a note. No payload, no card data, no provider ids.
 */
export const PaymentAnomaly = z.object({
  id: Uuid,
  cityId: Uuid,
  invoiceId: Uuid.nullable(),
  paymentId: Uuid.nullable(),
  refundId: Uuid.nullable(),
  kind: ReconciliationMismatchKind,
  /** The amount the event or the sweep reported, when one applies (minor units). */
  amountMinor: z.number().int().min(0).nullable(),
  detectedAt: IsoDateTime,
  resolvedAt: IsoDateTime.nullable(),
  resolvedById: Uuid.nullable(),
  note: z.string().nullable(),
});
export type PaymentAnomaly = z.infer<typeof PaymentAnomaly>;

/** Owner: backend. `GET /reconciliation/anomalies` (ADMIN all cities, CITY_MANAGER own cities). Newest first. Default: unresolved only. */
export const PaymentAnomalyListQuery = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  cityId: Uuid.optional(),
  invoiceId: Uuid.optional(),
  kind: ReconciliationMismatchKind.optional(),
  resolved: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
});
export type PaymentAnomalyListQuery = z.infer<typeof PaymentAnomalyListQuery>;

/** Owner: backend. `POST /reconciliation/anomalies/:id/resolve` (ADMIN): what was checked or done, 3 to 500 characters, no control characters. */
export const ResolveAnomalyInput = z.strictObject({
  note: z
    .string()
    .trim()
    .min(3, "Say what you checked or did, in at least 3 characters.")
    .max(500, "Keep the note under 500 characters.")
    .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/, "The note cannot contain control characters."),
});
export type ResolveAnomalyInput = z.infer<typeof ResolveAnomalyInput>;

/** Owner: backend. `POST /payments/:id/cancel-link` (ADMIN, CITY_MANAGER of the city): empty body (strict). */
export const CancelPaymentLinkInput = z.strictObject({});
export type CancelPaymentLinkInput = z.infer<typeof CancelPaymentLinkInput>;

/** Owner: backend. What `POST /webhooks/stripe` answers when it accepts an event (applied, duplicate, ignored or a business mismatch). */
export const WebhookAck = z.object({ received: z.literal(true) });
export type WebhookAck = z.infer<typeof WebhookAck>;

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Number.POSITIVE_INFINITY;
  return Math.round((b - a) / 86_400_000);
}

// ───────────────────────────── Stripe webhook envelope (only the fields we use) ─────────────────────────────

/** A Stripe object id with its prefix. Letters, digits and `_` (test ids look like `cs_test_a1B2`). */
const stripeId = (...prefixes: string[]) =>
  z.string().max(255).regex(new RegExp(`^(${prefixes.join("|")})_[A-Za-z0-9_]{1,250}$`));
const minor = z.number().int().min(0).max(MAX_MONEY_MINOR);
const currency3 = z.string().regex(/^[A-Za-z]{3}$/);

/**
 * Owner: backend. The verified event, parsed AFTER the signature check. Plain z.object: unknown fields (customer email, card details,
 * addresses) are DROPPED, so nothing we do not use is kept or logged.
 */
export const StripeEventEnvelope = z.object({
  id: stripeId("evt"),
  object: z.literal("event"),
  type: z.string().min(1).max(120),
  livemode: z.boolean(),
  /** Unix seconds (UTC). */
  created: z.number().int().positive(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
export type StripeEventEnvelope = z.infer<typeof StripeEventEnvelope>;

export const StripeCheckoutSession = z.object({
  id: stripeId("cs"),
  object: z.literal("checkout.session"),
  mode: z.string(),
  amount_total: minor.nullable(),
  currency: currency3.nullable(),
  payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
  payment_intent: stripeId("pi").nullable(),
});
export const StripePaymentIntent = z.object({
  id: stripeId("pi"),
  object: z.literal("payment_intent"),
  amount: minor,
  amount_received: minor,
  currency: currency3,
});
export const StripeCharge = z.object({
  id: stripeId("ch", "py"),
  object: z.literal("charge"),
  amount: minor,
  amount_refunded: minor,
  currency: currency3,
  payment_intent: stripeId("pi").nullable(),
});
export const StripeRefund = z.object({
  id: stripeId("re", "pyr"),
  object: z.literal("refund"),
  amount: minor,
  currency: currency3,
  status: z.enum(["pending", "requires_action", "succeeded", "failed", "canceled"]),
  payment_intent: stripeId("pi").nullable(),
  /** Only `dispatchly_refund_id` is read: a LOOKUP HINT for a refund we created, always verified against the stored row. */
  metadata: z.record(z.string(), z.string()).optional(),
});
export const StripeDispute = z.object({
  id: stripeId("dp", "du"),
  object: z.literal("dispute"),
  amount: minor,
  currency: currency3,
  status: z.string().max(40),
  payment_intent: stripeId("pi").nullable(),
});

/**
 * Owner: backend. A verified Stripe event reduced to what the state machine needs. Ids are Stripe ids, amounts are minor units,
 * `currency` is upper case, `occurredAt` is the event's `created` time (UTC).
 */
export type PaymentProviderEvent =
  | { kind: "CHECKOUT_PAID"; sessionId: string; intentId: string; amountMinor: number; currency: string; occurredAt: Date }
  | { kind: "CHECKOUT_UNPAID"; sessionId: string; occurredAt: Date }
  | { kind: "CHECKOUT_FAILED"; sessionId: string; reason: "expired" | "async_failed"; occurredAt: Date }
  | { kind: "INTENT_SUCCEEDED"; intentId: string; amountMinor: number; currency: string; occurredAt: Date }
  | { kind: "INTENT_FAILED"; intentId: string; occurredAt: Date }
  | { kind: "CHARGE_REFUNDED"; intentId: string; amountRefundedMinor: number; currency: string; occurredAt: Date }
  | {
      kind: "REFUND";
      refundRef: string;
      intentId: string;
      amountMinor: number;
      currency: string;
      status: RefundStatus;
      /** Our refund id from metadata: a lookup hint only, verified against the stored refund (payment, amount, PENDING, no ref yet). */
      refundHint: string | null;
      occurredAt: Date;
    }
  | { kind: "DISPUTE_OPENED"; disputeRef: string; intentId: string; amountMinor: number; currency: string; occurredAt: Date }
  | {
      kind: "DISPUTE_CLOSED";
      disputeRef: string;
      intentId: string;
      amountMinor: number;
      currency: string;
      outcome: "LOST" | "WON";
      occurredAt: Date;
    };

/**
 * Owner: backend. What to do with a verified webhook body. `livemode` = a live event reached the test endpoint (never applied);
 * `unhandled_type` = a type we are not subscribed to; `not_ours` = a handled type about something we never create (e.g. a
 * subscription checkout); `malformed` = a handled type whose object does not have the fields we need (answered 400, see PAYMENTS.md).
 */
export type NormalizeResult =
  | { ok: true; eventId: string; type: StripeHandledEventType; event: PaymentProviderEvent }
  | { ok: false; eventId: string | null; reason: "livemode" | "unhandled_type" | "not_ours" | "malformed" };

/**
 * Owner: backend. Pure. Turns the JSON of a VERIFIED Stripe event into a `PaymentProviderEvent`. Never throws. Call it only after the
 * signature and timestamp were checked on the raw body (see PAYMENTS.md §2).
 */
export function normalizeStripeEvent(json: unknown): NormalizeResult {
  const env = StripeEventEnvelope.safeParse(json);
  if (!env.success) return { ok: false, eventId: null, reason: "malformed" };
  const { id: eventId, livemode, created } = env.data;
  if (livemode) return { ok: false, eventId, reason: "livemode" };
  const type = StripeHandledEventType.safeParse(env.data.type);
  if (!type.success) return { ok: false, eventId, reason: "unhandled_type" };
  const occurredAt = new Date(created * 1000);
  const obj = env.data.data.object;
  const ok = (event: PaymentProviderEvent): NormalizeResult => ({ ok: true, eventId, type: type.data, event });
  const bad: NormalizeResult = { ok: false, eventId, reason: "malformed" };

  switch (type.data) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired": {
      const s = StripeCheckoutSession.safeParse(obj);
      if (!s.success) return bad;
      if (s.data.mode !== "payment") return { ok: false, eventId, reason: "not_ours" };
      if (type.data === "checkout.session.expired") return ok({ kind: "CHECKOUT_FAILED", sessionId: s.data.id, reason: "expired", occurredAt });
      if (type.data === "checkout.session.async_payment_failed")
        return ok({ kind: "CHECKOUT_FAILED", sessionId: s.data.id, reason: "async_failed", occurredAt });
      if (s.data.payment_status !== "paid") return ok({ kind: "CHECKOUT_UNPAID", sessionId: s.data.id, occurredAt });
      if (s.data.payment_intent === null || s.data.amount_total === null || s.data.currency === null) return bad;
      return ok({
        kind: "CHECKOUT_PAID",
        sessionId: s.data.id,
        intentId: s.data.payment_intent,
        amountMinor: s.data.amount_total,
        currency: s.data.currency.toUpperCase(),
        occurredAt,
      });
    }
    case "payment_intent.succeeded":
    case "payment_intent.payment_failed": {
      const p = StripePaymentIntent.safeParse(obj);
      if (!p.success) return bad;
      if (type.data === "payment_intent.payment_failed") return ok({ kind: "INTENT_FAILED", intentId: p.data.id, occurredAt });
      return ok({ kind: "INTENT_SUCCEEDED", intentId: p.data.id, amountMinor: p.data.amount_received, currency: p.data.currency.toUpperCase(), occurredAt });
    }
    case "charge.refunded": {
      const c = StripeCharge.safeParse(obj);
      if (!c.success) return bad;
      if (c.data.payment_intent === null) return { ok: false, eventId, reason: "not_ours" };
      return ok({
        kind: "CHARGE_REFUNDED",
        intentId: c.data.payment_intent,
        amountRefundedMinor: c.data.amount_refunded,
        currency: c.data.currency.toUpperCase(),
        occurredAt,
      });
    }
    case "refund.created":
    case "refund.updated":
    case "refund.failed": {
      const r = StripeRefund.safeParse(obj);
      if (!r.success) return bad;
      if (r.data.payment_intent === null) return { ok: false, eventId, reason: "not_ours" };
      const hint = r.data.metadata?.["dispatchly_refund_id"];
      return ok({
        kind: "REFUND",
        refundRef: r.data.id,
        intentId: r.data.payment_intent,
        amountMinor: r.data.amount,
        currency: r.data.currency.toUpperCase(),
        status: r.data.status === "succeeded" ? "SUCCEEDED" : r.data.status === "failed" || r.data.status === "canceled" ? "FAILED" : "PENDING",
        refundHint: hint !== undefined && Uuid.safeParse(hint).success ? hint : null,
        occurredAt,
      });
    }
    case "charge.dispute.created":
    case "charge.dispute.closed": {
      const d = StripeDispute.safeParse(obj);
      if (!d.success) return bad;
      if (d.data.payment_intent === null) return { ok: false, eventId, reason: "not_ours" };
      const base = { disputeRef: d.data.id, intentId: d.data.payment_intent, amountMinor: d.data.amount, currency: d.data.currency.toUpperCase(), occurredAt };
      if (type.data === "charge.dispute.created") return ok({ kind: "DISPUTE_OPENED", ...base });
      if (d.data.status === "lost") return ok({ kind: "DISPUTE_CLOSED", ...base, outcome: "LOST" });
      if (d.data.status === "won" || d.data.status === "warning_closed") return ok({ kind: "DISPUTE_CLOSED", ...base, outcome: "WON" });
      return bad;
    }
  }
}

// ───────────────────────────── signature helpers ─────────────────────────────

/**
 * Owner: backend. Pure. Splits a `Stripe-Signature` header (`t=...,v1=...,v1=...,v0=...`) into the signed timestamp and every v1
 * signature. Other schemes (v0, debug fields) are ignored, as Stripe asks, so a downgrade is impossible. Returns null when the header
 * is missing, longer than 4 KiB, has no or two `t`, a non-numeric `t`, or no well-formed v1 (64 hex characters).
 * The HMAC itself is checked in the API on the RAW body (stripe.webhooks.constructEvent), never here.
 */
export function parseStripeSignatureHeader(header: string | undefined | null): { timestamp: number; v1: string[] } | null {
  if (typeof header !== "string" || header.length === 0 || header.length > 4096) return null;
  let timestamp: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) {
      v1.push(value);
    }
  }
  if (timestamp === null || v1.length === 0) return null;
  return { timestamp, v1 };
}

/**
 * Owner: backend. Pure. Is the signed timestamp within the tolerance of now (both seconds since the epoch)? A timestamp too far in
 * the future is refused as well (clock attack). Throws RangeError for a tolerance outside 1..STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS
 * (0 would switch the replay check off).
 */
export function checkSignatureTimestamp(
  timestampSeconds: number,
  nowSeconds: number,
  toleranceSeconds: number = STRIPE_SIGNATURE_TOLERANCE_SECONDS,
): "ok" | "too_old" | "too_new" {
  if (!Number.isSafeInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS)
    throw new RangeError(`tolerance must be 1..${STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS} seconds`);
  if (!Number.isFinite(timestampSeconds) || !Number.isFinite(nowSeconds)) return "too_old";
  if (nowSeconds - timestampSeconds > toleranceSeconds) return "too_old";
  if (timestampSeconds - nowSeconds > toleranceSeconds) return "too_new";
  return "ok";
}

/**
 * Owner: backend. Pure. Boot check: refuse to start payments unless BOTH keys are test-mode shaped. `sk_test_` (or a restricted
 * `rk_test_`) secret key and a `whsec_` webhook secret. Returns the problems (empty = fine); never echoes the values.
 */
export function stripeConfigProblems(secretKey: string | undefined, webhookSecret: string | undefined): string[] {
  const out: string[] = [];
  if (!secretKey) out.push("STRIPE_SECRET_KEY is empty");
  else if (!/^(sk|rk)_test_[A-Za-z0-9]{10,}$/.test(secretKey)) out.push("STRIPE_SECRET_KEY must be a TEST key (sk_test_ or rk_test_)");
  if (!webhookSecret) out.push("STRIPE_WEBHOOK_SECRET is empty");
  else if (!/^whsec_[A-Za-z0-9]{10,}$/.test(webhookSecret)) out.push("STRIPE_WEBHOOK_SECRET must start with whsec_");
  return out;
}

// ───────────────────────────── amount helpers ─────────────────────────────

/**
 * Owner: backend. Pure. Does the provider's amount and currency equal what we expect (the stored payment, whose amount was the
 * invoice's amount due when the link was made)? Currency is checked first and must be PHP. Never throws.
 */
export function verifyProviderAmount(input: {
  eventAmountMinor: number;
  eventCurrency: string;
  expectedAmountMinor: number;
  expectedCurrency?: string;
}): { ok: true } | { ok: false; mismatch: "AMOUNT_MISMATCH" | "CURRENCY_MISMATCH" } {
  const expectedCurrency = (input.expectedCurrency ?? CURRENCY).toUpperCase();
  const cur = typeof input.eventCurrency === "string" ? input.eventCurrency.toUpperCase() : "";
  if (cur !== CURRENCY || cur !== expectedCurrency) return { ok: false, mismatch: "CURRENCY_MISMATCH" };
  if (!Number.isSafeInteger(input.eventAmountMinor) || input.eventAmountMinor !== input.expectedAmountMinor)
    return { ok: false, mismatch: "AMOUNT_MISMATCH" };
  return { ok: true };
}

/** Owner: backend. An open card payment (PENDING, with a pay link) as `paymentLinkPlan` sees it. */
export interface OpenCardPayment {
  paymentId: string;
  amountMinor: number;
  /** Null when the Stripe session was never created (provider error or a crash in between). */
  expiresAt: Date | null;
  createdAt: Date;
}

export type PaymentLinkPlan =
  | { action: "REUSE"; paymentId: string }
  | { action: "CREATE"; amountMinor: number; closeExpiredPaymentId: string | null }
  | { action: "REFUSE"; code: "invoice_not_payable" | "invoice_has_pending_payment" };

/**
 * Owner: backend. Pure. What `POST /invoices/:id/payment-link` does, from the LOCKED invoice. The amount is the invoice's amount due,
 * computed here from stored totals: the client never sends one.
 *   - DRAFT, VOID, PAID or nothing due -> REFUSE invoice_not_payable.
 *   - an open link with at least PAYMENT_LINK_REUSE_MIN_MINUTES left -> REUSE it (one open card payment per invoice).
 *   - an open link past expiresAt + PAYMENT_LINK_EXPIRY_GRACE_MINUTES (or never created and older than the grace) -> CREATE, closing it.
 *   - an open link that expires soon but not yet past the grace -> REFUSE invoice_has_pending_payment (try again in a few minutes).
 */
export function paymentLinkPlan(
  invoice: { status: InvoiceStatus; totalMinor: number; paidMinor: number },
  open: OpenCardPayment | null,
  now: Date,
): PaymentLinkPlan {
  if (invoice.status !== "SENT" && invoice.status !== "PART_PAID") return { action: "REFUSE", code: "invoice_not_payable" };
  const { amountDueMinor } = invoiceAmountDue(invoice.totalMinor, invoice.paidMinor);
  if (amountDueMinor <= 0) return { action: "REFUSE", code: "invoice_not_payable" };
  if (open === null) return { action: "CREATE", amountMinor: amountDueMinor, closeExpiredPaymentId: null };
  const grace = PAYMENT_LINK_EXPIRY_GRACE_MINUTES * 60_000;
  if (open.expiresAt === null) {
    return now.getTime() - open.createdAt.getTime() > grace
      ? { action: "CREATE", amountMinor: amountDueMinor, closeExpiredPaymentId: open.paymentId }
      : { action: "REFUSE", code: "invoice_has_pending_payment" };
  }
  const left = open.expiresAt.getTime() - now.getTime();
  if (left >= PAYMENT_LINK_REUSE_MIN_MINUTES * 60_000) return { action: "REUSE", paymentId: open.paymentId };
  if (-left > grace) return { action: "CREATE", amountMinor: amountDueMinor, closeExpiredPaymentId: open.paymentId };
  return { action: "REFUSE", code: "invoice_has_pending_payment" };
}

/**
 * Owner: backend. Pure. Server checks for a manual (cash, bank, other) payment, in this order. Partial payments are allowed; paying more
 * than the amount due is not (OPEN OWNER DECISION: accept overpayment as a credit?).
 */
export function checkManualPayment(
  input: { amountMinor: number; receivedAt: string },
  invoice: { status: InvoiceStatus; totalMinor: number; paidMinor: number; hasPendingCardPayment: boolean },
  now: Date,
): { ok: true } | { ok: false; status: 409 | 422; code: "invoice_not_payable" | "invoice_has_pending_payment" | "payment_exceeds_balance" | "received_at_in_future" | "received_at_too_old" } {
  if (invoice.status !== "SENT" && invoice.status !== "PART_PAID") return { ok: false, status: 409, code: "invoice_not_payable" };
  const { amountDueMinor } = invoiceAmountDue(invoice.totalMinor, invoice.paidMinor);
  if (amountDueMinor <= 0) return { ok: false, status: 409, code: "invoice_not_payable" };
  if (invoice.hasPendingCardPayment) return { ok: false, status: 409, code: "invoice_has_pending_payment" };
  if (input.amountMinor > amountDueMinor) return { ok: false, status: 422, code: "payment_exceeds_balance" };
  const at = Date.parse(input.receivedAt);
  if (Number.isNaN(at) || at > now.getTime() + MANUAL_PAYMENT_FUTURE_SKEW_MINUTES * 60_000)
    return { ok: false, status: 422, code: "received_at_in_future" };
  if (at < now.getTime() - MANUAL_PAYMENT_MAX_AGE_DAYS * 86_400_000) return { ok: false, status: 422, code: "received_at_too_old" };
  return { ok: true };
}

/** Owner: backend. A refund or chargeback as the money rules see it. */
export interface RefundState {
  kind: RefundKind;
  status: RefundStatus;
  amountMinor: number;
}

/**
 * Owner: backend. Pure. How much of a payment can still be refunded: amount − refunded − every PENDING refund or open chargeback.
 * 0 unless the payment is SUCCEEDED (a REFUNDED payment is fully refunded; PENDING and FAILED received nothing).
 */
export function refundableMinor(
  payment: { status: PaymentStatus; amountMinor: number; refundedMinor: number },
  refunds: readonly RefundState[],
): number {
  if (payment.status !== "SUCCEEDED") return 0;
  let pending = 0;
  for (const r of refunds) if (r.status === "PENDING") pending += r.amountMinor;
  return Math.max(0, payment.amountMinor - payment.refundedMinor - pending);
}

/** Owner: backend. Pure. The refund route's check, run under `SELECT ... FOR UPDATE` on the payment. */
export function checkRefundRequest(
  amountMinor: number,
  payment: { status: PaymentStatus; amountMinor: number; refundedMinor: number },
  refunds: readonly RefundState[],
): { ok: true } | { ok: false; status: 409 | 422; code: "payment_not_refundable" | "refund_exceeds_payment" } {
  if (payment.status !== "SUCCEEDED") return { ok: false, status: 409, code: "payment_not_refundable" };
  const left = refundableMinor(payment, refunds);
  if (left <= 0) return { ok: false, status: 409, code: "payment_not_refundable" };
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > left) return { ok: false, status: 422, code: "refund_exceeds_payment" };
  return { ok: true };
}

/**
 * Owner: backend. Pure. SPEC rule 3: a job moves DONE -> PAID only when its invoice is PAID by recorded payments. Nothing else moves.
 * A refund that takes the invoice back from PAID does NOT reopen the job (PAID is final in job-state.ts); reconciliation flags it as
 * MISSING_PAYMENT instead (OPEN OWNER DECISION: should a full refund or a lost chargeback move the job back to DONE?).
 */
export function jobStatusAfterInvoice(jobStatus: JobStatus, invoiceStatus: InvoiceStatus): JobStatus {
  return jobStatus === "DONE" && invoiceStatus === "PAID" ? "PAID" : jobStatus;
}

// ───────────────────────────── the webhook state machine ─────────────────────────────

/** Owner: backend. The stored payment the event points at (found by provider reference, company and city taken from it). */
export interface StoredPaymentState {
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor: number;
  currency: string;
  /** The PaymentIntent id, set once when the payment succeeded (or was rejected for a wrong amount). */
  providerIntentRef: string | null;
  /** Every refund and chargeback already stored on the payment (for `refundableMinor`). */
  refunds: readonly RefundState[];
}

/** Owner: backend. What the API (or the database function) found for an event before deciding. Null = not found. */
export interface PaymentEventTarget {
  payment: StoredPaymentState | null;
  /** For REFUND and DISPUTE_* events: the refund or chargeback found by its provider reference (or by the verified hint). */
  refund: RefundState | null;
}

/** Why an event changes nothing. Logged with the event id and type, never with the payload. */
export type PaymentEventNoop =
  | "unknown_target"
  | "already_applied"
  | "stale_event"
  | "awaiting_async"
  | "attempt_failed"
  | "informational";

export type PaymentEventAction =
  | { action: "NOOP"; reason: PaymentEventNoop }
  | { action: "PAYMENT_SUCCEEDED"; intentId: string; paidAt: Date }
  | { action: "PAYMENT_FAILED"; failureCode: PaymentFailureCode; intentId: string | null }
  | { action: "REFUND_INSERT"; kind: RefundKind; status: RefundStatus; amountMinor: number; providerRef: string; settledAt: Date | null }
  | { action: "REFUND_SETTLE"; status: "SUCCEEDED" | "FAILED"; providerRef: string; settledAt: Date };

/**
 * Owner: backend. One decision: an action and, when something is wrong, an anomaly to store for reconciliation (PROPOSED table
 * payment_anomalies). The caller applies both in the SAME transaction as the webhook_events insert.
 */
export type PaymentEventDecision = PaymentEventAction & { anomaly: { kind: ReconciliationMismatchKind; amountMinor: number | null } | null };

const noop = (reason: PaymentEventNoop, anomaly: PaymentEventDecision["anomaly"] = null): PaymentEventDecision => ({ action: "NOOP", reason, anomaly });
const flag = (kind: ReconciliationMismatchKind, amountMinor: number | null = null) => ({ kind, amountMinor });

/**
 * Owner: backend. Pure, total and deterministic. THE webhook state machine (table in docs/PAYMENTS.md §5). Given a verified event and
 * the stored state it points at, says what to change. It never throws and never returns a move the database guards would refuse:
 *   payment PENDING -> SUCCEEDED | FAILED;  refund/chargeback PENDING -> SUCCEEDED | FAILED;  new refunds only on a SUCCEEDED payment and
 *   never above `refundableMinor`. Everything else (replays, older events, unknown objects) is a NOOP, with an anomaly when money is
 *   out of line. Replaying the same event against the state it produced is always a NOOP.
 */
export function decidePaymentEvent(event: PaymentProviderEvent, target: PaymentEventTarget): PaymentEventDecision {
  const p = target.payment;
  switch (event.kind) {
    case "CHECKOUT_PAID": {
      if (p === null) return noop("unknown_target");
      if (p.status === "PENDING") {
        const v = verifyProviderAmount({ eventAmountMinor: event.amountMinor, eventCurrency: event.currency, expectedAmountMinor: p.amountMinor, expectedCurrency: p.currency });
        if (!v.ok)
          return {
            action: "PAYMENT_FAILED",
            failureCode: v.mismatch === "AMOUNT_MISMATCH" ? "amount_mismatch" : "currency_mismatch",
            intentId: event.intentId,
            anomaly: flag(v.mismatch, event.amountMinor),
          };
        return { action: "PAYMENT_SUCCEEDED", intentId: event.intentId, paidAt: event.occurredAt, anomaly: null };
      }
      if (p.status === "FAILED") {
        // money taken for a payment we already closed (expired, cancelled, or rejected): never credited, flagged for a refund
        return p.providerIntentRef === event.intentId ? noop("already_applied") : noop("stale_event", flag("ORPHAN_PAYMENT", event.amountMinor));
      }
      // SUCCEEDED or REFUNDED
      return p.providerIntentRef === event.intentId ? noop("already_applied") : noop("already_applied", flag("DUPLICATE", event.amountMinor));
    }
    case "CHECKOUT_UNPAID":
      return noop("awaiting_async");
    case "CHECKOUT_FAILED": {
      if (p === null) return noop("unknown_target");
      if (p.status === "PENDING") return { action: "PAYMENT_FAILED", failureCode: event.reason, intentId: null, anomaly: null };
      return noop(p.status === "FAILED" ? "already_applied" : "stale_event");
    }
    case "INTENT_SUCCEEDED": {
      // checkout.session.completed is the event that credits; this one only cross-checks a payment that already has the intent id
      if (p === null || p.status === "PENDING") return noop("unknown_target");
      if (p.status === "FAILED") return noop("informational");
      const v = verifyProviderAmount({ eventAmountMinor: event.amountMinor, eventCurrency: event.currency, expectedAmountMinor: p.amountMinor, expectedCurrency: p.currency });
      return v.ok ? noop("already_applied") : noop("informational", flag(v.mismatch, event.amountMinor));
    }
    case "INTENT_FAILED":
      // one card attempt failed; the customer may try again on the same link. The link's expiry closes the payment.
      return noop("attempt_failed");
    case "CHARGE_REFUNDED":
      // cumulative snapshot that may arrive before or after the refund.* events; those carry the refund id and are authoritative
      return noop("informational");
    case "REFUND":
      return decideRefund(event, p, target.refund);
    case "DISPUTE_OPENED": {
      if (p === null) return noop("unknown_target");
      if (event.currency !== CURRENCY) return noop("informational", flag("CURRENCY_MISMATCH", event.amountMinor));
      if (target.refund !== null) return noop("already_applied");
      if (p.status !== "SUCCEEDED" || event.amountMinor < 1 || event.amountMinor > refundableMinor(p, p.refunds))
        return noop("informational", flag("CHARGEBACK", event.amountMinor));
      return { action: "REFUND_INSERT", kind: "CHARGEBACK", status: "PENDING", amountMinor: event.amountMinor, providerRef: event.disputeRef, settledAt: null, anomaly: null };
    }
    case "DISPUTE_CLOSED": {
      if (p === null) return noop("unknown_target");
      if (event.currency !== CURRENCY) return noop("informational", flag("CURRENCY_MISMATCH", event.amountMinor));
      const r = target.refund;
      const want = event.outcome === "LOST" ? "SUCCEEDED" : "FAILED";
      if (r !== null) {
        if (r.status === "PENDING") return { action: "REFUND_SETTLE", status: want, providerRef: event.disputeRef, settledAt: event.occurredAt, anomaly: null };
        return r.status === want ? noop("already_applied") : noop("stale_event", flag("CHARGEBACK", event.amountMinor));
      }
      const storable = p.status === "SUCCEEDED" && event.amountMinor >= 1 && event.amountMinor <= refundableMinor(p, p.refunds);
      if (event.outcome === "WON") {
        // Nothing was lost, but remember it (FAILED moves no money): a "created" event arriving late must find it closed (QA-4B-01).
        if (!storable) return noop("informational");
        return { action: "REFUND_INSERT", kind: "CHARGEBACK", status: "FAILED", amountMinor: event.amountMinor, providerRef: event.disputeRef, settledAt: null, anomaly: null };
      }
      if (!storable) return noop("informational", flag("CHARGEBACK", event.amountMinor));
      return { action: "REFUND_INSERT", kind: "CHARGEBACK", status: "SUCCEEDED", amountMinor: event.amountMinor, providerRef: event.disputeRef, settledAt: event.occurredAt, anomaly: null };
    }
  }
}

function decideRefund(
  event: Extract<PaymentProviderEvent, { kind: "REFUND" }>,
  p: StoredPaymentState | null,
  r: RefundState | null,
): PaymentEventDecision {
  if (p === null) return noop("unknown_target");
  if (event.currency !== CURRENCY) return noop("informational", flag("CURRENCY_MISMATCH", event.amountMinor));
  if (r !== null) {
    if (r.amountMinor !== event.amountMinor) return noop("informational", flag("AMOUNT_MISMATCH", event.amountMinor));
    if (r.status === "PENDING") {
      if (event.status === "PENDING") return noop("already_applied");
      return { action: "REFUND_SETTLE", status: event.status, providerRef: event.refundRef, settledAt: event.occurredAt, anomaly: null };
    }
    if (r.status === event.status) return noop("already_applied");
    // a settled refund reported in another state: an older event (PENDING) is stale; SUCCEEDED <-> FAILED is a real conflict
    return event.status === "PENDING" ? noop("stale_event") : noop("stale_event", flag("REFUND_UNMATCHED", event.amountMinor));
  }
  // not ours by reference: a refund made in the Stripe dashboard (or the hint did not verify)
  if (event.status === "FAILED") return noop("informational");
  if (p.status !== "SUCCEEDED" || event.amountMinor < 1 || event.amountMinor > refundableMinor(p, p.refunds))
    return noop("informational", flag("REFUND_UNMATCHED", event.amountMinor));
  return {
    action: "REFUND_INSERT",
    kind: "REFUND",
    status: event.status,
    amountMinor: event.amountMinor,
    providerRef: event.refundRef,
    settledAt: event.status === "SUCCEEDED" ? event.occurredAt : null,
    anomaly: null,
  };
}

// ───────────────────────────── reconciliation ─────────────────────────────

export interface ReconcileInvoice {
  id: string;
  status: InvoiceStatus;
  currency: string;
  totalMinor: number;
  paidMinor: number;
  /** The invoice's job status, when it has a job (SPEC rule 3: a PAID job needs a PAID invoice). */
  jobStatus?: JobStatus | null;
}
export interface ReconcilePayment {
  id: string;
  invoiceId: string | null;
  status: PaymentStatus;
  method: PaymentMethod;
  currency: string;
  amountMinor: number;
  refundedMinor: number;
  providerRef: string | null;
  providerIntentRef?: string | null;
  createdAt: Date;
}
export interface ReconcileRefund {
  id: string;
  paymentId: string;
  kind: RefundKind;
  status: RefundStatus;
  amountMinor: number;
}
/** An unresolved anomaly the webhook stored (PROPOSED table payment_anomalies) for this invoice or one of its payments. */
export interface ReconcileAnomaly {
  kind: ReconciliationMismatchKind;
  paymentId: string | null;
  refundId: string | null;
  amountMinor: number | null;
}

export type ReconcileResult = Pick<
  ReconciliationRow,
  "invoiceId" | "computedPaidMinor" | "receivedMinor" | "refundedMinor" | "amountDueMinor" | "creditMinor" | "state" | "mismatches"
>;

const KIND_ORDER = new Map(ReconciliationMismatchKind.options.map((k, i) => [k, i] as const));
const COUNTED: readonly PaymentStatus[] = ["SUCCEEDED", "REFUNDED"];
const nonNeg = (n: number) => (Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0);

/**
 * Owner: backend. Pure, deterministic, never throws (it is a diagnostic: bad data becomes a flag, not an exception).
 * Compares one invoice with the payments and refunds handed in (normally: those attached to it, plus anything that names it), and the
 * stored anomalies. The mismatches are sorted by kind (ReconciliationMismatchKind order), then payment id, then refund id.
 *
 *   counted   = SUCCEEDED or REFUNDED payments attached to this invoice in the invoice's currency
 *   received  = Σ counted amount;  refunded = Σ counted refunded;  computedPaid = received − refunded
 *   state     = MISMATCH if any flag; else MATCHED when VOID or nothing is due; else OPEN
 */
export function reconcile(
  invoice: ReconcileInvoice,
  payments: readonly ReconcilePayment[],
  refunds: readonly ReconcileRefund[],
  options: { now?: Date; anomalies?: readonly ReconcileAnomaly[] } = {},
): ReconcileResult {
  const out: ReconciliationMismatch[] = [];
  const add = (kind: ReconciliationMismatchKind, paymentId: string | null, refundId: string | null, expected: number | null, actual: number | null) =>
    out.push({ kind, paymentId, refundId, expectedMinor: expected, actualMinor: actual });
  const invCurrency = typeof invoice.currency === "string" ? invoice.currency.toUpperCase() : "";
  const total = nonNeg(invoice.totalMinor);

  if (invCurrency !== CURRENCY) add("CURRENCY_MISMATCH", null, null, null, null);

  const byPayment = new Map<string, ReconcileRefund[]>();
  for (const r of refunds) {
    const list = byPayment.get(r.paymentId);
    if (list) list.push(r);
    else byPayment.set(r.paymentId, [r]);
  }
  const paymentIds = new Set(payments.map((p) => p.id));

  let received = 0;
  let refunded = 0;
  const counted: ReconcilePayment[] = [];
  for (const p of payments) {
    const isCounted = COUNTED.includes(p.status);
    const pCurrency = typeof p.currency === "string" ? p.currency.toUpperCase() : "";
    if (pCurrency !== CURRENCY || pCurrency !== invCurrency) {
      add("CURRENCY_MISMATCH", p.id, null, null, nonNeg(p.amountMinor));
      continue;
    }
    if (p.invoiceId !== invoice.id) {
      if (isCounted) add("ORPHAN_PAYMENT", p.id, null, null, nonNeg(p.amountMinor) - nonNeg(p.refundedMinor));
      continue;
    }
    const amount = nonNeg(p.amountMinor);
    const pRefunded = nonNeg(p.refundedMinor);
    const own = byPayment.get(p.id) ?? [];
    const succeededRefunds = own.filter((r) => r.status === "SUCCEEDED").reduce((s, r) => s + nonNeg(r.amountMinor), 0);
    if (succeededRefunds !== pRefunded) add("REFUND_UNMATCHED", p.id, null, succeededRefunds, pRefunded);
    if (!isCounted && pRefunded > 0) add("REFUND_UNMATCHED", p.id, null, 0, pRefunded);
    if (pRefunded > amount || (p.status === "REFUNDED") !== (isCounted && pRefunded === amount))
      add("STATUS_MISMATCH", p.id, null, null, pRefunded);
    if (p.status === "PENDING" && options.now !== undefined && options.now.getTime() - p.createdAt.getTime() > STALE_PENDING_HOURS * 3_600_000)
      add("STALE_PENDING", p.id, null, null, amount);
    for (const r of own) {
      if (r.kind === "CHARGEBACK" && r.status !== "FAILED") add("CHARGEBACK", p.id, r.id, null, nonNeg(r.amountMinor));
      if (r.status === "SUCCEEDED" && !isCounted) add("REFUND_UNMATCHED", p.id, r.id, null, nonNeg(r.amountMinor));
    }
    if (isCounted) {
      counted.push(p);
      received += amount;
      refunded += Math.min(pRefunded, amount);
    }
  }
  for (const r of refunds) if (!paymentIds.has(r.paymentId)) add("REFUND_UNMATCHED", null, r.id, null, nonNeg(r.amountMinor));

  // duplicates: the same provider object counted twice, or two equal card payments that together still hold more than the total
  // (one refunded in full holds nothing: paying again after a refund is not a duplicate, QA-4B-02)
  const seen = new Map<string, string>();
  for (const p of counted) {
    for (const ref of [p.providerRef, p.providerIntentRef ?? null]) {
      if (ref === null) continue;
      const first = seen.get(ref);
      if (first !== undefined && first !== p.id) add("DUPLICATE", p.id, null, null, nonNeg(p.amountMinor));
      else seen.set(ref, p.id);
    }
  }
  const held = (p: ReconcilePayment) => Math.max(0, nonNeg(p.amountMinor) - nonNeg(p.refundedMinor));
  const cards = counted.filter((p) => p.method === "CARD" && held(p) > 0);
  for (let i = 0; i < cards.length; i++)
    for (let j = 0; j < i; j++) {
      const a = cards[j]!;
      const b = cards[i]!;
      if (a.amountMinor === b.amountMinor && held(a) + held(b) > total && a.providerRef !== b.providerRef)
        add("DUPLICATE", b.id, null, null, nonNeg(b.amountMinor));
    }

  const computedPaid = received - refunded;
  const due = Math.max(0, total - computedPaid);
  const credit = Math.max(0, computedPaid - total);
  if (computedPaid !== invoice.paidMinor) add("AMOUNT_MISMATCH", null, null, computedPaid, invoice.paidMinor);
  if (credit > 0 && invoice.status !== "VOID") add("OVERPAID", null, null, total, computedPaid);

  if (invoice.status === "VOID") {
    if (computedPaid > 0) add("STATUS_MISMATCH", null, null, 0, computedPaid);
  } else if (invoice.status !== "DRAFT" && Number.isSafeInteger(total) && total <= MAX_MONEY_MINOR && computedPaid <= MAX_MONEY_MINOR) {
    const expected = invoiceStatusAfterPayments(invoice.status, total, computedPaid);
    if (expected !== invoice.status) add("STATUS_MISMATCH", null, null, null, null);
  }
  if ((invoice.status === "PAID" || invoice.status === "PART_PAID") && computedPaid === 0) add("MISSING_PAYMENT", null, null, total, 0);
  if (invoice.jobStatus === "PAID" && (invoice.status !== "PAID" || computedPaid < total)) add("MISSING_PAYMENT", null, null, total, computedPaid);

  for (const a of options.anomalies ?? []) add(a.kind, a.paymentId, a.refundId, null, a.amountMinor);

  out.sort(
    (x, y) =>
      KIND_ORDER.get(x.kind)! - KIND_ORDER.get(y.kind)! ||
      (x.paymentId ?? "").localeCompare(y.paymentId ?? "") ||
      (x.refundId ?? "").localeCompare(y.refundId ?? ""),
  );
  const state: ReconciliationState = out.length > 0 ? "MISMATCH" : invoice.status === "VOID" || due === 0 ? "MATCHED" : "OPEN";
  return {
    invoiceId: invoice.id,
    computedPaidMinor: computedPaid,
    receivedMinor: received,
    refundedMinor: refunded,
    amountDueMinor: invoice.status === "VOID" ? 0 : due,
    creditMinor: credit,
    state,
    mismatches: out,
  };
}

/** Owner: backend. Pure. Totals over reconciled rows (the summary of `GET /reconciliation`). */
export function summarizeReconciliation(
  rows: readonly (ReconcileResult & { totalMinor: number; status: InvoiceStatus })[],
): ReconciliationSummary {
  const byKind = Object.fromEntries(ReconciliationMismatchKind.options.map((k) => [k, 0])) as Record<ReconciliationMismatchKind, number>;
  const s = { invoiceCount: 0, matched: 0, open: 0, mismatched: 0, invoicedMinor: 0, receivedMinor: 0, refundedMinor: 0, outstandingMinor: 0, creditMinor: 0 };
  for (const r of rows) {
    s.invoiceCount++;
    if (r.state === "MATCHED") s.matched++;
    else if (r.state === "OPEN") s.open++;
    else s.mismatched++;
    for (const k of new Set(r.mismatches.map((m) => m.kind))) byKind[k]++;
    if (r.status !== "VOID") s.invoicedMinor += r.totalMinor;
    s.receivedMinor += r.receivedMinor;
    s.refundedMinor += r.refundedMinor;
    s.outstandingMinor += r.amountDueMinor;
    s.creditMinor += r.creditMinor;
  }
  return { ...s, byKind };
}
