import {
  type PaymentEventDecision,
  type PaymentEventTarget,
  type PaymentProviderEvent,
  PaymentStatus,
  RefundKind,
  RefundStatus,
  Uuid,
} from "@dispatchly/shared";
import { z } from "zod";

/**
 * The shapes that cross into and out of the Phase 4b database functions (handoffs/2026-12-19-db-to-backend-phase4b-payments.md). Pure.
 * The functions validate everything again on their side; these only make sure the API never sends or trusts a shape it did not expect.
 */

/** Pure. A Date as the database's `pay_ts` reads it: `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC). */
export const isoUtc = (d: Date): string => d.toISOString();

/**
 * Pure. The `p_event` facts for app_payment_event_begin: the normalized event with `occurredAt` renamed `createdAt` (ISO string), exactly
 * the key set the database allows per kind (REFUND also carries `refundHint`, null or our refund uuid). Nothing else from Stripe is sent.
 */
export function eventFacts(event: PaymentProviderEvent): Record<string, unknown> {
  const { occurredAt, ...rest } = event;
  return { ...rest, createdAt: isoUtc(occurredAt) };
}

/** Pure. The `p_decision` for app_payment_event_apply: the shared decision with its Dates as ISO strings. */
export function decisionJson(decision: PaymentEventDecision): Record<string, unknown> {
  const anomaly = decision.anomaly === null ? null : { kind: decision.anomaly.kind, amountMinor: decision.anomaly.amountMinor };
  switch (decision.action) {
    case "NOOP":
      return { action: "NOOP", reason: decision.reason, anomaly };
    case "PAYMENT_SUCCEEDED":
      return { action: "PAYMENT_SUCCEEDED", intentId: decision.intentId, paidAt: isoUtc(decision.paidAt), anomaly };
    case "PAYMENT_FAILED":
      return { action: "PAYMENT_FAILED", failureCode: decision.failureCode, intentId: decision.intentId, anomaly };
    case "REFUND_INSERT":
      return {
        action: "REFUND_INSERT",
        kind: decision.kind,
        status: decision.status,
        amountMinor: decision.amountMinor,
        providerRef: decision.providerRef,
        settledAt: decision.settledAt === null ? null : isoUtc(decision.settledAt),
        anomaly,
      };
    case "REFUND_SETTLE":
      return { action: "REFUND_SETTLE", status: decision.status, providerRef: decision.providerRef, settledAt: isoUtc(decision.settledAt), anomaly };
  }
}

const RefundStateRow = z.object({ id: Uuid, kind: RefundKind, status: RefundStatus, amountMinor: z.number().int() });

/** What app_payment_event_begin answers. */
export const BeginResult = z.discriminatedUnion("result", [
  z.object({ result: z.literal("duplicate") }),
  z.object({ result: z.literal("unknown_target") }),
  z.object({
    result: z.literal("found"),
    companyId: Uuid,
    cityId: Uuid,
    paymentId: Uuid,
    payment: z.object({
      status: PaymentStatus,
      amountMinor: z.number().int(),
      refundedMinor: z.number().int(),
      currency: z.string(),
      providerIntentRef: z.string().nullable(),
    }),
    refunds: z.array(RefundStateRow),
    refund: RefundStateRow.nullable(),
  }),
]);
export type BeginResult = z.infer<typeof BeginResult>;

/** Pure. The state machine's input from what begin found (the locked rows, read after the lock). */
export function targetFromBegin(found: Extract<BeginResult, { result: "found" }>): PaymentEventTarget {
  return {
    payment: {
      status: found.payment.status,
      amountMinor: found.payment.amountMinor,
      refundedMinor: found.payment.refundedMinor,
      currency: found.payment.currency,
      providerIntentRef: found.payment.providerIntentRef,
      refunds: found.refunds.map((r) => ({ kind: r.kind, status: r.status, amountMinor: r.amountMinor })),
    },
    refund: found.refund === null ? null : { kind: found.refund.kind, status: found.refund.status, amountMinor: found.refund.amountMinor },
  };
}

/** What app_payment_event_apply answers. */
export const ApplyResult = z.object({
  result: z.literal("applied"),
  action: z.string(),
  paymentId: Uuid.nullable(),
  refundId: Uuid.nullable(),
  invoiceId: Uuid.nullable().optional(),
  invoiceStatus: z.string().nullable().optional(),
  jobStatus: z.string().nullable().optional(),
});
export type ApplyResult = z.infer<typeof ApplyResult>;

/** `pay_json`: what the people-facing functions return of a payment. */
export const DbPayment = z.object({
  id: Uuid,
  invoiceId: Uuid.nullable(),
  cityId: Uuid,
  status: PaymentStatus,
  amountMinor: z.number().int(),
  currency: z.string(),
  providerRef: z.string().nullable(),
  providerUrl: z.string().nullable(),
  providerExpiresAt: z.string().nullable(),
  failureCode: z.string().nullable(),
  createdAt: z.string(),
});
export type DbPayment = z.infer<typeof DbPayment>;

export const OpenCardResult = z.object({ action: z.enum(["CREATE", "REUSE", "REPLAY"]), closedPaymentId: Uuid.nullable(), payment: DbPayment });
export type OpenCardResult = z.infer<typeof OpenCardResult>;
export const AttachResult = z.object({ attached: z.boolean(), payment: DbPayment });
export const CloseResult = z.object({ closed: z.boolean(), payment: DbPayment });

export const UnresolvedRefundRow = z.object({
  refundId: Uuid,
  paymentIntent: z.string(),
  amountMinor: z.number().int(),
  createdAt: z.date(),
  ageMinutes: z.number().int(),
  recallable: z.boolean(),
});
export type UnresolvedRefundRow = z.infer<typeof UnresolvedRefundRow>;

/** Pure. A refused decision (`42501 ... decision refused: <check>` or `was not begun in this transaction`): the check name only, for the log. */
export function refusedCheck(err: unknown): string | null {
  const message = typeof err === "object" && err !== null && typeof (err as { message?: unknown }).message === "string" ? (err as { message: string }).message : "";
  const refused = /decision refused: ([a-z ,'-]{1,120})/i.exec(message);
  if (refused) return refused[1]!.trim();
  if (/was not begun in this transaction/i.test(message)) return "not begun in this transaction";
  return null;
}
