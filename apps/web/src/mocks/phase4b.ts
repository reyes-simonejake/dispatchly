/**
 * Demo versions of the Phase 4b endpoints (pay links, manual payments, refunds, payments list, reconciliation), with the
 * contract's shapes. Every money rule is the shared pure function the API uses (`paymentLinkPlan`, `checkManualPayment`,
 * `checkRefundRequest`, `reconcile`, `summarizeReconciliation`), so the screens are never tested against a friendlier mock.
 * There is no card page in the browser demo: `/api/v1/demo/payments/:id/pay` stands in for the customer paying.
 */
import {
  checkManualPayment,
  CancelPaymentLinkInput,
  checkRefundRequest,
  computeInvoiceTotals,
  IdempotencyKey,
  invoiceStatusAfterPayments,
  jobStatusAfterInvoice,
  MANUAL_PAYMENT_ROLES,
  PAYMENT_LINK_EXPIRY_GRACE_MINUTES,
  PAYMENT_LINK_ROLES,
  paymentLinkPlan,
  PaymentListQuery,
  type InvoiceDetail,
  type Payment,
  type PaymentAnomaly,
  PaymentAnomalyListQuery,
  type PaymentFailureCode,
  type PaymentLink,
  type PaymentListItem,
  reconcile,
  RECONCILIATION_ROLES,
  ReconciliationQuery,
  type ReconciliationMismatchKind,
  type ReconciliationRow,
  RecordCashPaymentInput,
  REFUND_ROLES,
  type Refund,
  RefundInput,
  ResolveAnomalyInput,
  summarizeReconciliation,
} from "@dispatchly/shared";
import { http, HttpResponse } from "msw";
import { getDb, save } from "./db";
import type { MockPayments } from "./fixtures";
import { guarded, inScope, latency, MANAGERS, scenarioOf, type Ctx } from "./guard";

const MINUTE = 60_000;
const LINK_HOURS = 24;
/** How long the demo "bank" takes to confirm a card refund. */
export const DEMO_REFUND_SETTLE_MS = 30_000;
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const issue = (status: number, code: string, detail: string) => HttpResponse.json({ status, title: detail, detail, code }, { status });
const notFound = () => issue(404, "not_found", "We couldn’t find that. It may belong to another city or someone may have removed it.");
const invalid = (path: string, message: string) => HttpResponse.json({ status: 400, title: message, detail: message, code: "validation_failed", errors: [{ path, message }] }, { status: 400 });
const roles = (list: readonly string[]) => [...list] as Ctx["persona"]["role"][];
const json = async (request: Request): Promise<unknown> => {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
};

/**
 * The payment side of the mock database, filled once per data set. The demo books get a few things worth checking
 * (a failed link, a dispute, money that belongs nowhere) on invoices that are already settled or still open; no invoice
 * total or status is touched.
 */
export function payments(): MockPayments {
  const db = getDb();
  if (db.payments) return db.payments;
  const store: MockPayments = { meta: {}, refunds: [], anomalies: [], keys: {} };
  db.payments = store;
  const recent = [...db.invoices].sort((a, b) => Date.parse(b.issuedAt ?? "1970-01-01") - Date.parse(a.issuedAt ?? "1970-01-01"));
  const paid = recent.filter((i) => i.status === "PAID" && i.payments.some((p) => p.status === "SUCCEEDED"));
  const owing = recent.filter((i) => i.status === "SENT");

  const disputed = paid[1];
  const disputedPayment = disputed?.payments.find((p) => p.status === "SUCCEEDED");
  if (disputed && disputedPayment) {
    disputedPayment.method = "CARD";
    store.refunds.push({ id: `${disputed.id}-dispute`, paymentId: disputedPayment.id, kind: "CHARGEBACK", status: "PENDING", amountMinor: disputedPayment.amountMinor, reason: null, createdAt: disputedPayment.createdAt, succeededAt: null });
  }
  const flag = (inv: InvoiceDetail, kind: ReconciliationMismatchKind, paymentId: string | null, amountMinor: number | null) =>
    store.anomalies.push({ id: `${inv.id}-open-${kind.toLowerCase()}`, cityId: inv.cityId, invoiceId: inv.id, paymentId, refundId: null, kind, amountMinor, detectedAt: inv.issuedAt ?? inv.createdAt, resolvedAt: null, resolvedById: null, note: null });
  const extra = paid[3];
  if (extra) flag(extra, "ORPHAN_PAYMENT", null, 150_000);

  const failed = (inv: InvoiceDetail | undefined, failureCode: PaymentFailureCode) => {
    if (!inv || inv.amountDueMinor < 1) return;
    const at = inv.issuedAt ?? inv.createdAt;
    const p: Payment = { id: `${inv.id}-card-${failureCode}`, invoiceId: inv.id, quoteId: null, kind: "PAYMENT", status: "FAILED", method: "CARD", currency: "PHP", amountMinor: inv.amountDueMinor, refundedMinor: 0, paidAt: null, createdAt: at };
    inv.payments.push(p);
    store.meta[p.id] = { failureCode };
  };
  failed(owing[0], "expired");
  failed(owing[2], "amount_mismatch");
  if (owing[2]) flag(owing[2], "AMOUNT_MISMATCH", `${owing[2].id}-card-amount_mismatch`, null);
  save();
  return store;
}

const findPayment = (ctx: Ctx, paymentId: unknown) => {
  for (const invoice of getDb().invoices) {
    if (!inScope(ctx, invoice.cityId)) continue;
    const payment = invoice.payments.find((p) => p.id === paymentId);
    if (payment) return { invoice, payment };
  }
  return null;
};

/** The invoice's figures from its payments, and the job moves DONE -> PAID only when the invoice is PAID. */
function recompute(invoice: InvoiceDetail): void {
  const t = computeInvoiceTotals({
    lines: invoice.lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })),
    discountMinor: invoice.discountMinor,
    payments: invoice.payments,
  });
  invoice.paidMinor = t.paidMinor;
  invoice.amountDueMinor = t.amountDueMinor;
  invoice.creditMinor = t.creditMinor;
  if (invoice.status === "DRAFT" || invoice.status === "VOID") return;
  invoice.status = invoiceStatusAfterPayments(invoice.status, invoice.totalMinor, t.paidMinor);
  if (invoice.status === "PAID") invoice.paidAt ??= new Date().toISOString();
  else invoice.paidAt = null;
  const job = getDb().jobs.find((j) => j.id === invoice.jobId);
  if (job) job.status = jobStatusAfterInvoice(job.status, invoice.status);
}

/** Card refunds the demo bank has had long enough to confirm. */
function settleRefunds(): void {
  const store = payments();
  let changed = false;
  for (const refund of store.refunds) {
    if (refund.kind !== "REFUND" || refund.status !== "PENDING" || Date.now() - Date.parse(refund.createdAt) < DEMO_REFUND_SETTLE_MS) continue;
    settle(refund);
    changed = true;
  }
  if (changed) save();
}
function settle(refund: Refund): void {
  refund.status = "SUCCEEDED";
  refund.succeededAt = new Date().toISOString();
  for (const invoice of getDb().invoices) {
    const payment = invoice.payments.find((p) => p.id === refund.paymentId);
    if (!payment) continue;
    payment.refundedMinor += refund.amountMinor;
    if (payment.refundedMinor >= payment.amountMinor) payment.status = "REFUNDED";
    recompute(invoice);
  }
}

/** Links nobody paid are closed once they are past their time and the grace period, as the sweeper does. */
function sweepLinks(invoice: InvoiceDetail): void {
  const store = payments();
  for (const p of invoice.payments) {
    const expiresAt = store.meta[p.id]?.expiresAt;
    if (p.status === "PENDING" && p.method === "CARD" && expiresAt && Date.parse(expiresAt) + PAYMENT_LINK_EXPIRY_GRACE_MINUTES * MINUTE < Date.now()) {
      p.status = "FAILED";
      store.meta[p.id] = { ...store.meta[p.id], failureCode: "expired" };
    }
  }
}

/** 428 without a key, 400 for a badly shaped one. `replay` is what the same person got for the same request before. */
type Keyed = { error: Response } | { error?: undefined; replay: string | undefined; remember: (resultId: string) => void };
function idempotency(ctx: Ctx, request: Request, what: string): Keyed {
  const header = request.headers.get("idempotency-key");
  if (header === null) return { error: issue(428, "idempotency_key_required", "Send an Idempotency-Key with this request.") };
  if (!IdempotencyKey.safeParse(header).success) return { error: invalid("idempotency-key", "That Idempotency-Key is not valid.") };
  const id = `${ctx.persona.id}:${header}`;
  const before = payments().keys[id];
  if (before && before.what !== what) return { error: issue(422, "idempotency_key_reused", "This Idempotency-Key was used for something else.") };
  return { replay: before?.resultId, remember: (resultId) => void (payments().keys[id] = { what, resultId }) };
}

const linkOf = (payment: Payment, reused: boolean): PaymentLink => {
  const meta = payments().meta[payment.id];
  return { paymentId: payment.id, invoiceId: payment.invoiceId as string, url: meta?.url as string, amountMinor: payment.amountMinor, currency: "PHP", status: payment.status, expiresAt: meta?.expiresAt as string, reused };
};

const pendingOf = (paymentId: string, kind: Refund["kind"]) =>
  payments().refunds.filter((r) => r.paymentId === paymentId && r.kind === kind && r.status === "PENDING").reduce((sum, r) => sum + r.amountMinor, 0);

const listItem = (invoice: InvoiceDetail, p: Payment, now: number): PaymentListItem => {
  const meta = payments().meta[p.id];
  return {
    ...p,
    cityId: invoice.cityId,
    invoiceNumber: invoice.number,
    customerName: invoice.customerName,
    failureCode: meta?.failureCode ?? null,
    linkOpen: p.status === "PENDING" && p.method === "CARD" && meta?.expiresAt !== undefined && Date.parse(meta.expiresAt) > now,
    // As the API counts them: refunds asked for, and disputed money still undecided, apart from each other.
    pendingRefundMinor: pendingOf(p.id, "REFUND"),
    pendingDisputeMinor: pendingOf(p.id, "CHARGEBACK"),
  };
};

export const phase4bHandlers = [
  http.post(
    "/api/v1/invoices/:id/payment-link",
    guarded(roles(PAYMENT_LINK_ROLES), async (ctx, request, params) => {
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!invoice) return notFound();
      const sent = await json(request);
      if (typeof sent !== "object" || sent === null || Object.keys(sent).length > 0) return invalid("", "Send an empty body: the amount is worked out here.");
      const key = idempotency(ctx, request, `link:${invoice.id}`);
      if (key.error) return key.error;
      payments();
      sweepLinks(invoice);
      if (key.replay) {
        const payment = invoice.payments.find((p) => p.id === key.replay);
        if (payment) return HttpResponse.json(linkOf(payment, false), { status: 201 });
      }
      const open = invoice.payments.find((p) => p.status === "PENDING" && p.method === "CARD");
      const meta = open ? payments().meta[open.id] : undefined;
      const plan = paymentLinkPlan(invoice, open ? { paymentId: open.id, amountMinor: open.amountMinor, expiresAt: meta?.expiresAt ? new Date(meta.expiresAt) : null, createdAt: new Date(open.createdAt) } : null, new Date());
      if (plan.action === "REFUSE") return issue(409, plan.code, plan.code === "invoice_not_payable" ? "Nothing can be paid on this invoice." : "A link is about to expire. Try again in a few minutes.");
      if (plan.action === "REUSE" && open) return HttpResponse.json(linkOf(open, true), { status: 200 });
      if (plan.action !== "CREATE") return notFound();
      if (plan.closeExpiredPaymentId && open) {
        open.status = "FAILED";
        payments().meta[open.id] = { ...meta, failureCode: "expired" };
      }
      const now = Date.now();
      const id = uid("pay");
      const payment: Payment = { id, invoiceId: invoice.id, quoteId: null, kind: "PAYMENT", status: "PENDING", method: "CARD", currency: "PHP", amountMinor: plan.amountMinor, refundedMinor: 0, paidAt: null, createdAt: new Date(now).toISOString() };
      invoice.payments.push(payment);
      payments().meta[id] = { url: `https://pay.example.test/c/${id}`, expiresAt: new Date(now + LINK_HOURS * 60 * MINUTE).toISOString() };
      key.remember(id);
      save();
      return HttpResponse.json(linkOf(payment, false), { status: 201 });
    }),
  ),

  http.post(
    "/api/v1/payments/:id/cancel-link",
    guarded(roles(PAYMENT_LINK_ROLES), async (ctx, request, params) => {
      if (!CancelPaymentLinkInput.safeParse(await json(request)).success) return invalid("", "Send an empty body.");
      payments();
      const found = findPayment(ctx, params.id);
      if (!found) return notFound();
      const { payment } = found;
      const meta = payments().meta[payment.id];
      if (payment.status === "FAILED" && meta?.failureCode === "cancelled") return HttpResponse.json(payment);
      if (payment.status !== "PENDING" || payment.method !== "CARD") return issue(409, "payment_state_conflict", "This is not an open card link.");
      payment.status = "FAILED";
      payments().meta[payment.id] = { ...meta, failureCode: "cancelled" };
      save();
      return HttpResponse.json(payment);
    }),
  ),

  http.post(
    "/api/v1/invoices/:id/payments",
    guarded(roles(MANUAL_PAYMENT_ROLES), async (ctx, request, params) => {
      const invoice = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!invoice) return notFound();
      const input = RecordCashPaymentInput.safeParse(await json(request));
      if (!input.success) return invalid(input.error.issues[0]?.path.join(".") ?? "", input.error.issues[0]?.message ?? "Check the fields.");
      const key = idempotency(ctx, request, `record:${invoice.id}:${JSON.stringify(input.data)}`);
      if (key.error) return key.error;
      if (key.replay) return HttpResponse.json(invoice.payments.find((p) => p.id === key.replay), { status: 201 });
      payments();
      sweepLinks(invoice);
      const check = checkManualPayment(input.data, { ...invoice, hasPendingCardPayment: invoice.payments.some((p) => p.status === "PENDING" && p.method === "CARD") }, new Date());
      if (!check.ok) return issue(check.status, check.code, "That payment cannot be recorded.");
      const id = uid("pay");
      const payment: Payment = { id, invoiceId: invoice.id, quoteId: null, kind: "PAYMENT", status: "SUCCEEDED", method: input.data.method, currency: "PHP", amountMinor: input.data.amountMinor, refundedMinor: 0, paidAt: input.data.receivedAt, createdAt: new Date().toISOString() };
      invoice.payments.push(payment);
      recompute(invoice);
      key.remember(id);
      save();
      return HttpResponse.json(payment, { status: 201 });
    }),
  ),

  http.post(
    "/api/v1/payments/:id/refunds",
    guarded(roles(REFUND_ROLES), async (ctx, request, params) => {
      settleRefunds();
      const found = findPayment(ctx, params.id);
      if (!found) return notFound();
      const { payment, invoice } = found;
      const input = RefundInput.safeParse(await json(request));
      if (!input.success) return invalid(input.error.issues[0]?.path.join(".") ?? "", input.error.issues[0]?.message ?? "Check the fields.");
      const key = idempotency(ctx, request, `refund:${payment.id}:${JSON.stringify(input.data)}`);
      if (key.error) return key.error;
      const store = payments();
      if (key.replay) return HttpResponse.json(store.refunds.find((r) => r.id === key.replay), { status: 201 });
      const check = checkRefundRequest(input.data.amountMinor, payment, store.refunds.filter((r) => r.paymentId === payment.id));
      if (!check.ok) return issue(check.status, check.code, "That refund is not possible.");
      const refund: Refund = { id: uid("ref"), paymentId: payment.id, kind: "REFUND", status: "PENDING", amountMinor: input.data.amountMinor, reason: input.data.reason, createdAt: new Date().toISOString(), succeededAt: null };
      store.refunds.push(refund);
      // Money handed back by hand is settled at once; a card refund waits for the bank.
      if (payment.method !== "CARD") settle(refund);
      else recompute(invoice);
      key.remember(refund.id);
      save();
      return HttpResponse.json(refund, { status: 201 });
    }),
  ),

  http.get(
    "/api/v1/payments",
    guarded(MANAGERS, (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json({ items: [], total: 0 });
      const parsed = PaymentListQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      // The mock's ids are not UUIDs, so only the other fields are held to the schema.
      const raw = new URL(request.url).searchParams;
      const bad = parsed.success ? undefined : parsed.error.issues.find((i) => i.path[0] !== "cityId" && i.path[0] !== "invoiceId");
      if (bad) return invalid(String(bad.path[0] ?? ""), bad.message);
      const page = Math.max(1, Number(raw.get("page") ?? 1));
      const pageSize = Math.min(100, Math.max(1, Number(raw.get("pageSize") ?? 25)));
      payments();
      settleRefunds();
      const now = Date.now();
      const rows = getDb()
        .invoices.filter((i) => inScope(ctx, i.cityId))
        .flatMap((i) => {
          sweepLinks(i);
          return i.payments.map((p) => listItem(i, p, now));
        })
        .filter(
          (p) =>
            (!raw.get("status") || p.status === raw.get("status")) &&
            (!raw.get("method") || p.method === raw.get("method")) &&
            (!raw.get("kind") || p.kind === raw.get("kind")) &&
            (!raw.get("invoiceId") || p.invoiceId === raw.get("invoiceId")),
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
      return HttpResponse.json({ items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length });
    }),
  ),

  http.get(
    "/api/v1/reconciliation",
    guarded(roles(RECONCILIATION_ROLES), (ctx, request) => {
      const raw = Object.fromEntries(new URL(request.url).searchParams);
      const { cityId: _city, ...rest } = raw;
      const parsed = ReconciliationQuery.safeParse(rest);
      if (!parsed.success) return invalid(String(parsed.error.issues[0]?.path[0] ?? ""), parsed.error.issues[0]?.message ?? "Check the dates.");
      const q = parsed.data;
      const store = payments();
      settleRefunds();
      const now = new Date();
      const from = Date.parse(`${q.from}T00:00:00Z`);
      const until = Date.parse(`${q.to}T00:00:00Z`) + 86_400_000;
      const invoices = (ctx.scenario === "empty" ? [] : getDb().invoices)
        .filter((i) => inScope(ctx, i.cityId) && i.status !== "DRAFT" && i.issuedAt !== null && Date.parse(i.issuedAt) >= from && Date.parse(i.issuedAt) < until)
        .sort((a, b) => Date.parse(b.issuedAt as string) - Date.parse(a.issuedAt as string));
      const rows: ReconciliationRow[] = invoices.map((inv) => {
        sweepLinks(inv);
        const ids = new Set(inv.payments.map((p) => p.id));
        const result = reconcile(
          { ...inv, jobStatus: getDb().jobs.find((j) => j.id === inv.jobId)?.status ?? null },
          inv.payments.map((p) => ({ ...p, providerRef: p.method === "CARD" ? `cs_${p.id}` : null, createdAt: new Date(p.createdAt) })),
          store.refunds.filter((r) => ids.has(r.paymentId)),
          { now, anomalies: store.anomalies.filter((a) => a.invoiceId === inv.id && a.resolvedAt === null) },
        );
        return { ...result, invoiceNumber: inv.number, cityId: inv.cityId, customerName: inv.customerName, status: inv.status, totalMinor: inv.totalMinor, paidMinor: inv.paidMinor };
      });
      const filtered = rows.filter((r) => (!q.state || r.state === q.state) && (!q.kind || r.mismatches.some((m) => m.kind === q.kind)));
      const start = (q.page - 1) * q.pageSize;
      return HttpResponse.json({ summary: summarizeReconciliation(filtered), items: filtered.slice(start, start + q.pageSize), total: filtered.length });
    }),
  ),

  http.get(
    "/api/v1/reconciliation/anomalies",
    guarded(roles(RECONCILIATION_ROLES), (ctx, request) => {
      // The mock's ids are not UUIDs, so the two id filters are read by hand.
      const { cityId: _city, invoiceId, ...rest } = Object.fromEntries(new URL(request.url).searchParams);
      const parsed = PaymentAnomalyListQuery.safeParse(rest);
      if (!parsed.success) return invalid(String(parsed.error.issues[0]?.path[0] ?? ""), parsed.error.issues[0]?.message ?? "Check the filters.");
      const q = parsed.data;
      const rows = (ctx.scenario === "empty" ? [] : payments().anomalies)
        .filter((a) => inScope(ctx, a.cityId) && (a.resolvedAt !== null) === q.resolved && (!q.kind || a.kind === q.kind) && (!invoiceId || a.invoiceId === invoiceId))
        .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt) || b.id.localeCompare(a.id));
      const start = (q.page - 1) * q.pageSize;
      return HttpResponse.json({ items: rows.slice(start, start + q.pageSize), total: rows.length });
    }),
  ),

  http.post(
    "/api/v1/reconciliation/anomalies/:id/resolve",
    guarded(["ADMIN"], async (ctx, request, params) => {
      const input = ResolveAnomalyInput.safeParse(await json(request));
      if (!input.success) return invalid(String(input.error.issues[0]?.path[0] ?? ""), input.error.issues[0]?.message ?? "Check the note.");
      const item: PaymentAnomaly | undefined = payments().anomalies.find((a) => a.id === params.id && inScope(ctx, a.cityId));
      if (!item) return notFound();
      if (item.resolvedAt !== null) return issue(409, "anomaly_already_resolved", "This anomaly was already resolved.");
      item.resolvedAt = new Date().toISOString();
      item.resolvedById = ctx.persona.id;
      item.note = input.data.note;
      save();
      return HttpResponse.json(item);
    }),
  ),

  // Demo only, not part of the contract: the customer pays on the card page. A real build never calls it.
  http.post("/api/v1/demo/payments/:id/pay", async ({ request, params }) => {
    await latency(scenarioOf(request));
    payments();
    for (const invoice of getDb().invoices) {
      const payment = invoice.payments.find((p) => p.id === params.id);
      if (!payment) continue;
      if (payment.status !== "PENDING" || payment.method !== "CARD") return issue(409, "payment_state_conflict", "That link is closed.");
      payment.status = "SUCCEEDED";
      payment.paidAt = new Date().toISOString();
      recompute(invoice);
      save();
      return HttpResponse.json({ received: true });
    }
    return notFound();
  }),
];
