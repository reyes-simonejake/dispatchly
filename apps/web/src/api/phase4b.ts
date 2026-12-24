/**
 * Phase 4b endpoints (packages/shared/src/payments.ts): pay links, manual payments, refunds, the payments list and
 * reconciliation. The same paths and shapes are served by the real API and by the demo mock (mocks/phase4b.ts).
 * Every money-moving POST carries an Idempotency-Key; the caller decides which key (lib/action-keys.ts).
 */
import type { Paged, Payment, PaymentLink, PaymentListItem, PaymentListQuery, RecordCashPaymentInput, ReconciliationQuery, ReconciliationReport, Refund, RefundInput } from "@dispatchly/shared";
import { contract, request } from "./client";

type Opts = { signal?: AbortSignal };
const id = encodeURIComponent;
const post = (body: unknown, idempotencyKey?: string): RequestInit => ({
  method: "POST",
  body: JSON.stringify(body),
  ...(idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {}),
});
const qs = (params: object) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export type PaymentFilters = Partial<PaymentListQuery>;
export type ReconciliationFilters = Partial<ReconciliationQuery> & Pick<ReconciliationQuery, "from" | "to">;

export const p4b = {
  /** The body is empty on purpose: the server works out the amount. */
  payLink: (invoiceId: string, key: string) => request<PaymentLink>(contract(`/invoices/${id(invoiceId)}/payment-link`), post({}, key)),
  cancelLink: (paymentId: string) => request<Payment>(contract(`/payments/${id(paymentId)}/cancel-link`), post({})),
  record: (invoiceId: string, input: RecordCashPaymentInput, key: string) => request<Payment>(contract(`/invoices/${id(invoiceId)}/payments`), post(input, key)),
  refund: (paymentId: string, input: RefundInput, key: string) => request<Refund>(contract(`/payments/${id(paymentId)}/refunds`), post(input, key)),
  list: (filters: PaymentFilters, { signal }: Opts = {}) => request<Paged<PaymentListItem>>(contract(`/payments${qs(filters)}`), { signal }),
  reconciliation: (filters: ReconciliationFilters, { signal }: Opts = {}) => request<ReconciliationReport>(contract(`/reconciliation${qs(filters)}`), { signal }),
};
