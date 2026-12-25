/**
 * Demo versions of the Phase 4a endpoints (invoices), served under /api/v1 with the contract's shapes.
 * They enforce what the real API enforces so the screens are tested against the same rules, never a friendlier mock:
 * managers only, a DONE job, one live invoice per job, a copy of the accepted quote, numbering by the "database",
 * every total from the shared `computeInvoiceTotals`, and a sent invoice that can no longer be edited.
 */
import {
  computeInvoiceTotals,
  discountReasonProblem,
  INVOICE_DEFAULT_DUE_DAYS,
  INVOICE_MAX_DUE_DAYS,
  INVOICE_MAX_LINES,
  INVOICE_VOID_REASON_MAX,
  INVOICE_VOID_REASON_MIN,
  invoiceLinesFromQuote,
  invoiceStatusAfterPayments,
  isInvoiceOverdue,
  type Invoice,
  type InvoiceDetail,
  type PriceListItem,
} from "@dispatchly/shared";
import { http, HttpResponse } from "msw";
import { getDb, save } from "./db";
import { guarded, inScope, MANAGERS } from "./guard";
import { getP3 } from "./phase3-data";
import { priceItemsFor, summaryOf } from "./phase3";

const DAY = 86_400_000;
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** A problem body like the real API's: status, title, stable code, and extra members. */
const issue = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) => HttpResponse.json({ status, title: detail, detail, code, ...extra }, { status });
const notFound = () => issue(404, "not_found", "We couldn’t find that. It may belong to another city or someone may have removed it.");
const invalid = (path: string, message: string) => issue(400, "validation_failed", message, { errors: [{ path, message }] });
const body = async <T>(request: Request): Promise<T | null> => {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
};

/** What the list sends: the row, without lines and payments. "Overdue" is worked out now, never stored. */
export function listItemOf(inv: InvoiceDetail, now = new Date()): Invoice {
  return {
    id: inv.id,
    number: inv.number,
    customerName: inv.customerName,
    cityId: inv.cityId,
    status: inv.status,
    isOverdue: isInvoiceOverdue(inv, now),
    currency: inv.currency,
    subtotalMinor: inv.subtotalMinor,
    discountMinor: inv.discountMinor,
    taxMinor: inv.taxMinor,
    totalMinor: inv.totalMinor,
    paidMinor: inv.paidMinor,
    amountDueMinor: Math.max(0, inv.totalMinor - inv.paidMinor),
    issuedAt: inv.issuedAt,
    dueAt: inv.dueAt,
    paidAt: inv.paidAt,
    jobReference: inv.jobReference,
    lastReminderAt: inv.lastReminderAt,
  };
}
/** The issuer's name for the printed copy: the settings value, or the long one in the hostile data set. */
const companyOf = () => (getDb().mode === "hostile" ? "Lumbayan Demo Cleaning and Maintenance Services of the Greater Santa Aurelia Metropolitan Area, Incorporated" : getDb().settings.companyName);
const detailOf = (inv: InvoiceDetail): InvoiceDetail => ({ ...inv, ...listItemOf(inv), companyName: companyOf() });

const NEXT_NUMBER = () => {
  const highest = getDb().invoices.reduce((max, i) => Math.max(max, Number.parseInt(i.number.replace(/\D/g, "").slice(0, 9), 10) || 0), 122);
  return `INV-${String(highest + 1).padStart(6, "0")}`;
};

type LineInput = { priceItemId?: unknown; qty?: unknown; description?: unknown; unitPriceMinor?: unknown };
type CreateBody = { jobId?: unknown; lines?: unknown; discountMinor?: unknown; discountReason?: unknown };

export const phase4Handlers = [
  http.get(
    "/api/v1/invoices",
    guarded(MANAGERS, (ctx, request) => {
      if (ctx.scenario === "empty") return HttpResponse.json({ items: [], total: 0 });
      const q = new URL(request.url).searchParams;
      const page = Math.max(1, Number(q.get("page") ?? 1) || 1);
      const pageSize = Math.min(100, Math.max(1, Number(q.get("pageSize") ?? 25) || 25));
      const status = q.get("status");
      const customerId = q.get("customerId");
      const jobId = q.get("jobId");
      const overdue = q.get("overdue");
      const search = (q.get("q") ?? "").trim();
      if (search.length > 100 || search.includes("\u0000")) return HttpResponse.json({ message: "Keep the search under 100 characters." }, { status: 400 });
      const needle = search.toLowerCase();
      const now = new Date();
      const rows = getDb()
        .invoices.filter(
          (i) =>
            inScope(ctx, i.cityId) &&
            (!status || i.status === status) &&
            (!customerId || i.customerId === customerId) &&
            (!jobId || i.jobId === jobId) &&
            (!needle || [i.number, i.customerName, i.jobReference ?? ""].some((t) => t.toLowerCase().includes(needle))) &&
            (overdue === null || isInvoiceOverdue(i, now) === (overdue === "true")),
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return HttpResponse.json({ items: rows.slice((page - 1) * pageSize, page * pageSize).map((i) => listItemOf(i, now)), total: rows.length });
    }),
  ),

  http.get(
    "/api/v1/invoices/:id",
    guarded(MANAGERS, (ctx, _request, params) => {
      const inv = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      return inv ? HttpResponse.json(detailOf(inv)) : notFound();
    }),
  ),

  http.post(
    "/api/v1/invoices",
    guarded(MANAGERS, async (ctx, request) => {
      const input = await body<CreateBody>(request);
      if (!input || typeof input.jobId !== "string") return invalid("jobId", "Choose the job to invoice.");
      const db = getDb();
      const job = db.jobs.find((j) => j.id === input.jobId && inScope(ctx, j.cityId));
      if (!job) return notFound();
      if (job.status !== "DONE" && job.status !== "PAID") return issue(409, "job_not_done", "Finish the job before invoicing it.");
      const existing = db.invoices.find((i) => i.jobId === job.id && i.status !== "VOID");
      if (existing) return issue(409, "job_has_invoice", "This job already has an invoice.", { invoiceId: existing.id, invoiceNumber: existing.number });

      const quote = getP3().quotes.find((q) => q.bookedJobId === job.id && q.status === "ACCEPTED");
      let lines: InvoiceDetail["lines"];
      let discountMinor = 0;
      let discountReason: string | null = null;
      let quoteId: string | null = null;
      const payments: InvoiceDetail["payments"] = [];
      const now = new Date().toISOString();
      const id = uid("inv");

      if (quote) {
        if (input.lines !== undefined || input.discountMinor !== undefined || input.discountReason !== undefined) {
          return issue(422, "invoice_lines_from_quote", "This job was booked from a quote, so the invoice copies the quote. Leave the lines out.");
        }
        // The snapshot: the quote's lines, discount and reason, copied as they are.
        lines = invoiceLinesFromQuote(quote.lines).map((l, i) => ({ id: `${id}-line-${i + 1}`, priceItemId: l.priceItemId, description: l.description, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.lineTotalMinor, sort: l.sort }));
        discountMinor = quote.discountMinor;
        discountReason = quote.discountReason ?? null;
        quoteId = quote.id;
        if (quote.acceptedAt && quote.depositMinor > 0) {
          payments.push({ id: `${id}-pay-1`, invoiceId: id, quoteId: quote.id, kind: "DEPOSIT", status: "SUCCEEDED", method: "CARD", currency: "PHP", amountMinor: quote.depositMinor, refundedMinor: 0, paidAt: quote.acceptedAt, createdAt: quote.acceptedAt });
        }
      } else {
        if (!Array.isArray(input.lines) || input.lines.length === 0) return issue(422, "job_has_no_quote", "This job was not booked from a quote, so add the lines to charge.");
        if (input.lines.length > INVOICE_MAX_LINES) return invalid("lines", `An invoice has at most ${INVOICE_MAX_LINES} lines.`);
        const catalogue: PriceListItem[] = db.services.flatMap((s) => priceItemsFor(s.id));
        lines = [];
        for (const [index, raw] of (input.lines as LineInput[]).entries()) {
          const qty = Number(raw.qty);
          if (!Number.isInteger(qty) || qty < 1 || qty > 999) return invalid("lines", "Each quantity is a whole number from 1 to 999.");
          let description: string;
          let unit: number;
          let priceItemId: string | null = null;
          if (typeof raw.priceItemId === "string") {
            const item = catalogue.find((p) => p.id === raw.priceItemId);
            if (!item) return issue(422, "unknown_price_item", "One of the prices is no longer on the list.");
            description = item.name;
            unit = item.unitPriceMinor;
            priceItemId = item.id;
          } else {
            description = typeof raw.description === "string" ? raw.description.trim() : "";
            unit = Number(raw.unitPriceMinor);
            if (!description || description.length > 200) return invalid("lines", "Give each line a description of up to 200 characters.");
            if (!Number.isInteger(unit) || unit < 0 || unit > 2_000_000_000) return issue(422, "amount_invalid", "That amount is not valid.");
          }
          lines.push({ id: `${id}-line-${index + 1}`, priceItemId, description, quantity: qty, unitPriceMinor: unit, lineTotalMinor: unit * qty, sort: index });
        }
        discountMinor = input.discountMinor === undefined ? 0 : Number(input.discountMinor);
        if (!Number.isInteger(discountMinor) || discountMinor < 0) return issue(422, "amount_invalid", "That discount is not valid.");
        const reasonText = typeof input.discountReason === "string" ? input.discountReason.trim() : "";
        if (input.discountReason !== undefined && (reasonText.length < 3 || reasonText.length > 500)) return invalid("discountReason", "Say why in 3 to 500 characters.");
        const reasonProblem = discountReasonProblem(discountMinor, reasonText);
        if (reasonProblem) return issue(422, reasonProblem, reasonProblem === "discount_reason_required" ? "A discount needs a reason." : "A reason needs a discount.");
        discountReason = discountMinor > 0 ? reasonText : null;
      }

      let totals;
      try {
        totals = computeInvoiceTotals({ lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor, payments });
      } catch {
        return issue(422, "amount_invalid", "These amounts are not valid. Check the prices and the discount.");
      }
      const summary = summaryOf(job);
      const invoice: InvoiceDetail = {
        id,
        number: NEXT_NUMBER(),
        customerName: summary.customerName,
        customerId: summary.customerId,
        cityId: job.cityId,
        status: "DRAFT",
        isOverdue: false,
        currency: "PHP",
        subtotalMinor: totals.subtotalMinor,
        discountMinor: totals.discountMinor,
        taxMinor: totals.taxMinor,
        totalMinor: totals.totalMinor,
        paidMinor: totals.paidMinor,
        amountDueMinor: totals.amountDueMinor,
        creditMinor: totals.creditMinor,
        vatRateBps: totals.vatRateBps,
        issuedAt: null,
        dueAt: null,
        paidAt: null,
        jobReference: job.reference,
        jobId: job.id,
        quoteId,
        lastReminderAt: null,
        discountReason,
        lines,
        payments,
        voidedAt: null,
        voidReason: null,
        createdAt: now,
      };
      db.invoices.unshift(invoice);
      save();
      return HttpResponse.json(detailOf(invoice), { status: 201 });
    }),
  ),

  http.post(
    "/api/v1/invoices/:id/send",
    guarded(MANAGERS, async (ctx, request, params) => {
      const inv = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!inv) return notFound();
      const input = (await body<{ dueInDays?: unknown }>(request)) ?? {};
      const days = input.dueInDays === undefined ? INVOICE_DEFAULT_DUE_DAYS : Number(input.dueInDays);
      if (!Number.isInteger(days) || days < 0 || days > INVOICE_MAX_DUE_DAYS) return invalid("dueInDays", `Choose 0 to ${INVOICE_MAX_DUE_DAYS} days.`);
      // Frozen from here on: only a draft can be sent, and the answer says what it is now.
      if (inv.status !== "DRAFT") return issue(409, "invoice_invalid_transition", "This invoice was already sent or voided.", { invoiceStatus: inv.status });
      const sentAt = Date.now();
      inv.issuedAt = new Date(sentAt).toISOString();
      inv.dueAt = new Date(sentAt + days * DAY).toISOString();
      inv.status = invoiceStatusAfterPayments("SENT", inv.totalMinor, inv.paidMinor);
      if (inv.status === "PAID") inv.paidAt = inv.issuedAt;
      save();
      return HttpResponse.json(detailOf(inv));
    }),
  ),

  http.post(
    "/api/v1/invoices/:id/void",
    guarded(MANAGERS, async (ctx, request, params) => {
      const inv = getDb().invoices.find((i) => i.id === params.id && inScope(ctx, i.cityId));
      if (!inv) return notFound();
      const input = await body<{ reason?: unknown }>(request);
      const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
      if (reason.length < INVOICE_VOID_REASON_MIN) return invalid("reason", `Say why in at least ${INVOICE_VOID_REASON_MIN} characters.`);
      if (reason.length > INVOICE_VOID_REASON_MAX) return invalid("reason", `Keep the reason under ${INVOICE_VOID_REASON_MAX} characters.`);
      if (inv.status === "VOID") return issue(409, "invoice_invalid_transition", "This invoice was already sent or voided.", { invoiceStatus: inv.status });
      if (inv.payments.some((p) => p.status === "PENDING" && p.method === "CARD")) return issue(409, "invoice_has_pending_payment", "A pay link is out. Cancel it before voiding.", { invoiceStatus: inv.status });
      if (inv.paidMinor > 0) return issue(409, "invoice_has_payments", "Money was received on this invoice. Refund it before voiding.", { invoiceStatus: inv.status });
      inv.status = "VOID";
      inv.voidedAt = new Date().toISOString();
      inv.voidReason = reason;
      save();
      return HttpResponse.json(detailOf(inv));
    }),
  ),
];
