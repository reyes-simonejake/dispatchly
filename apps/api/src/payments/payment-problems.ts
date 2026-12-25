import { ProblemException } from "../common/problem-details.js";

type Extra = Record<string, unknown>;
const problem = (status: number, title: string, code: string, detail: string, extra: Extra = {}, retryAfterSec?: number) =>
  new ProblemException({ type: "about:blank", title, status, detail, code, ...extra }, retryAfterSec);

/** 503: payments are off (no Stripe test keys) or Stripe refused / could not be reached. Nothing more is said. */
export const paymentsUnavailable = (detail = "Card payments are not available right now. Try again later or record the payment by hand.") =>
  problem(503, "Service Unavailable", "payments_unavailable", detail, {}, 30);

/** The ONE answer for an invoice that does not exist, is in another city or another company. */
export const invoiceNotFound = () => problem(404, "Not Found", "not_found", "The invoice does not exist or you cannot access it.");
export const paymentNotFound = () => problem(404, "Not Found", "not_found", "The payment does not exist or you cannot access it.");
export const anomalyNotFound = () => problem(404, "Not Found", "not_found", "The anomaly does not exist or you cannot access it.");

export const conflict = (code: string, detail: string, extra: Extra = {}) => problem(409, "Conflict", code, detail, extra);
export const unprocessable = (code: string, detail: string, extra: Extra = {}) => problem(422, "Unprocessable Content", code, detail, extra);

export const DETAIL = {
  invoice_not_payable: "This invoice cannot take a payment: it is a draft, void, already paid, or nothing is left to pay.",
  invoice_has_pending_payment: "A card pay link is open on this invoice. Wait until it is paid, expires or is cancelled.",
  payment_exceeds_balance: "That is more than what is left to pay on this invoice.",
  received_at_in_future: "The date received cannot be in the future.",
  received_at_too_old: "The date received is more than a year ago. Check the year.",
  payment_not_refundable: "This payment was not received, or nothing is left to refund on it.",
  refund_exceeds_payment: "That is more than what is left to refund on this payment.",
  payment_state_conflict: "This payment cannot change like that any more.",
  link_already_paid: "The customer has already paid this link. The payment will show as received shortly.",
} as const;
