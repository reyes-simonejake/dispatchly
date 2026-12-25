/**
 * Phase 4b endpoints (packages/shared/src/payments.ts): pay links, manual payments, refunds, the payments list and
 * reconciliation. The same paths and shapes are served by the real API and by the demo mock (mocks/phase4b.ts).
 * Every money-moving POST carries an Idempotency-Key; the caller decides which key (lib/action-keys.ts).
 */
import type { CancelPaymentLinkInput, Paged, Payment, PaymentAnomaly, PaymentAnomalyListQuery, ResolveAnomalyInput, PaymentLink, PaymentListItem, PaymentListQuery, RecordCashPaymentInput, ReconciliationQuery, ReconciliationReport, Refund, RefundInput } from "@dispatchly/shared";
import { contract, request } from "./client";

type Opts = { signal?: AbortSignal };
const id = encodeURIComponent;
/**
 * A request that is never answered must end, or a dialog waiting on it could never be closed. Longer than the server's
 * own wait for the card company (15 s, tried twice). Running out is an unknown outcome, like a lost connection.
 */
const MONEY_TIMEOUT_MS = 45_000;
const post = (body: unknown, idempotencyKey?: string): RequestInit => ({
  method: "POST",
  signal: AbortSignal.timeout(MONEY_TIMEOUT_MS),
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
/** `resolved` goes over the wire as "true"/"false"; left out, the server lists open items only. */
export type AnomalyFilters = { page?: PaymentAnomalyListQuery["page"]; pageSize?: PaymentAnomalyListQuery["pageSize"]; cityId?: string };
export type ReconciliationFilters = Partial<ReconciliationQuery> & Pick<ReconciliationQuery, "from" | "to">;

export const p4b = {
  /** The body is empty on purpose: the server works out the amount. */
  payLink: (invoiceId: string, key: string) => request<PaymentLink>(contract(`/invoices/${id(invoiceId)}/payment-link`), post({}, key)),
  cancelLink: (paymentId: string) => request<Payment>(contract(`/payments/${id(paymentId)}/cancel-link`), post({} satisfies CancelPaymentLinkInput)),
  record: (invoiceId: string, input: RecordCashPaymentInput, key: string) => request<Payment>(contract(`/invoices/${id(invoiceId)}/payments`), post(input, key)),
  refund: (paymentId: string, input: RefundInput, key: string) => request<Refund>(contract(`/payments/${id(paymentId)}/refunds`), post(input, key)),
  list: (filters: PaymentFilters, { signal }: Opts = {}) => request<Paged<PaymentListItem>>(contract(`/payments${qs(filters)}`), { signal }),
  anomalies: (filters: AnomalyFilters, { signal }: Opts = {}) => request<Paged<PaymentAnomaly>>(contract(`/reconciliation/anomalies${qs(filters)}`), { signal }),
  resolveAnomaly: (anomalyId: string, input: ResolveAnomalyInput) => request<PaymentAnomaly>(contract(`/reconciliation/anomalies/${id(anomalyId)}/resolve`), post(input)),
  reconciliation: (filters: ReconciliationFilters, { signal }: Opts = {}) => request<ReconciliationReport>(contract(`/reconciliation${qs(filters)}`), { signal }),
};
