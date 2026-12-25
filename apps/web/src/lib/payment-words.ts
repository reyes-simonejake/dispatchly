/** Everything the payment screens say, in plain words. Screens branch on the API's stable codes, never on its sentences. */
import { type Payment, type PaymentFailureCode, type PaymentListItem, type ReconciliationMismatch, type ReconciliationMismatchKind, type ReconciliationState, refundableMinor } from "@dispatchly/shared";
import { ApiError } from "@/api/client";
import { formatMoney, formatWhen } from "@/lib/format";
import { isUnknownOutcome } from "@/lib/money-attempts";

export const METHOD_LABEL: Record<Payment["method"], string> = { CARD: "Card", BANK_TRANSFER: "Bank transfer", CASH: "Cash", OTHER: "Other" };

export const FAILURE_WORDS: Record<PaymentFailureCode, string> = {
  expired: "Link expired unpaid",
  async_failed: "The bank did not let the payment through",
  amount_mismatch: "Amount did not match, needs a refund at Stripe",
  currency_mismatch: "Paid in another currency, needs a refund at Stripe",
  provider_error: "The link could not be made. No money moved",
  cancelled: "Link cancelled before it was paid",
};
/** Failures where money left the customer and someone has to give it back. */
export const NEEDS_REFUND: ReadonlySet<PaymentFailureCode> = new Set(["amount_mismatch", "currency_mismatch"]);

/** A pay link that is waiting, not a payment that is done. */
export const isOpenCardPayment = (p: Pick<Payment, "status" | "method">) => p.status === "PENDING" && p.method === "CARD";

export type PaymentTone = "received" | "waiting" | "failed" | "attention" | "refunded";

/** One word (or two) for where a payment stands. PENDING is never dressed up as done. */
export function paymentState(p: Pick<PaymentListItem, "status" | "method" | "linkOpen" | "failureCode" | "refundedMinor">): { label: string; tone: PaymentTone } {
  if (p.status === "PENDING") {
    if (p.method !== "CARD") return { label: "Waiting", tone: "waiting" };
    return { label: p.linkOpen ? "Waiting for the customer" : "Waiting to hear back", tone: "waiting" };
  }
  if (p.status === "FAILED") return p.failureCode && NEEDS_REFUND.has(p.failureCode) ? { label: "Needs a refund", tone: "attention" } : { label: "Did not go through", tone: "failed" };
  if (p.status === "REFUNDED") return { label: "Refunded", tone: "refunded" };
  return { label: p.refundedMinor > 0 ? "Received, part refunded" : "Received", tone: "received" };
}

export const MISMATCH_WORDS: Record<ReconciliationMismatchKind, string> = {
  AMOUNT_MISMATCH: "The amounts do not add up",
  MISSING_PAYMENT: "Marked as paid, but the money is not all here",
  ORPHAN_PAYMENT: "Money received that is not on this invoice",
  DUPLICATE: "Looks like the same money was paid twice",
  CURRENCY_MISMATCH: "Something was not in pesos",
  REFUND_UNMATCHED: "A refund does not add up",
  CHARGEBACK: "Customer disputed this payment with their bank",
  OVERPAID: "Paid more than the total, so some is owed back",
  STATUS_MISMATCH: "The status does not match the money",
  STALE_PENDING: "Pay link never finished",
};

/** The figures behind a flag, when the server gave numbers. */
export function mismatchFigures(m: ReconciliationMismatch): string | null {
  if (m.kind === "AMOUNT_MISMATCH" && m.paymentId !== null && m.expectedMinor === null && m.actualMinor === null) return "The card company reported a different amount than the link asked for";
  if (m.expectedMinor !== null && m.actualMinor !== null) return `Should be ${formatMoney(m.expectedMinor)}, shows ${formatMoney(m.actualMinor)}`;
  if (m.actualMinor !== null) return formatMoney(m.actualMinor);
  return null;
}

export const STATE_LABEL: Record<ReconciliationState, string> = { MISMATCH: "Needs checking", OPEN: "Still owing", MATCHED: "Matched" };

export type MoneyAction = "link" | "cancel" | "record" | "refund";

const BY_CODE: Record<string, string | Partial<Record<MoneyAction, string>>> = {
  invoice_not_payable: {
    link: "Nothing can be paid on this invoice any more. No link was made, and we’ve reloaded it.",
    record: "Nothing can be paid on this invoice any more. Nothing was recorded, and we’ve reloaded it.",
  },
  invoice_has_pending_payment: {
    link: "A link is about to expire. Try again in a few minutes.",
    record: "A card link is open for this invoice. Cancel the link first, then record the payment.",
  },
  payments_unavailable: {
    link: "Card payments are off right now. Nothing was charged.",
    cancel: "The link could not be cancelled yet, so it is still open. Try again in a minute.",
    refund: "The card refund could not be made. Nothing was refunded. Try again later.",
  },
  payment_exceeds_balance: "That is more than what is still to pay.",
  received_at_in_future: "The date and time received cannot be in the future.",
  received_at_too_old: "The date received is more than a year ago. Check the year.",
  refund_exceeds_payment: "That is more than can still be refunded on this payment.",
  payment_not_refundable: "There is nothing left to refund on this payment.",
  payment_state_conflict: "This link can’t be cancelled: it was already closed, or the customer has just paid. We’ve reloaded.",
  idempotency_key_reused: "That did not go through. Check the figures and try again.",
};

/** No answer, or a server error: what is safe to do next differs by action. */
const UNKNOWN: Record<MoneyAction, string> = {
  link: "Try again: you will not end up with two links.",
  cancel: "We don’t know if the link was cancelled. Check it, or cancel it again.",
  record: "We don’t know if that was recorded. Sending the same details again is safe: it will not be taken twice.",
  refund: "We don’t know if that refund went through. Sending the same details again is safe: it will not be taken twice.",
};

export function paymentProblem(error: unknown, action: MoneyAction): string {
  if (isUnknownOutcome(error)) {
    const why = !(error instanceof ApiError) ? "Something went wrong." : error.status === 0 ? "We couldn’t connect." : "Something went wrong on our side.";
    return `${why} ${UNKNOWN[action]}`;
  }
  const { code, message } = error as ApiError;
  const words = code ? BY_CODE[code] : undefined;
  const said = typeof words === "string" ? words : words?.[action];
  return said ?? message;
}

/** "tomorrow, 10:42 AM" */
export const linkUntil = (iso: string, now: number) => formatWhen(iso, now).replace(/^(Today|Tomorrow)/, (day) => day.toLowerCase());

/** The most that can still go back: refunds not confirmed yet and disputed money are both held (the same rule the server applies). */
export function refundLeft(payment: Pick<PaymentListItem, "status" | "amountMinor" | "refundedMinor" | "pendingRefundMinor" | "pendingDisputeMinor">): number {
  const held = [
    { kind: "REFUND" as const, amountMinor: payment.pendingRefundMinor },
    { kind: "CHARGEBACK" as const, amountMinor: payment.pendingDisputeMinor },
  ];
  return refundableMinor(payment, held.filter((h) => h.amountMinor > 0).map((h) => ({ ...h, status: "PENDING" as const })));
}

/** What a person can do about an open item. One or two plain sentences each. */
export const MISMATCH_NEXT: Record<ReconciliationMismatchKind, string> = {
  AMOUNT_MISMATCH: "Compare the amounts at Stripe. Give back anything that should not have been taken.",
  MISSING_PAYMENT: "Check that the money really arrived before treating this as paid.",
  ORPHAN_PAYMENT: "Find the money at Stripe, then decide whether it goes back to the customer.",
  DUPLICATE: "Check whether the customer paid twice. If so, give one payment back.",
  CURRENCY_MISMATCH: "Check this payment at Stripe. It may need to be given back.",
  REFUND_UNMATCHED: "Compare the refund at Stripe with this payment.",
  CHARGEBACK: "Answer the dispute at Stripe before its deadline.",
  OVERPAID: "Give the extra money back to the customer.",
  STATUS_MISMATCH: "Open the invoice and check its payments.",
  STALE_PENDING: "Check at Stripe whether the customer paid.",
};

/** Why marking an open item handled failed. */
export function resolveProblem(error: unknown, triedBefore = false): string {
  if (error instanceof ApiError && error.code === "anomaly_already_resolved")
    return triedBefore ? "This is already marked handled. If your last try went through, your note is on it. We’ve reloaded the list." : "Someone already marked this handled, so your note was not saved. We’ve reloaded the list.";
  if (error instanceof ApiError && error.status === 0) return "We couldn’t connect, so we don’t know if it was saved. Try again.";
  if (error instanceof ApiError && error.status === 403) return "Only the owner can mark these handled.";
  if (error instanceof ApiError && error.status === 404) return "We couldn’t find this item. It may have been removed.";
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}
