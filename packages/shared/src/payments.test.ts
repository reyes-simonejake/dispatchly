import { describe, expect, it } from "vitest";
import {
  checkManualPayment,
  checkRefundRequest,
  checkSignatureTimestamp,
  CreatePaymentLinkInput,
  decidePaymentEvent,
  IdempotencyKey,
  jobStatusAfterInvoice,
  normalizeStripeEvent,
  parseStripeSignatureHeader,
  PaymentLink,
  paymentLinkPlan,
  PaymentStatus,
  Phase4bProblemCode,
  ReconciliationMismatchKind,
  ReconciliationQuery,
  ReconciliationSummary,
  reconcile,
  RefundInput,
  refundableMinor,
  STRIPE_HANDLED_EVENT_TYPES,
  stripeConfigProblems,
  summarizeReconciliation,
  verifyProviderAmount,
  type PaymentEventDecision,
  type PaymentEventTarget,
  type PaymentProviderEvent,
  type ReconcilePayment,
  type ReconcileRefund,
  type RefundState,
  type StoredPaymentState,
} from "./index.js";

// ───────────── fixture events (shaped like Stripe test-mode events; no real ids, no secrets, no personal data) ─────────────

const CREATED = 1_797_000_000; // a fixed Unix time so every test is deterministic
const SESSION = "cs_test_a1B2c3D4e5";
const INTENT = "pi_3TestIntent0001";
const INVOICE_ID = "11111111-1111-4111-8111-111111111111";
const PAY_ID = "22222222-2222-4222-8222-222222222222";
const PAY_ID_2 = "33333333-3333-4333-8333-333333333333";
const REFUND_ID = "44444444-4444-4444-8444-444444444444";

function evt(type: string, object: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return { id: "evt_test_0001", object: "event", type, livemode: false, created: CREATED, api_version: "2026-12-16", data: { object }, ...over };
}
const session = (over: Record<string, unknown> = {}) => ({
  id: SESSION,
  object: "checkout.session",
  mode: "payment",
  amount_total: 560_000,
  currency: "php",
  payment_status: "paid",
  status: "complete",
  payment_intent: INTENT,
  // fields we never keep: they must be dropped by the parser
  customer_details: { email: "someone@example.test", name: "A Customer", phone: "+630000000000" },
  metadata: { invoiceId: INVOICE_ID, amountMinor: "1" },
  ...over,
});
const refundObj = (over: Record<string, unknown> = {}) => ({
  id: "re_test_0001",
  object: "refund",
  amount: 100_000,
  currency: "php",
  status: "succeeded",
  payment_intent: INTENT,
  charge: "ch_test_0001",
  metadata: { dispatchly_refund_id: REFUND_ID },
  ...over,
});
const dispute = (over: Record<string, unknown> = {}) => ({
  id: "dp_test_0001",
  object: "dispute",
  amount: 560_000,
  currency: "php",
  status: "needs_response",
  charge: "ch_test_0001",
  payment_intent: INTENT,
  ...over,
});

function normalized(json: unknown): PaymentProviderEvent {
  const r = normalizeStripeEvent(json);
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.event;
}

// ───────────── normalizeStripeEvent ─────────────

describe("normalizeStripeEvent", () => {
  it("reads a paid checkout session and keeps only the fields we use (no email, name, phone or metadata)", () => {
    const r = normalizeStripeEvent(evt("checkout.session.completed", session()));
    expect(r).toEqual({
      ok: true,
      eventId: "evt_test_0001",
      type: "checkout.session.completed",
      event: { kind: "CHECKOUT_PAID", sessionId: SESSION, intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: new Date(CREATED * 1000) },
    });
    expect(JSON.stringify(r)).not.toMatch(/example\.test|A Customer|\+63|amountMinor":"1/);
  });

  it("maps every checkout outcome", () => {
    expect(normalized(evt("checkout.session.completed", session({ payment_status: "unpaid", payment_intent: null }))).kind).toBe("CHECKOUT_UNPAID");
    expect(normalized(evt("checkout.session.async_payment_succeeded", session())).kind).toBe("CHECKOUT_PAID");
    expect(normalized(evt("checkout.session.async_payment_failed", session()))).toMatchObject({ kind: "CHECKOUT_FAILED", reason: "async_failed" });
    expect(normalized(evt("checkout.session.expired", session({ payment_status: "unpaid", payment_intent: null })))).toMatchObject({
      kind: "CHECKOUT_FAILED",
      reason: "expired",
    });
  });

  it("refuses a live event before looking at anything else", () => {
    expect(normalizeStripeEvent(evt("checkout.session.completed", session(), { livemode: true }))).toEqual({ ok: false, eventId: "evt_test_0001", reason: "livemode" });
  });

  it("ignores types we are not subscribed to, and sessions that are not one-off payments", () => {
    expect(normalizeStripeEvent(evt("customer.created", { id: "cus_1" }))).toMatchObject({ ok: false, reason: "unhandled_type" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session({ mode: "subscription" })))).toMatchObject({ ok: false, reason: "not_ours" });
    expect(normalizeStripeEvent(evt("refund.created", refundObj({ payment_intent: null })))).toMatchObject({ ok: false, reason: "not_ours" });
  });

  it("calls a handled event without the fields we need malformed (never guesses)", () => {
    expect(normalizeStripeEvent(null)).toEqual({ ok: false, eventId: null, reason: "malformed" });
    expect(normalizeStripeEvent({ id: "nope" })).toEqual({ ok: false, eventId: null, reason: "malformed" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session({ amount_total: 10.5 })))).toMatchObject({ reason: "malformed" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session({ amount_total: -1 })))).toMatchObject({ reason: "malformed" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session({ payment_intent: null })))).toMatchObject({ reason: "malformed" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session({ id: "cs_test_'; drop" })))).toMatchObject({ reason: "malformed" });
    expect(normalizeStripeEvent(evt("charge.dispute.closed", dispute({ status: "under_review" })))).toMatchObject({ reason: "malformed" });
    expect(normalizeStripeEvent(evt("checkout.session.completed", session(), { id: "evt with space" }))).toMatchObject({ eventId: null, reason: "malformed" });
  });

  it("maps refund statuses and keeps the refund hint only when it is a uuid", () => {
    expect(normalized(evt("refund.updated", refundObj()))).toMatchObject({ kind: "REFUND", status: "SUCCEEDED", refundHint: REFUND_ID, currency: "PHP" });
    expect(normalized(evt("refund.created", refundObj({ status: "pending" })))).toMatchObject({ status: "PENDING" });
    expect(normalized(evt("refund.created", refundObj({ status: "requires_action" })))).toMatchObject({ status: "PENDING" });
    expect(normalized(evt("refund.failed", refundObj({ status: "failed" })))).toMatchObject({ status: "FAILED" });
    expect(normalized(evt("refund.updated", refundObj({ status: "canceled" })))).toMatchObject({ status: "FAILED" });
    expect(normalized(evt("refund.updated", refundObj({ metadata: { dispatchly_refund_id: "x' or 1=1" } })))).toMatchObject({ refundHint: null });
    expect(normalized(evt("refund.updated", refundObj({ metadata: undefined })))).toMatchObject({ refundHint: null });
  });

  it("maps payment intents, charges and disputes", () => {
    const pi = { id: INTENT, object: "payment_intent", amount: 560_000, amount_received: 560_000, currency: "php" };
    expect(normalized(evt("payment_intent.succeeded", pi))).toMatchObject({ kind: "INTENT_SUCCEEDED", amountMinor: 560_000 });
    expect(normalized(evt("payment_intent.payment_failed", { ...pi, amount_received: 0 }))).toMatchObject({ kind: "INTENT_FAILED" });
    const ch = { id: "ch_test_0001", object: "charge", amount: 560_000, amount_refunded: 100_000, currency: "php", payment_intent: INTENT };
    expect(normalized(evt("charge.refunded", ch))).toMatchObject({ kind: "CHARGE_REFUNDED", amountRefundedMinor: 100_000 });
    expect(normalized(evt("charge.dispute.created", dispute()))).toMatchObject({ kind: "DISPUTE_OPENED", disputeRef: "dp_test_0001" });
    expect(normalized(evt("charge.dispute.closed", dispute({ status: "lost" })))).toMatchObject({ kind: "DISPUTE_CLOSED", outcome: "LOST" });
    expect(normalized(evt("charge.dispute.closed", dispute({ status: "won" })))).toMatchObject({ outcome: "WON" });
    expect(normalized(evt("charge.dispute.closed", dispute({ status: "warning_closed" })))).toMatchObject({ outcome: "WON" });
  });

  it("lists exactly the handled types", () => {
    expect(STRIPE_HANDLED_EVENT_TYPES).toHaveLength(12);
  });
});

// ───────────── signature helpers ─────────────

describe("parseStripeSignatureHeader", () => {
  const sig = "a".repeat(64);
  const sig2 = "b".repeat(64);
  it("reads t and every v1, ignoring v0 and unknown fields", () => {
    expect(parseStripeSignatureHeader(`t=${CREATED},v1=${sig},v0=${sig2},v1=${sig2},destination=we_1`)).toEqual({ timestamp: CREATED, v1: [sig, sig2] });
  });
  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["no t", `v1=${sig}`],
    ["no v1 (only v0: a downgrade)", `t=${CREATED},v0=${sig}`],
    ["two t", `t=${CREATED},t=${CREATED + 1},v1=${sig}`],
    ["t not a number", `t=12a,v1=${sig}`],
    ["t negative", `t=-1,v1=${sig}`],
    ["v1 not hex", `t=${CREATED},v1=${"z".repeat(64)}`],
    ["v1 too short", `t=${CREATED},v1=abc`],
    ["over 4 KiB", `t=${CREATED},v1=${sig},x=${"a".repeat(5000)}`],
  ])("returns null when %s", (_name, header) => {
    expect(parseStripeSignatureHeader(header)).toBeNull();
  });
});

describe("checkSignatureTimestamp", () => {
  it("accepts up to the tolerance on both sides and refuses beyond it", () => {
    expect(checkSignatureTimestamp(CREATED, CREATED)).toBe("ok");
    expect(checkSignatureTimestamp(CREATED, CREATED + 300)).toBe("ok");
    expect(checkSignatureTimestamp(CREATED, CREATED + 301)).toBe("too_old");
    expect(checkSignatureTimestamp(CREATED + 300, CREATED)).toBe("ok");
    expect(checkSignatureTimestamp(CREATED + 301, CREATED)).toBe("too_new");
    expect(checkSignatureTimestamp(Number.NaN, CREATED)).toBe("too_old");
  });
  it("refuses a tolerance that switches the check off or opens a wide window", () => {
    expect(() => checkSignatureTimestamp(CREATED, CREATED, 0)).toThrow(RangeError);
    expect(() => checkSignatureTimestamp(CREATED, CREATED, 601)).toThrow(RangeError);
    expect(() => checkSignatureTimestamp(CREATED, CREATED, 1.5)).toThrow(RangeError);
    expect(checkSignatureTimestamp(CREATED, CREATED + 60, 60)).toBe("ok");
  });
});

describe("stripeConfigProblems", () => {
  // Key-shaped fixtures are assembled at run time so no literal in the tree looks like a credential to a secret scanner.
  const body = "x".repeat(24);
  const key = (...parts: string[]) => [...parts, body].join("_");
  it("accepts test keys only and never echoes a value", () => {
    expect(stripeConfigProblems(key("sk", "test"), key("whsec"))).toEqual([]);
    expect(stripeConfigProblems(key("rk", "test"), key("whsec"))).toEqual([]);
    const live = stripeConfigProblems(key("sk", "live"), key("whsec"));
    expect(live).toEqual(["STRIPE_SECRET_KEY must be a TEST key (sk_test_ or rk_test_)"]);
    expect(live.join()).not.toContain(body);
    expect(stripeConfigProblems(undefined, "")).toEqual(["STRIPE_SECRET_KEY is empty", "STRIPE_WEBHOOK_SECRET is empty"]);
    expect(stripeConfigProblems(key("pk", "test"), key("secret"))).toHaveLength(2);
    expect(stripeConfigProblems(`${key("sk", "test")}\n`, key("whsec"))).toHaveLength(1);
  });
});

// ───────────── amount helpers ─────────────

describe("verifyProviderAmount", () => {
  it("needs the exact amount in PHP, whatever the case of the currency", () => {
    expect(verifyProviderAmount({ eventAmountMinor: 500, eventCurrency: "php", expectedAmountMinor: 500 })).toEqual({ ok: true });
    expect(verifyProviderAmount({ eventAmountMinor: 499, eventCurrency: "PHP", expectedAmountMinor: 500 })).toEqual({ ok: false, mismatch: "AMOUNT_MISMATCH" });
    expect(verifyProviderAmount({ eventAmountMinor: 501, eventCurrency: "PHP", expectedAmountMinor: 500 })).toEqual({ ok: false, mismatch: "AMOUNT_MISMATCH" });
    expect(verifyProviderAmount({ eventAmountMinor: 500.0001, eventCurrency: "PHP", expectedAmountMinor: 500 })).toMatchObject({ mismatch: "AMOUNT_MISMATCH" });
    expect(verifyProviderAmount({ eventAmountMinor: 500, eventCurrency: "usd", expectedAmountMinor: 500 })).toEqual({ ok: false, mismatch: "CURRENCY_MISMATCH" });
    expect(verifyProviderAmount({ eventAmountMinor: 500, eventCurrency: "PHP", expectedAmountMinor: 500, expectedCurrency: "USD" })).toMatchObject({
      mismatch: "CURRENCY_MISMATCH",
    });
  });
});

describe("paymentLinkPlan", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  const inv = { status: "SENT" as const, totalMinor: 560_000, paidMinor: 168_000 };
  const minutes = (m: number) => new Date(now.getTime() + m * 60_000);

  it("charges the server's amount due and nothing else", () => {
    expect(paymentLinkPlan(inv, null, now)).toEqual({ action: "CREATE", amountMinor: 392_000, closeExpiredPaymentId: null });
  });
  it.each(["DRAFT", "VOID", "PAID"] as const)("refuses a %s invoice", (status) => {
    expect(paymentLinkPlan({ ...inv, status }, null, now)).toEqual({ action: "REFUSE", code: "invoice_not_payable" });
  });
  it("refuses when nothing is due (a credit is not a debt)", () => {
    expect(paymentLinkPlan({ status: "PART_PAID", totalMinor: 100, paidMinor: 100 }, null, now)).toEqual({ action: "REFUSE", code: "invoice_not_payable" });
  });
  it("reuses an open link, replaces an expired one, and asks to wait in between", () => {
    const open = (expiresAt: Date | null, createdAt = minutes(-60)) => ({ paymentId: PAY_ID, amountMinor: 392_000, expiresAt, createdAt });
    expect(paymentLinkPlan(inv, open(minutes(60)), now)).toEqual({ action: "REUSE", paymentId: PAY_ID });
    expect(paymentLinkPlan(inv, open(minutes(10)), now)).toEqual({ action: "REUSE", paymentId: PAY_ID });
    expect(paymentLinkPlan(inv, open(minutes(9)), now)).toEqual({ action: "REFUSE", code: "invoice_has_pending_payment" });
    expect(paymentLinkPlan(inv, open(minutes(-5)), now)).toEqual({ action: "REFUSE", code: "invoice_has_pending_payment" });
    expect(paymentLinkPlan(inv, open(minutes(-6)), now)).toEqual({ action: "CREATE", amountMinor: 392_000, closeExpiredPaymentId: PAY_ID });
    expect(paymentLinkPlan(inv, open(null, minutes(-1)), now)).toEqual({ action: "REFUSE", code: "invoice_has_pending_payment" });
    expect(paymentLinkPlan(inv, open(null, minutes(-6)), now)).toEqual({ action: "CREATE", amountMinor: 392_000, closeExpiredPaymentId: PAY_ID });
  });
});

describe("checkManualPayment", () => {
  const now = new Date("2026-12-19T10:00:00Z");
  const inv = { status: "PART_PAID" as const, totalMinor: 1000, paidMinor: 400, hasPendingCardPayment: false };
  it("allows a part payment and the exact balance", () => {
    expect(checkManualPayment({ amountMinor: 100, receivedAt: "2026-12-19T09:00:00.000Z" }, inv, now)).toEqual({ ok: true });
    expect(checkManualPayment({ amountMinor: 600, receivedAt: "2026-12-19T10:05:00.000Z" }, inv, now)).toEqual({ ok: true });
  });
  it("refuses in order: not payable, open card link, above the balance, in the future", () => {
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2026-12-19T09:00:00.000Z" }, { ...inv, status: "DRAFT" }, now)).toMatchObject({ status: 409, code: "invoice_not_payable" });
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2026-12-19T09:00:00.000Z" }, { ...inv, paidMinor: 1000, status: "PAID" }, now)).toMatchObject({ code: "invoice_not_payable" });
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2026-12-19T09:00:00.000Z" }, { ...inv, hasPendingCardPayment: true }, now)).toMatchObject({ status: 409, code: "invoice_has_pending_payment" });
    expect(checkManualPayment({ amountMinor: 601, receivedAt: "2026-12-19T09:00:00.000Z" }, inv, now)).toMatchObject({ status: 422, code: "payment_exceeds_balance" });
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2026-12-19T10:05:01.000Z" }, inv, now)).toMatchObject({ status: 422, code: "received_at_in_future" });
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2025-12-18T10:00:00.000Z" }, inv, now)).toEqual({ ok: true }); // exactly 366 days
    expect(checkManualPayment({ amountMinor: 1, receivedAt: "2025-12-18T09:59:59.999Z" }, inv, now)).toMatchObject({ status: 422, code: "received_at_too_old" });
  });
});

describe("refundableMinor and checkRefundRequest", () => {
  const paid = { status: "SUCCEEDED" as const, amountMinor: 1000, refundedMinor: 200 };
  const pending: RefundState[] = [{ kind: "REFUND", status: "PENDING", amountMinor: 300 }, { kind: "CHARGEBACK", status: "PENDING", amountMinor: 100 }];
  it("subtracts what is refunded and every pending refund or open dispute", () => {
    expect(refundableMinor(paid, [])).toBe(800);
    expect(refundableMinor(paid, pending)).toBe(400);
    expect(refundableMinor(paid, [{ kind: "REFUND", status: "FAILED", amountMinor: 999 }])).toBe(800);
    for (const status of ["PENDING", "FAILED", "REFUNDED"] as const) expect(refundableMinor({ ...paid, status }, [])).toBe(0);
    expect(refundableMinor(paid, [{ kind: "REFUND", status: "PENDING", amountMinor: 5000 }])).toBe(0);
  });
  it("answers like the refund route", () => {
    expect(checkRefundRequest(400, paid, pending)).toEqual({ ok: true });
    expect(checkRefundRequest(401, paid, pending)).toEqual({ ok: false, status: 422, code: "refund_exceeds_payment" });
    expect(checkRefundRequest(0, paid, [])).toMatchObject({ code: "refund_exceeds_payment" });
    expect(checkRefundRequest(1.5, paid, [])).toMatchObject({ code: "refund_exceeds_payment" });
    expect(checkRefundRequest(1, { ...paid, status: "PENDING" }, [])).toEqual({ ok: false, status: 409, code: "payment_not_refundable" });
    expect(checkRefundRequest(1, { ...paid, refundedMinor: 1000 }, [])).toMatchObject({ code: "payment_not_refundable" });
  });
});

describe("jobStatusAfterInvoice (SPEC rule 3)", () => {
  it("moves DONE to PAID only when the invoice is PAID", () => {
    expect(jobStatusAfterInvoice("DONE", "PAID")).toBe("PAID");
    expect(jobStatusAfterInvoice("DONE", "PART_PAID")).toBe("DONE");
    expect(jobStatusAfterInvoice("IN_PROGRESS", "PAID")).toBe("IN_PROGRESS");
    expect(jobStatusAfterInvoice("PAID", "PART_PAID")).toBe("PAID");
  });
});

// ───────────── the state machine ─────────────

const payment = (over: Partial<StoredPaymentState> = {}): StoredPaymentState => ({
  status: "PENDING",
  amountMinor: 560_000,
  refundedMinor: 0,
  currency: "PHP",
  providerIntentRef: null,
  refunds: [],
  ...over,
});
const at = new Date(CREATED * 1000);
const paidEvent: PaymentProviderEvent = { kind: "CHECKOUT_PAID", sessionId: SESSION, intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: at };

/** A tiny model of what the database applies, so replay can be tested end to end on the pure functions. */
function apply(target: PaymentEventTarget, d: PaymentEventDecision): PaymentEventTarget {
  const p = target.payment;
  switch (d.action) {
    case "NOOP":
      return target;
    case "PAYMENT_SUCCEEDED":
      return { ...target, payment: { ...p!, status: "SUCCEEDED", providerIntentRef: d.intentId } };
    case "PAYMENT_FAILED":
      return { ...target, payment: { ...p!, status: "FAILED", providerIntentRef: d.intentId } };
    case "REFUND_INSERT": {
      const r: RefundState = { kind: d.kind, status: d.status, amountMinor: d.amountMinor };
      return { refund: r, payment: settle(p!, [...p!.refunds, r]) };
    }
    case "REFUND_SETTLE": {
      const old = target.refund!;
      const r: RefundState = { ...old, status: d.status };
      return { refund: r, payment: settle(p!, p!.refunds.map((x) => (x === old ? r : x))) };
    }
  }
}
function settle(p: StoredPaymentState, refunds: RefundState[]): StoredPaymentState {
  const refunded = refunds.filter((r) => r.status === "SUCCEEDED").reduce((s, r) => s + r.amountMinor, 0);
  return { ...p, refunds, refundedMinor: refunded, status: refunded === p.amountMinor ? "REFUNDED" : p.status };
}

describe("decidePaymentEvent: checkout", () => {
  it("credits a PENDING payment when amount and currency match, at the event time", () => {
    expect(decidePaymentEvent(paidEvent, { payment: payment(), refund: null })).toEqual({ action: "PAYMENT_SUCCEEDED", intentId: INTENT, paidAt: at, anomaly: null });
  });
  it("never credits a different amount or currency: FAILED and flagged", () => {
    expect(decidePaymentEvent({ ...paidEvent, amountMinor: 1 }, { payment: payment(), refund: null })).toEqual({
      action: "PAYMENT_FAILED",
      failureCode: "amount_mismatch",
      intentId: INTENT,
      anomaly: { kind: "AMOUNT_MISMATCH", amountMinor: 1 },
    });
    expect(decidePaymentEvent({ ...paidEvent, currency: "USD" }, { payment: payment(), refund: null })).toMatchObject({
      action: "PAYMENT_FAILED",
      failureCode: "currency_mismatch",
      anomaly: { kind: "CURRENCY_MISMATCH" },
    });
  });
  it("is a no-op for an unknown session (not ours, or another environment)", () => {
    expect(decidePaymentEvent(paidEvent, { payment: null, refund: null })).toEqual({ action: "NOOP", reason: "unknown_target", anomaly: null });
  });
  it("flags money taken for a payment we already closed (late success) without crediting it", () => {
    expect(decidePaymentEvent(paidEvent, { payment: payment({ status: "FAILED" }), refund: null })).toEqual({
      action: "NOOP",
      reason: "stale_event",
      anomaly: { kind: "ORPHAN_PAYMENT", amountMinor: 560_000 },
    });
  });
  it("flags a second intent on an already paid session as a duplicate", () => {
    expect(decidePaymentEvent({ ...paidEvent, intentId: "pi_other" }, { payment: payment({ status: "SUCCEEDED", providerIntentRef: INTENT }), refund: null })).toMatchObject({
      action: "NOOP",
      anomaly: { kind: "DUPLICATE" },
    });
  });
  it("closes an expired or failed link only while PENDING; an expiry after the payment is stale", () => {
    const expired: PaymentProviderEvent = { kind: "CHECKOUT_FAILED", sessionId: SESSION, reason: "expired", occurredAt: at };
    expect(decidePaymentEvent(expired, { payment: payment(), refund: null })).toEqual({ action: "PAYMENT_FAILED", failureCode: "expired", intentId: null, anomaly: null });
    expect(decidePaymentEvent(expired, { payment: payment({ status: "SUCCEEDED" }), refund: null })).toMatchObject({ action: "NOOP", reason: "stale_event" });
    expect(decidePaymentEvent(expired, { payment: payment({ status: "FAILED" }), refund: null })).toMatchObject({ action: "NOOP", reason: "already_applied" });
    expect(decidePaymentEvent({ kind: "CHECKOUT_UNPAID", sessionId: SESSION, occurredAt: at }, { payment: payment(), refund: null })).toMatchObject({ reason: "awaiting_async" });
  });
  it("uses payment_intent events only as a cross-check", () => {
    const ok: PaymentProviderEvent = { kind: "INTENT_SUCCEEDED", intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: at };
    expect(decidePaymentEvent(ok, { payment: null, refund: null })).toMatchObject({ action: "NOOP", reason: "unknown_target" });
    expect(decidePaymentEvent(ok, { payment: payment({ status: "SUCCEEDED", providerIntentRef: INTENT }), refund: null })).toEqual({ action: "NOOP", reason: "already_applied", anomaly: null });
    expect(decidePaymentEvent({ ...ok, amountMinor: 5 }, { payment: payment({ status: "SUCCEEDED" }), refund: null })).toMatchObject({ anomaly: { kind: "AMOUNT_MISMATCH" } });
    expect(decidePaymentEvent({ kind: "INTENT_FAILED", intentId: INTENT, occurredAt: at }, { payment: payment(), refund: null })).toMatchObject({ reason: "attempt_failed" });
  });
});

describe("decidePaymentEvent: refunds and disputes", () => {
  const succeeded = payment({ status: "SUCCEEDED", providerIntentRef: INTENT });
  const refundEvent = (status: "PENDING" | "SUCCEEDED" | "FAILED", amountMinor = 100_000): PaymentProviderEvent => ({
    kind: "REFUND",
    refundRef: "re_test_0001",
    intentId: INTENT,
    amountMinor,
    currency: "PHP",
    status,
    refundHint: null,
    occurredAt: at,
  });

  it("settles our own PENDING refund, and replays or older events change nothing", () => {
    const mine: RefundState = { kind: "REFUND", status: "PENDING", amountMinor: 100_000 };
    const target = { payment: { ...succeeded, refunds: [mine] }, refund: mine };
    expect(decidePaymentEvent(refundEvent("SUCCEEDED"), target)).toEqual({ action: "REFUND_SETTLE", status: "SUCCEEDED", providerRef: "re_test_0001", settledAt: at, anomaly: null });
    expect(decidePaymentEvent(refundEvent("FAILED"), target)).toMatchObject({ action: "REFUND_SETTLE", status: "FAILED" });
    expect(decidePaymentEvent(refundEvent("PENDING"), target)).toMatchObject({ action: "NOOP", reason: "already_applied" });
    const done = { ...target, refund: { ...mine, status: "SUCCEEDED" as const } };
    expect(decidePaymentEvent(refundEvent("PENDING"), done)).toEqual({ action: "NOOP", reason: "stale_event", anomaly: null });
    expect(decidePaymentEvent(refundEvent("FAILED"), done)).toMatchObject({ action: "NOOP", anomaly: { kind: "REFUND_UNMATCHED" } });
    expect(decidePaymentEvent(refundEvent("SUCCEEDED", 99), target)).toMatchObject({ action: "NOOP", anomaly: { kind: "AMOUNT_MISMATCH" } });
  });

  it("records a refund made in the Stripe dashboard, within what is left", () => {
    expect(decidePaymentEvent(refundEvent("SUCCEEDED"), { payment: succeeded, refund: null })).toEqual({
      action: "REFUND_INSERT",
      kind: "REFUND",
      status: "SUCCEEDED",
      amountMinor: 100_000,
      providerRef: "re_test_0001",
      settledAt: at,
      anomaly: null,
    });
    expect(decidePaymentEvent(refundEvent("PENDING"), { payment: succeeded, refund: null })).toMatchObject({ action: "REFUND_INSERT", status: "PENDING", settledAt: null });
    expect(decidePaymentEvent(refundEvent("FAILED"), { payment: succeeded, refund: null })).toMatchObject({ action: "NOOP", reason: "informational" });
    expect(decidePaymentEvent(refundEvent("SUCCEEDED", 560_001), { payment: succeeded, refund: null })).toMatchObject({ action: "NOOP", anomaly: { kind: "REFUND_UNMATCHED" } });
    expect(decidePaymentEvent(refundEvent("SUCCEEDED"), { payment: payment(), refund: null })).toMatchObject({ action: "NOOP", anomaly: { kind: "REFUND_UNMATCHED" } });
    expect(decidePaymentEvent({ ...(refundEvent("SUCCEEDED") as Extract<PaymentProviderEvent, { kind: "REFUND" }>), currency: "USD" }, { payment: succeeded, refund: null })).toMatchObject({ anomaly: { kind: "CURRENCY_MISMATCH" } });
    expect(decidePaymentEvent(refundEvent("SUCCEEDED"), { payment: null, refund: null })).toMatchObject({ reason: "unknown_target" });
  });

  it("opens a chargeback as PENDING (no money effect) and settles it on close", () => {
    const opened: PaymentProviderEvent = { kind: "DISPUTE_OPENED", disputeRef: "dp_test_0001", intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: at };
    expect(decidePaymentEvent(opened, { payment: succeeded, refund: null })).toMatchObject({ action: "REFUND_INSERT", kind: "CHARGEBACK", status: "PENDING", settledAt: null });
    const cb: RefundState = { kind: "CHARGEBACK", status: "PENDING", amountMinor: 560_000 };
    expect(decidePaymentEvent(opened, { payment: succeeded, refund: cb })).toMatchObject({ action: "NOOP", reason: "already_applied" });
    const closed = (outcome: "LOST" | "WON"): PaymentProviderEvent => ({ ...opened, kind: "DISPUTE_CLOSED", outcome }) as PaymentProviderEvent;
    expect(decidePaymentEvent(closed("LOST"), { payment: succeeded, refund: cb })).toMatchObject({ action: "REFUND_SETTLE", status: "SUCCEEDED" });
    expect(decidePaymentEvent(closed("WON"), { payment: succeeded, refund: cb })).toMatchObject({ action: "REFUND_SETTLE", status: "FAILED" });
    // close arrives first (created event lost or late): both are recorded closed, and won moves no money
    expect(decidePaymentEvent(closed("LOST"), { payment: succeeded, refund: null })).toMatchObject({ action: "REFUND_INSERT", kind: "CHARGEBACK", status: "SUCCEEDED", settledAt: at });
    expect(decidePaymentEvent(closed("WON"), { payment: succeeded, refund: null })).toMatchObject({ action: "REFUND_INSERT", kind: "CHARGEBACK", status: "FAILED", settledAt: null, anomaly: null });
    expect(decidePaymentEvent(opened, { payment: succeeded, refund: { ...cb, status: "FAILED" } })).toMatchObject({ action: "NOOP", reason: "already_applied" });
    expect(decidePaymentEvent(closed("WON"), { payment: { ...succeeded, status: "REFUNDED", refundedMinor: 560_000 }, refund: null })).toEqual({ action: "NOOP", reason: "informational", anomaly: null });
    // the late created event after the close is a replay
    expect(decidePaymentEvent(opened, { payment: succeeded, refund: { ...cb, status: "SUCCEEDED" } })).toMatchObject({ action: "NOOP", reason: "already_applied" });
    expect(decidePaymentEvent(closed("WON"), { payment: succeeded, refund: { ...cb, status: "SUCCEEDED" } })).toMatchObject({ action: "NOOP", anomaly: { kind: "CHARGEBACK" } });
    // a dispute the database could not store (payment fully refunded) is flagged, not written
    expect(decidePaymentEvent(opened, { payment: { ...succeeded, status: "REFUNDED", refundedMinor: 560_000 }, refund: null })).toMatchObject({ action: "NOOP", anomaly: { kind: "CHARGEBACK" } });
  });

  it("treats charge.refunded as information only", () => {
    expect(decidePaymentEvent({ kind: "CHARGE_REFUNDED", intentId: INTENT, amountRefundedMinor: 1, currency: "PHP", occurredAt: at }, { payment: succeeded, refund: null })).toEqual({
      action: "NOOP",
      reason: "informational",
      anomaly: null,
    });
  });
});

describe("decidePaymentEvent: total, legal and replay-safe", () => {
  const events: PaymentProviderEvent[] = [
    paidEvent,
    { ...paidEvent, amountMinor: 1 },
    { ...paidEvent, intentId: "pi_other" },
    { kind: "CHECKOUT_UNPAID", sessionId: SESSION, occurredAt: at },
    { kind: "CHECKOUT_FAILED", sessionId: SESSION, reason: "expired", occurredAt: at },
    { kind: "CHECKOUT_FAILED", sessionId: SESSION, reason: "async_failed", occurredAt: at },
    { kind: "INTENT_SUCCEEDED", intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: at },
    { kind: "INTENT_FAILED", intentId: INTENT, occurredAt: at },
    { kind: "CHARGE_REFUNDED", intentId: INTENT, amountRefundedMinor: 560_000, currency: "PHP", occurredAt: at },
    ...(["PENDING", "SUCCEEDED", "FAILED"] as const).flatMap((status) =>
      [1, 100_000, 560_000, 560_001].map((amountMinor) => ({ kind: "REFUND", refundRef: "re_x", intentId: INTENT, amountMinor, currency: "PHP", status, refundHint: null, occurredAt: at }) as PaymentProviderEvent),
    ),
    { kind: "DISPUTE_OPENED", disputeRef: "dp_x", intentId: INTENT, amountMinor: 560_000, currency: "PHP", occurredAt: at },
    { kind: "DISPUTE_CLOSED", disputeRef: "dp_x", intentId: INTENT, amountMinor: 560_000, currency: "PHP", outcome: "LOST", occurredAt: at },
    { kind: "DISPUTE_CLOSED", disputeRef: "dp_x", intentId: INTENT, amountMinor: 560_000, currency: "PHP", outcome: "WON", occurredAt: at },
  ];
  const refundStates: (RefundState | null)[] = [null];
  for (const kind of ["REFUND", "CHARGEBACK"] as const)
    for (const status of ["PENDING", "SUCCEEDED", "FAILED"] as const) for (const amountMinor of [100_000, 560_000]) refundStates.push({ kind, status, amountMinor });
  const targets: PaymentEventTarget[] = [{ payment: null, refund: null }];
  for (const status of PaymentStatus.options)
    for (const refund of refundStates) {
      const refunded = status === "REFUNDED" ? 560_000 : refund?.status === "SUCCEEDED" && status === "SUCCEEDED" ? Math.min(refund.amountMinor, 559_999) : 0;
      targets.push({ payment: payment({ status, refundedMinor: refunded, providerIntentRef: status === "PENDING" ? null : INTENT, refunds: refund ? [refund] : [] }), refund });
    }

  it(`answers every one of the ${events.length} x ${targets.length} combinations, with only moves the database allows`, () => {
    let checked = 0;
    for (const e of events)
      for (const t of targets) {
        const d = decidePaymentEvent(e, t);
        checked++;
        if (d.action === "PAYMENT_SUCCEEDED" || d.action === "PAYMENT_FAILED") expect(t.payment?.status).toBe("PENDING");
        if (d.action === "REFUND_SETTLE") expect(t.refund?.status).toBe("PENDING");
        if (d.action === "REFUND_INSERT") {
          expect(t.refund).toBeNull();
          expect(t.payment?.status).toBe("SUCCEEDED");
          expect(d.amountMinor).toBeGreaterThanOrEqual(1);
          expect(d.amountMinor).toBeLessThanOrEqual(refundableMinor(t.payment!, t.payment!.refunds));
        }
        if (t.payment === null) expect(d).toEqual({ action: "NOOP", reason: e.kind === "CHECKOUT_UNPAID" ? "awaiting_async" : e.kind === "INTENT_FAILED" ? "attempt_failed" : e.kind === "CHARGE_REFUNDED" ? "informational" : "unknown_target", anomaly: null });
      }
    expect(checked).toBe(events.length * targets.length);
  });

  it("is deterministic: the same input gives the same decision", () => {
    for (const e of events) for (const t of targets) expect(decidePaymentEvent(e, t)).toEqual(decidePaymentEvent(e, t));
  });

  it("changes nothing when the same event is applied again to the state it produced (SPEC rule 8)", () => {
    for (const e of events)
      for (const t of targets) {
        const first = decidePaymentEvent(e, t);
        const after = apply(t, first);
        const again = decidePaymentEvent(e, after);
        expect(again.action, `${e.kind} on ${t.payment?.status}/${t.refund?.kind}:${t.refund?.status}`).toBe("NOOP");
      }
  });

  it("ends in the same place whatever order a refund's events arrive in", () => {
    const succeededPay = payment({ status: "SUCCEEDED", providerIntentRef: INTENT });
    const ev = (status: "PENDING" | "SUCCEEDED"): PaymentProviderEvent => ({ kind: "REFUND", refundRef: "re_x", intentId: INTENT, amountMinor: 100_000, currency: "PHP", status, refundHint: null, occurredAt: at });
    const run = (order: PaymentProviderEvent[]) => order.reduce<PaymentEventTarget>((t, e) => apply(t, decidePaymentEvent(e, t)), { payment: succeededPay, refund: null });
    const inOrder = run([ev("PENDING"), ev("SUCCEEDED")]);
    const reversed = run([ev("SUCCEEDED"), ev("PENDING")]);
    expect(inOrder.refund?.status).toBe("SUCCEEDED");
    expect(reversed.refund?.status).toBe("SUCCEEDED");
    expect(inOrder.payment?.refundedMinor).toBe(100_000);
    expect(reversed.payment?.refundedMinor).toBe(100_000);
  });
});

// ───────────── reconcile ─────────────

const NOW = new Date("2026-12-19T10:00:00Z");
const pay = (over: Partial<ReconcilePayment> = {}): ReconcilePayment => ({
  id: PAY_ID,
  invoiceId: INVOICE_ID,
  status: "SUCCEEDED",
  method: "CARD",
  currency: "PHP",
  amountMinor: 1000,
  refundedMinor: 0,
  providerRef: "cs_test_1",
  providerIntentRef: "pi_1",
  createdAt: new Date("2026-12-18T10:00:00Z"),
  ...over,
});
const inv = (over: Partial<Parameters<typeof reconcile>[0]> = {}) => ({ id: INVOICE_ID, status: "PAID" as const, currency: "PHP", totalMinor: 1000, paidMinor: 1000, jobStatus: "PAID" as const, ...over });
const kinds = (r: ReturnType<typeof reconcile>) => r.mismatches.map((m) => m.kind);

describe("reconcile", () => {
  it("matches a paid invoice paid by one card payment (the demo story)", () => {
    expect(reconcile(inv(), [pay()], [], { now: NOW })).toEqual({
      invoiceId: INVOICE_ID,
      computedPaidMinor: 1000,
      receivedMinor: 1000,
      refundedMinor: 0,
      amountDueMinor: 0,
      creditMinor: 0,
      state: "MATCHED",
      mismatches: [],
    });
  });
  it("is OPEN, not a mismatch, while a part is still owed", () => {
    const r = reconcile(inv({ status: "PART_PAID", paidMinor: 400, jobStatus: "DONE" }), [pay({ amountMinor: 400, method: "CASH" })], [], { now: NOW });
    expect(r).toMatchObject({ state: "OPEN", amountDueMinor: 600, mismatches: [] });
    expect(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [], []).state).toBe("OPEN");
  });
  it("matches a VOID invoice with nothing paid, and a refunded payment that is recorded consistently", () => {
    expect(reconcile(inv({ status: "VOID", paidMinor: 0, jobStatus: null }), [pay({ status: "FAILED" })], []).state).toBe("MATCHED");
    const refunds: ReconcileRefund[] = [{ id: REFUND_ID, paymentId: PAY_ID, kind: "REFUND", status: "SUCCEEDED", amountMinor: 300 }];
    const r = reconcile(inv({ status: "PART_PAID", paidMinor: 700, jobStatus: "DONE" }), [pay({ refundedMinor: 300 })], refunds);
    expect(r).toMatchObject({ state: "OPEN", receivedMinor: 1000, refundedMinor: 300, computedPaidMinor: 700, mismatches: [] });
  });

  it("flags a stored paid amount that its payments do not support", () => {
    const r = reconcile(inv({ paidMinor: 900 }), [pay()], []);
    expect(r.mismatches).toContainEqual({ kind: "AMOUNT_MISMATCH", paymentId: null, refundId: null, expectedMinor: 1000, actualMinor: 900 });
    expect(r.state).toBe("MISMATCH");
  });
  it("flags MISSING_PAYMENT when the invoice or the job says paid without money (rule 3)", () => {
    expect(kinds(reconcile(inv(), [], []))).toEqual(["AMOUNT_MISMATCH", "MISSING_PAYMENT", "MISSING_PAYMENT", "STATUS_MISMATCH"]);
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "PAID" }), [], []))).toEqual(["MISSING_PAYMENT"]);
  });
  it("flags a counted payment attached elsewhere as ORPHAN_PAYMENT and does not count it", () => {
    const r = reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [pay({ invoiceId: null })], []);
    expect(kinds(r)).toEqual(["ORPHAN_PAYMENT"]);
    expect(r.computedPaidMinor).toBe(0);
  });
  it("flags DUPLICATE for the same provider object twice and for a double card payment", () => {
    const twice = reconcile(inv({ paidMinor: 2000 }), [pay(), pay({ id: PAY_ID_2 })], []);
    expect(kinds(twice)).toContain("DUPLICATE");
    expect(kinds(twice)).toContain("OVERPAID");
    const double = reconcile(inv({ paidMinor: 2000 }), [pay(), pay({ id: PAY_ID_2, providerRef: "cs_test_2", providerIntentRef: "pi_2" })], []);
    expect(double.mismatches.filter((m) => m.kind === "DUPLICATE")).toEqual([{ kind: "DUPLICATE", paymentId: PAY_ID_2, refundId: null, expectedMinor: null, actualMinor: 1000 }]);
    expect(double.creditMinor).toBe(1000);
    // QA-4B-02: the first one refunded in full, then paid again: nothing is held twice
    const again = reconcile(
      inv({ paidMinor: 1000 }),
      [pay({ status: "REFUNDED", refundedMinor: 1000 }), pay({ id: PAY_ID_2, providerRef: "cs_test_2", providerIntentRef: "pi_2" })],
      [{ id: "r1", paymentId: pay().id, kind: "REFUND", status: "SUCCEEDED", amountMinor: 1000 }],
    );
    expect(kinds(again)).toEqual([]);
    // two different cash payments that only together reach the total are normal
    const split = reconcile(inv(), [pay({ method: "CASH", amountMinor: 500, providerRef: null, providerIntentRef: null }), pay({ id: PAY_ID_2, method: "CASH", amountMinor: 500, providerRef: null, providerIntentRef: null })], []);
    expect(split.state).toBe("MATCHED");
  });
  it("flags anything not in PHP and leaves it out of the sums", () => {
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [pay({ currency: "USD" })], []))).toEqual(["CURRENCY_MISMATCH"]);
    expect(kinds(reconcile(inv({ currency: "USD" }), [pay()], []))).toContain("CURRENCY_MISMATCH");
  });
  it("flags refunds that do not add up, and refunds of unknown payments", () => {
    const succeededRefund: ReconcileRefund = { id: REFUND_ID, paymentId: PAY_ID, kind: "REFUND", status: "SUCCEEDED", amountMinor: 300 };
    expect(kinds(reconcile(inv({ status: "PART_PAID", paidMinor: 1000 }), [pay()], [succeededRefund]))).toContain("REFUND_UNMATCHED");
    expect(kinds(reconcile(inv(), [pay()], [{ ...succeededRefund, paymentId: PAY_ID_2 }]))).toEqual(["REFUND_UNMATCHED"]);
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [pay({ status: "FAILED" })], [succeededRefund]))).toEqual(["REFUND_UNMATCHED", "REFUND_UNMATCHED"]);
  });
  it("flags open and lost chargebacks, not won ones", () => {
    const cb = (status: "PENDING" | "SUCCEEDED" | "FAILED"): ReconcileRefund => ({ id: REFUND_ID, paymentId: PAY_ID, kind: "CHARGEBACK", status, amountMinor: 1000 });
    expect(kinds(reconcile(inv(), [pay()], [cb("PENDING")]))).toEqual(["CHARGEBACK"]);
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0 }), [pay({ status: "REFUNDED", refundedMinor: 1000 })], [cb("SUCCEEDED")]))).toEqual(["MISSING_PAYMENT", "CHARGEBACK"]);
    expect(reconcile(inv(), [pay()], [cb("FAILED")]).state).toBe("MATCHED");
  });
  it("flags wrong statuses and stale pending links", () => {
    expect(kinds(reconcile(inv({ status: "PART_PAID", jobStatus: "DONE" }), [pay()], []))).toEqual(["STATUS_MISMATCH"]);
    expect(kinds(reconcile(inv(), [pay({ status: "SUCCEEDED", refundedMinor: 1000 })], [{ id: REFUND_ID, paymentId: PAY_ID, kind: "REFUND", status: "SUCCEEDED", amountMinor: 1000 }]))).toContain("STATUS_MISMATCH");
    const old = pay({ status: "PENDING", createdAt: new Date(NOW.getTime() - 27 * 3_600_000) });
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [old], [], { now: NOW }))).toEqual(["STALE_PENDING"]);
    expect(kinds(reconcile(inv({ status: "SENT", paidMinor: 0, jobStatus: "DONE" }), [pay({ status: "PENDING" })], [], { now: NOW }))).toEqual([]);
    expect(kinds(reconcile(inv({ status: "VOID", paidMinor: 1000, jobStatus: null }), [pay()], []))).toEqual(["STATUS_MISMATCH"]);
  });
  it("adds stored webhook anomalies and sorts every flag deterministically", () => {
    const r = reconcile(inv({ paidMinor: 900 }), [pay()], [], {
      anomalies: [
        { kind: "ORPHAN_PAYMENT", paymentId: PAY_ID_2, refundId: null, amountMinor: 5 },
        { kind: "ORPHAN_PAYMENT", paymentId: PAY_ID, refundId: null, amountMinor: 5 },
      ],
    });
    expect(r.mismatches.map((m) => [m.kind, m.paymentId])).toEqual([
      ["AMOUNT_MISMATCH", null],
      ["ORPHAN_PAYMENT", PAY_ID],
      ["ORPHAN_PAYMENT", PAY_ID_2],
    ]);
  });
  it("never throws on bad data", () => {
    expect(() => reconcile(inv({ totalMinor: -5, paidMinor: Number.NaN }), [pay({ amountMinor: 1.5, refundedMinor: -3, currency: undefined as unknown as string })], [{ id: "x", paymentId: "y", kind: "REFUND", status: "SUCCEEDED", amountMinor: Number.POSITIVE_INFINITY }])).not.toThrow();
    expect(() => reconcile(inv({ totalMinor: 3_000_000_000 }), [pay({ amountMinor: 3_000_000_000 })], [])).not.toThrow();
  });
});

describe("summarizeReconciliation", () => {
  it("counts states, kinds once per invoice, and money", () => {
    const rows = [
      { ...reconcile(inv(), [pay()], []), totalMinor: 1000, status: "PAID" as const },
      { ...reconcile(inv({ status: "PART_PAID", paidMinor: 400, jobStatus: "DONE" }), [pay({ amountMinor: 400, method: "CASH" })], []), totalMinor: 1000, status: "PART_PAID" as const },
      { ...reconcile(inv({ paidMinor: 2000 }), [pay(), pay({ id: PAY_ID_2 })], []), totalMinor: 1000, status: "PAID" as const },
      { ...reconcile(inv({ status: "VOID", paidMinor: 0, jobStatus: null }), [], []), totalMinor: 1000, status: "VOID" as const },
    ];
    const s = summarizeReconciliation(rows);
    expect(ReconciliationSummary.parse(s)).toEqual(s);
    expect(s).toMatchObject({ invoiceCount: 4, matched: 2, open: 1, mismatched: 1, invoicedMinor: 3000, receivedMinor: 3400, refundedMinor: 0, outstandingMinor: 600, creditMinor: 1000 });
    expect(s.byKind.DUPLICATE).toBe(1);
    expect(Object.keys(s.byKind)).toEqual(ReconciliationMismatchKind.options);
  });
});

// ───────────── schemas ─────────────

describe("4b schemas", () => {
  it("CreatePaymentLinkInput takes no amount from the client", () => {
    expect(CreatePaymentLinkInput.safeParse({}).success).toBe(true);
    expect(CreatePaymentLinkInput.safeParse({ amountMinor: 1 }).success).toBe(false);
    expect(CreatePaymentLinkInput.safeParse({ currency: "usd" }).success).toBe(false);
  });
  it("PaymentLink needs an https url and PHP", () => {
    const link = { paymentId: PAY_ID, invoiceId: INVOICE_ID, url: "https://checkout.stripe.com/c/pay/cs_test_1", amountMinor: 1, currency: "PHP", status: "PENDING", expiresAt: "2026-12-20T10:00:00.000Z", reused: false };
    expect(PaymentLink.safeParse(link).success).toBe(true);
    expect(PaymentLink.safeParse({ ...link, url: "http://checkout.stripe.com/x" }).success).toBe(false);
    expect(PaymentLink.safeParse({ ...link, url: "javascript:alert(1)" }).success).toBe(false);
    expect(PaymentLink.safeParse({ ...link, currency: "USD" }).success).toBe(false);
    expect(PaymentLink.safeParse({ ...link, amountMinor: 0 }).success).toBe(false);
  });
  it("IdempotencyKey is 8 to 255 safe characters", () => {
    expect(IdempotencyKey.safeParse("8f1c2d3e-0000-4000-8000-000000000000").success).toBe(true);
    expect(IdempotencyKey.safeParse("short").success).toBe(false);
    expect(IdempotencyKey.safeParse("a".repeat(256)).success).toBe(false);
    expect(IdempotencyKey.safeParse("has space 123").success).toBe(false);
    expect(IdempotencyKey.safeParse("key\u0000abcdef").success).toBe(false);
  });
  it("RefundInput is the 4a refund body", () => {
    expect(RefundInput.safeParse({ amountMinor: 100, reason: "Customer asked" }).success).toBe(true);
    expect(RefundInput.safeParse({ amountMinor: 100, reason: "ab\u0000c" }).success).toBe(false);
    expect(RefundInput.safeParse({ amountMinor: 100, reason: "Customer asked", idempotencyKey: "x" }).success).toBe(false);
  });
  it("ReconciliationQuery needs an ordered range of at most 366 days", () => {
    expect(ReconciliationQuery.safeParse({ from: "2026-01-01", to: "2026-12-31" }).success).toBe(true);
    expect(ReconciliationQuery.safeParse({ from: "2026-01-01", to: "2027-01-02" }).success).toBe(true);
    expect(ReconciliationQuery.safeParse({ from: "2026-01-01", to: "2027-01-03" }).success).toBe(false);
    expect(ReconciliationQuery.safeParse({ from: "2026-02-01", to: "2026-01-01" }).success).toBe(false);
    expect(ReconciliationQuery.safeParse({ from: "2026-13-45", to: "2026-12-31" }).success).toBe(false);
  });
  it("Phase4bProblemCode lists the new codes", () => {
    expect(Phase4bProblemCode.options).toEqual([
      "idempotency_key_required",
      "idempotency_key_reused",
      "received_at_in_future",
      "received_at_too_old",
      "webhook_event_unsupported",
      "reconciliation_too_large",
      "anomaly_already_resolved",
    ]);
  });
});
