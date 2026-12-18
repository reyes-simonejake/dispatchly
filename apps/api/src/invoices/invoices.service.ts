import { Injectable, Logger } from "@nestjs/common";
import {
  computeInvoiceTotals,
  type CreateInvoiceFromJobInput,
  discountReasonProblem,
  type InvoiceDetail,
  type Invoice,
  type InvoiceListQuery,
  INVOICE_MAX_PAYMENTS,
  type InvoiceLineDraft,
  type InvoiceTotals,
  type Paged,
  type SendInvoiceInput,
  VAT_RATE_BPS,
  type VoidInvoiceInput,
} from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import { canAccessCity, type Principal } from "../auth/principal.js";
import { escapeLike } from "../common/like.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { type PriceItemRow, resolveQuoteLines } from "../quotes/quote-policy.js";
import { carryQuoteDeposits } from "./carry-deposits.js";
import { type InvoiceDetailRow, toInvoice, toInvoiceDetail } from "./invoice-mapper.js";
import {
  canInvoiceJob,
  depositsToCarry,
  draftLinesFromResolved,
  dropMissingPriceItems,
  dueAtFrom,
  linesSourceProblem,
  QuoteSnapshotError,
  sendProblem,
  snapshotFromQuote,
  statusOnSend,
  voidProblem,
} from "./invoice-policy.js";

type Extra = Record<string, unknown>;
const problem = (status: number, title: string, code: string, detail: string, extra: Extra = {}) => new ProblemException({ type: "about:blank", title, status, detail, code, ...extra });
const conflict = (code: string, detail: string, extra: Extra = {}) => problem(409, "Conflict", code, detail, extra);
const unprocessable = (code: string, detail: string) => problem(422, "Unprocessable Content", code, detail);
/** The ONE answer for an invoice that does not exist, is in another city or another company: never say which. */
const notFound = () => problem(404, "Not Found", "not_found", "The invoice does not exist or you cannot access it.");
const jobNotFound = () => problem(404, "Not Found", "not_found", "The job does not exist or you cannot access it.");
const serverBug = () => problem(500, "Internal Server Error", "internal_error", "Something went wrong on our side.");

const DETAIL = {
  job_not_done: "An invoice can only be made once the job is done.",
  job_has_invoice: "This job already has an invoice. Open it, or void it first to make a new one.",
  invoice_lines_from_quote: "This job was booked from an accepted quote: the invoice copies the quote's lines and discount. Leave them out.",
  job_has_no_quote: "This job has no accepted quote to copy prices from. Add the lines to charge.",
  invoice_invalid_transition_send: "Only a draft invoice can be sent. This one has already been sent or voided.",
  invoice_invalid_transition_void: "This invoice is already void.",
  invoice_has_payments: "Money has been received on this invoice. Refund it before voiding.",
  invoice_has_pending_payment: "A payment on this invoice is still being processed. Wait until it goes through or fails, then void it.",
} as const;

/**
 * Pure. `q` on the invoice list: the invoice number, the customer's name or the job reference contains the text, ignoring case. The text is
 * escaped so `%`, `_` and `\` are literal, and travels as a bound parameter. It is AND-ed with the scope and the other filters by the caller,
 * so it can never widen what the caller may see (and RLS still applies to the customer and job it looks through).
 */
export function invoiceSearchWhere(q: string): Prisma.InvoiceWhereInput {
  const contains = escapeLike(q);
  return {
    OR: [
      { number: { contains, mode: "insensitive" } },
      { customer: { name: { contains, mode: "insensitive" } } },
      { job: { is: { reference: { contains, mode: "insensitive" } } } },
    ],
  };
}

const isUniqueViolation =(err: unknown): boolean => typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";

const PAYABLE_DEPOSIT_SELECT = { id: true, kind: true, status: true, invoiceId: true, amountMinor: true, refundedMinor: true } as const;

/** Lines, discount and VAT the new invoice will hold, with totals from computeInvoiceTotals (never from the client). */
interface Priced {
  lines: InvoiceLineDraft[];
  discountMinor: number;
  discountReason: string | null;
  vatRateBps: number;
  totals: InvoiceTotals;
  quoteId: string | null;
  depositIds: string[];
}

@Injectable()
export class InvoicesService {
  private readonly log = new Logger(InvoicesService.name);

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  /** Newest first, bounded page. City scope: RLS, and the API narrows a CITY_MANAGER to their own cities whatever `cityId` says. */
  async list(query: InvoiceListQuery, principal: Principal, now: Date = new Date()): Promise<Paged<Invoice>> {
    const and: Prisma.InvoiceWhereInput[] = [{ deletedAt: null }];
    if (principal.role !== "ADMIN") and.push({ cityId: { in: [...principal.cityIds] } });
    if (query.cityId) and.push({ cityId: query.cityId });
    if (query.status) and.push({ status: query.status });
    if (query.customerId) and.push({ customerId: query.customerId });
    if (query.jobId) and.push({ jobId: query.jobId });
    // Same rule as isInvoiceOverdue: SENT or PART_PAID (both owe money by the status CHECK) and past the due time. Served by invoices_overdue_city_idx.
    const overdue: Prisma.InvoiceWhereInput = { status: { in: ["SENT", "PART_PAID"] }, dueAt: { lt: now } };
    if (query.overdue === true) and.push(overdue);
    if (query.overdue === false) and.push({ NOT: overdue });
    if (query.q) and.push(invoiceSearchWhere(query.q));
    const where: Prisma.InvoiceWhereInput = { AND: and };
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.invoice.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { customer: { select: { name: true } }, job: { select: { reference: true } } },
      }),
      tx.invoice.count({ where }),
    ]);
    return { items: rows.map((r) => toInvoice(r, now)), total };
  }

  async get(id: string, principal: Principal, now: Date = new Date()): Promise<InvoiceDetail> {
    const row = await this.loadDetail(this.db.tx, id);
    if (!row || !canAccessCity(principal, row.cityId)) throw notFound();
    return toInvoiceDetail(row, now);
  }

  private loadDetail(tx: Tx, id: string): Promise<InvoiceDetailRow | null> {
    return tx.invoice.findFirst({
      where: { id, deletedAt: null },
      include: {
        customer: { select: { name: true } },
        job: { select: { reference: true } },
        company: { select: { name: true } },
        lines: { orderBy: { sort: "asc" } },
        payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: INVOICE_MAX_PAYMENTS },
      },
    });
  }

  /**
   * A DRAFT invoice from a DONE job, in the request's ONE transaction: the invoice (the database assigns its number), its lines, and any
   * deposit taken on the quote carried onto it. Totals come only from computeInvoiceTotals. The database proves at COMMIT that the subtotal
   * equals the lines and the paid amount equals the payments.
   */
  async create(input: CreateInvoiceFromJobInput, principal: Principal): Promise<InvoiceDetail> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({
      where: { id: input.jobId, deletedAt: null },
      select: {
        id: true, cityId: true, customerId: true, status: true, reference: true,
        booking: { select: { quote: { select: { id: true, status: true, deletedAt: true, lines: true, subtotalMinor: true, discountMinor: true, discountReason: true, taxMinor: true, totalMinor: true } } } },
      },
    });
    if (!job || !canAccessCity(principal, job.cityId)) throw jobNotFound();
    if (!canInvoiceJob(job.status)) throw conflict("job_not_done", DETAIL.job_not_done);
    const live = await tx.invoice.findFirst({ where: { jobId: job.id, status: { not: "VOID" } }, select: { id: true, number: true } });
    if (live) throw conflict("job_has_invoice", DETAIL.job_has_invoice, { invoiceId: live.id, invoiceNumber: live.number });

    const quote = job.booking?.quote && job.booking.quote.deletedAt === null ? job.booking.quote : null;
    const source = linesSourceProblem(quote !== null, input);
    if (source) throw unprocessable(source, DETAIL[source]);
    if (quote && quote.status !== "ACCEPTED") throw conflict("quote_not_accepted", "The job's quote was never accepted, so there is nothing to copy.");

    const priced = quote ? await this.priceFromQuote(tx, quote) : await this.priceFromInput(tx, input, job.cityId);

    const invoice = await tx.invoice.create({
      data: {
        companyId: principal.companyId,
        cityId: job.cityId,
        jobId: job.id,
        customerId: job.customerId,
        quoteId: priced.quoteId,
        status: "DRAFT",
        currency: "PHP",
        subtotalMinor: priced.totals.subtotalMinor,
        discountMinor: priced.discountMinor,
        discountReason: priced.discountReason,
        vatRateBps: priced.vatRateBps,
        taxMinor: priced.totals.taxMinor,
        totalMinor: priced.totals.totalMinor,
        paidMinor: 0, // app_carry_deposits sets it from the carried payments (it refuses an invoice that already shows money paid)
      },
      select: { id: true, number: true },
    }).catch((err: unknown) => {
      // A concurrent request made this job's invoice between our check and this insert (invoices_one_live_per_job). Prisma reports that
      // partial index with no target, and an id or number cannot collide (both generated), so any unique violation here is that race.
      if (isUniqueViolation(err)) throw conflict("job_has_invoice", DETAIL.job_has_invoice);
      throw err;
    });
    if (priced.lines.length > 0) {
      await tx.invoiceLine.createMany({
        data: priced.lines.map((l) => ({
          companyId: principal.companyId, cityId: job.cityId, invoiceId: invoice.id,
          priceItemId: l.priceItemId, description: l.description, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.lineTotalMinor, sort: l.sort,
        })),
      });
    }
    if (priced.depositIds.length > 0) await carryQuoteDeposits(tx, invoice.id, priced.totals.paidMinor);

    await this.audit.record({
      action: "CREATE",
      entity: "invoice",
      entityId: invoice.id,
      cityId: job.cityId,
      after: {
        number: invoice.number, status: "DRAFT", jobId: job.id, quoteId: priced.quoteId, lines: priced.lines.length,
        subtotalMinor: priced.totals.subtotalMinor, discountMinor: priced.discountMinor, taxMinor: priced.totals.taxMinor, totalMinor: priced.totals.totalMinor,
        paidMinor: priced.totals.paidMinor, deposits: priced.depositIds.length,
      },
    });
    return this.get(invoice.id, principal);
  }

  /** The accepted quote's snapshot plus its deposits. A corrupt quote is a logged 500 (ids only), never an invoice with a wrong number. */
  private async priceFromQuote(tx: Tx, quote: { id: string; lines: unknown; subtotalMinor: number; discountMinor: number; discountReason: string | null; taxMinor: number; totalMinor: number }): Promise<Priced> {
    const payments = await tx.payment.findMany({ where: { quoteId: quote.id, invoiceId: null, kind: "DEPOSIT" }, select: PAYABLE_DEPOSIT_SELECT, take: INVOICE_MAX_PAYMENTS });
    const deposits = depositsToCarry(payments);
    let snap;
    try {
      snap = snapshotFromQuote(quote, deposits);
    } catch (err) {
      if (err instanceof QuoteSnapshotError) {
        this.log.error({ msg: "quote cannot be copied onto an invoice", quoteId: quote.id, reason: err.message });
        throw serverBug();
      }
      throw err;
    }
    const ids = [...new Set(snap.lines.flatMap((l) => (l.priceItemId ? [l.priceItemId] : [])))];
    const existing = ids.length ? await tx.priceItem.findMany({ where: { id: { in: ids } }, select: { id: true } }) : [];
    return {
      lines: dropMissingPriceItems(snap.lines, new Set(existing.map((p) => p.id))),
      discountMinor: snap.discountMinor,
      discountReason: snap.discountReason,
      vatRateBps: snap.vatRateBps,
      totals: snap.totals,
      quoteId: quote.id,
      depositIds: deposits.map((d) => d.id),
    };
  }

  /** A job priced without a quote: price-list lines take today's list price (the client's number is never read), custom lines as typed. */
  private async priceFromInput(tx: Tx, input: CreateInvoiceFromJobInput, cityId: string): Promise<Priced> {
    const requested = input.lines ?? [];
    const ids = [...new Set(requested.flatMap((l) => ("priceItemId" in l ? [l.priceItemId] : [])))];
    const items = ids.length ? await tx.priceItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sizeLabel: true, unitPriceMinor: true, active: true, cityId: true } }) : [];
    const resolved = resolveQuoteLines(requested, new Map<string, PriceItemRow>(items.map((i) => [i.id, i])), cityId);
    if (!resolved.ok) {
      throw unprocessable(resolved.reason, resolved.reason === "unknown_price_item" ? "A price-list item is missing or no longer sold." : "A price-list item belongs to another city.");
    }
    const discountMinor = input.discountMinor ?? 0;
    const reasonCode = discountReasonProblem(discountMinor, input.discountReason);
    if (reasonCode) {
      throw unprocessable(reasonCode, reasonCode === "discount_reason_required" ? "Say why the discount was given, so the next person knows." : "A discount reason needs a discount. Remove the reason or add the discount.");
    }
    const lines = draftLinesFromResolved(resolved.lines);
    let totals: InvoiceTotals;
    try {
      totals = computeInvoiceTotals({ lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor, vatRateBps: VAT_RATE_BPS });
    } catch (err) {
      if (err instanceof RangeError) throw unprocessable("amount_invalid", "The discount is larger than the subtotal, or the total is too large.");
      throw err;
    }
    return { lines, discountMinor, discountReason: discountMinor > 0 ? (input.discountReason ?? null) : null, vatRateBps: VAT_RATE_BPS, totals, quoteId: null, depositIds: [] };
  }

  /** DRAFT -> SENT (or PART_PAID / PAID when a carried deposit covers it). The database stamps issuedAt; dueAt is issuedAt + dueInDays. */
  async send(id: string, input: SendInvoiceInput, principal: Principal): Promise<InvoiceDetail> {
    const tx = this.db.tx;
    const current = await tx.invoice.findFirst({ where: { id, deletedAt: null }, select: { id: true, status: true, cityId: true, totalMinor: true, paidMinor: true, number: true } });
    if (!current || !canAccessCity(principal, current.cityId)) throw notFound();
    if (sendProblem(current.status)) throw conflict("invoice_invalid_transition", DETAIL.invoice_invalid_transition_send, { invoiceStatus: current.status });
    // The transaction's own clock at the column's precision: exactly what invoices_guard stamps as issuedAt, so dueAt >= issuedAt holds even at 0 days.
    const clock = await tx.$queryRaw<Array<{ issuedAt: Date }>>`SELECT now()::timestamptz(3) AS "issuedAt"`;
    const issuedAt = clock[0]!.issuedAt;
    const dueAt = dueAtFrom(issuedAt, input.dueInDays);
    const next = statusOnSend(current.totalMinor, current.paidMinor);
    const moved = await tx.invoice.updateMany({ where: { id, status: "DRAFT" }, data: { status: next, dueAt } });
    if (moved.count === 0) throw conflict("invoice_invalid_transition", DETAIL.invoice_invalid_transition_send);
    await this.audit.record({
      action: "UPDATE", entity: "invoice", entityId: id, cityId: current.cityId,
      before: { status: "DRAFT" }, after: { status: next, number: current.number, issuedAt: issuedAt.toISOString(), dueAt: dueAt.toISOString() },
    });
    return this.get(id, principal);
  }

  /** DRAFT or SENT with nothing paid and no payment still PENDING -> VOID, with a reason. Final; the job can then be invoiced again. */
  async void(id: string, input: VoidInvoiceInput, principal: Principal): Promise<InvoiceDetail> {
    const tx = this.db.tx;
    const current = await tx.invoice.findFirst({ where: { id, deletedAt: null }, select: { id: true, status: true, cityId: true, paidMinor: true, number: true } });
    if (!current || !canAccessCity(principal, current.cityId)) throw notFound();
    const pending = current.status === "VOID" ? 0 : await tx.payment.count({ where: { invoiceId: id, status: "PENDING" } });
    const refused = voidProblem(current.status, current.paidMinor, pending);
    if (refused === "invoice_has_payments") throw conflict(refused, DETAIL.invoice_has_payments, { invoiceStatus: current.status });
    if (refused === "invoice_has_pending_payment") throw conflict(refused, DETAIL.invoice_has_pending_payment, { invoiceStatus: current.status });
    if (refused) throw conflict(refused, DETAIL.invoice_invalid_transition_void, { invoiceStatus: current.status });
    // The same conditions again in the write itself (no PENDING payment attached), so a payment attached between the check and the write
    // moves nothing. The database guard asked of the db role (handoff 2026-12-19) closes the last window under concurrency.
    const moved = await tx.invoice.updateMany({
      where: { id, status: { in: ["DRAFT", "SENT"] }, paidMinor: 0, payments: { none: { status: "PENDING" } } },
      data: { status: "VOID", voidReason: input.reason },
    });
    if (moved.count === 0) throw conflict("invoice_invalid_transition", "The invoice changed while it was being voided. Reload it and try again.");
    await this.audit.record({
      action: "UPDATE", entity: "invoice", entityId: id, cityId: current.cityId,
      before: { status: current.status }, after: { status: "VOID", number: current.number }, reason: input.reason,
    });
    return this.get(id, principal);
  }
}
