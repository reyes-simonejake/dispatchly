import {
  computeInvoiceTotals,
  type InvoiceLineDraft,
  invoiceLinesFromQuote,
  invoiceStatusAfterPayments,
  type InvoiceStatus,
  type InvoiceTotals,
  type JobStatus,
  type PaymentKind,
  type PaymentStatus,
  QuoteLine,
  VAT_RATE_BPS,
} from "@dispatchly/shared";
import { z } from "zod";

/**
 * Pure invoice rules for the API (SPEC §4.7, §6 rules 3 and 4). The money itself comes from `computeInvoiceTotals` in the shared package;
 * these functions only decide WHICH lines, WHICH payments and WHICH status moves are allowed. Each mirrors a database rule (invoices_guard,
 * invoices_status_money, invoices_one_live_per_job) so the API answers with a clear code before the database has to refuse.
 */

/** An invoice is made from a finished job only. PAID is allowed too (a job can only be PAID after a payment, rule 3). */
export function canInvoiceJob(status: JobStatus): boolean {
  return status === "DONE" || status === "PAID";
}

/**
 * Where the lines come from. A job whose booking came from an accepted quote COPIES that quote (lines, discount, reason): sending lines or a
 * discount for it is refused. A job without a quote needs lines from the caller.
 */
export function linesSourceProblem(hasQuote: boolean, input: { lines?: readonly unknown[]; discountMinor?: number; discountReason?: string }): "invoice_lines_from_quote" | "job_has_no_quote" | null {
  if (hasQuote) return input.lines !== undefined || input.discountMinor !== undefined || input.discountReason !== undefined ? "invoice_lines_from_quote" : null;
  return input.lines === undefined ? "job_has_no_quote" : null;
}

/** Only a DRAFT is sent. A second send (or sending a VOID) is a 409, never a silent success that could move the due date. */
export function sendProblem(status: InvoiceStatus): "invoice_invalid_transition" | null {
  return status === "DRAFT" ? null : "invoice_invalid_transition";
}

/**
 * Voiding needs nothing paid (DB CHECK invoices_status_money: VOID has paid 0). PART_PAID, PAID, or a DRAFT carrying a deposit must be
 * refunded first (4b); VOID is final. A PENDING payment attached to the invoice (a card deposit still processing) also blocks it: if it
 * later succeeds, the webhook must raise paidMinor, which a VOID invoice can never hold, so the money would be stuck.
 */
export type VoidProblem = "invoice_has_payments" | "invoice_has_pending_payment" | "invoice_invalid_transition";
export function voidProblem(status: InvoiceStatus, paidMinor: number, pendingPayments = 0): VoidProblem | null {
  if (status === "VOID") return "invoice_invalid_transition";
  if (paidMinor > 0 || status === "PART_PAID" || status === "PAID") return "invoice_has_payments";
  if (pendingPayments > 0) return "invoice_has_pending_payment";
  return null;
}

/** The status a DRAFT moves to when it is sent: SENT, or PART_PAID / PAID when a carried deposit already covers part or all of it. */
export function statusOnSend(totalMinor: number, paidMinor: number): InvoiceStatus {
  return invoiceStatusAfterPayments("SENT", totalMinor, paidMinor);
}

/** Due date: `days` whole days after the issue time (0 = due on receipt, the same instant). */
export function dueAtFrom(issuedAt: Date, days: number): Date {
  return new Date(issuedAt.getTime() + days * 86_400_000);
}

export interface DepositRow {
  id: string;
  kind: PaymentKind;
  status: PaymentStatus;
  invoiceId: string | null;
  amountMinor: number;
  refundedMinor: number;
}

/**
 * Deposits taken on the quote that a new invoice carries: kind DEPOSIT, not yet on an invoice, not FAILED. A PENDING deposit is carried
 * too (it counts for nothing until it succeeds, see paymentNetMinor), so a later success lands on the right invoice instead of nowhere.
 */
export function depositsToCarry<T extends DepositRow>(payments: readonly T[]): T[] {
  return payments.filter((p) => p.kind === "DEPOSIT" && p.invoiceId === null && p.status !== "FAILED");
}

/** A stored quote that cannot become an invoice (lines unreadable or not adding up). Always a server-side data problem, never the caller's. */
export class QuoteSnapshotError extends Error {
  constructor(reason: string) {
    super(`quote snapshot refused: ${reason}`);
    this.name = "QuoteSnapshotError";
  }
}

export interface StoredQuoteMoney {
  lines: unknown;
  subtotalMinor: number;
  discountMinor: number;
  discountReason: string | null;
  taxMinor: number;
  totalMinor: number;
}

export interface InvoiceSnapshot {
  lines: InvoiceLineDraft[];
  discountMinor: number;
  discountReason: string | null;
  vatRateBps: number;
  totals: InvoiceTotals;
}

const StoredLines = z.array(QuoteLine);

/**
 * The snapshot of an accepted quote: its lines in order, its discount and reason, VAT at the quote rate, and totals from
 * computeInvoiceTotals. STRICT where the quote mapper is lenient: one unreadable line, a line that does not add up, or totals that differ
 * from the stored quote by a single centavo throws QuoteSnapshotError (a 500 with no detail), so a wrong number never reaches an invoice.
 */
export function snapshotFromQuote(quote: StoredQuoteMoney, deposits: ReadonlyArray<Pick<DepositRow, "status" | "amountMinor" | "refundedMinor">> = []): InvoiceSnapshot {
  const parsed = StoredLines.safeParse(quote.lines);
  if (!parsed.success) throw new QuoteSnapshotError("lines are not readable");
  let lines: InvoiceLineDraft[];
  try {
    lines = invoiceLinesFromQuote(parsed.data);
  } catch (err) {
    throw new QuoteSnapshotError(err instanceof Error ? err.message : "lines refused");
  }
  const discountReason = quote.discountMinor > 0 ? quote.discountReason : null;
  const totals = totalsOf(lines, quote.discountMinor, VAT_RATE_BPS, deposits);
  if (totals.subtotalMinor !== quote.subtotalMinor || totals.taxMinor !== quote.taxMinor || totals.totalMinor !== quote.totalMinor) {
    throw new QuoteSnapshotError("totals differ from the stored quote");
  }
  if (quote.discountMinor > 0 && !discountReason) throw new QuoteSnapshotError("discount without a reason");
  return { lines, discountMinor: quote.discountMinor, discountReason, vatRateBps: VAT_RATE_BPS, totals };
}

function totalsOf(lines: readonly InvoiceLineDraft[], discountMinor: number, vatRateBps: number, payments: ReadonlyArray<Pick<DepositRow, "status" | "amountMinor" | "refundedMinor">>): InvoiceTotals {
  try {
    return computeInvoiceTotals({ lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor, vatRateBps, payments });
  } catch (err) {
    throw new QuoteSnapshotError(err instanceof Error ? err.message : "totals refused");
  }
}

/** Lines typed by a manager for a job without a quote, as stored (sort = order given). */
export function draftLinesFromResolved(lines: ReadonlyArray<{ priceItemId: string | null; description: string; qty: number; unitPriceMinor: number; totalMinor: number }>): InvoiceLineDraft[] {
  return lines.map((l, sort) => ({ priceItemId: l.priceItemId, description: l.description, quantity: l.qty, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.totalMinor, sort }));
}

/** A price item that no longer exists cannot be referenced (FK): the line keeps its snapshot and loses only the report link. */
export function dropMissingPriceItems(lines: readonly InvoiceLineDraft[], existing: ReadonlySet<string>): InvoiceLineDraft[] {
  return lines.map((l) => (l.priceItemId !== null && !existing.has(l.priceItemId) ? { ...l, priceItemId: null } : l));
}
