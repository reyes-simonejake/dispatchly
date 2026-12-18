import { z } from "zod";
import { IsoDate, IsoDateTime, MAX_PAGE, safeText, Uuid } from "./common.js";
import {
  InvoiceStatus,
  PaymentKind,
  PaymentMethod,
  PaymentStatus,
  RefundKind,
  RefundStatus,
  SelfBillingStatus,
} from "./enums.js";
import { computeTotals, CurrencyCode, lineTotalMinor, MAX_MONEY_MINOR, NonNegativeMoney, VAT_RATE_BPS, type Totals } from "./money.js";
import { Invoice, type QuoteLine } from "./entities.js";
import { DiscountReason, QuoteLineInput } from "./quotes.js";

/**
 * Invoices, payments and refunds (Phase 4). Owner: backend.
 *
 * THE RULES (SPEC §4.7, §4.8, §6 rules 3, 4, 8):
 *
 * 1. Snapshot. An invoice is generated from a DONE job. When the job's booking came from an ACCEPTED quote, the invoice COPIES that
 *    quote's lines, discount, discount reason and VAT: a snapshot, never re-read from the price list and never retyped. Only a job with
 *    no accepted quote takes lines from the caller (managers only). Quote and invoice totals therefore agree to the centavo, because
 *    both go through `computeTotals` (money.ts).
 * 2. Immutable once sent. While DRAFT nothing has been shown to the customer. From SENT on, lines, discount, VAT, totals, customer,
 *    city, job and number are frozen (a database trigger enforces it, like quotes_guard). Only payments, the paid amount, the status,
 *    reminders and the void fields change. A mistake is fixed by VOIDING and generating a new invoice, never by editing.
 * 3. Number. "INV-000123", sequential per company, assigned by the DATABASE on insert from company_counters (same as job references,
 *    same transaction, so a rolled-back insert does not burn a number). The API never sends or chooses one.
 * 4. Status is derived from money (see `invoiceStatusAfterPayments`): SENT (nothing paid), PART_PAID, PAID; DRAFT and VOID are only
 *    changed by a person. "Overdue" is never stored (`isInvoiceOverdue`).
 * 5. Paid = sum over SUCCEEDED (and REFUNDED) payments of amount minus refunded. PENDING and FAILED count for nothing.
 *    A deposit taken at quote acceptance is a payment of kind DEPOSIT and counts the same way once carried onto the invoice.
 * 6. Retention (working assumption, owner decision SEC-19 still open): invoices, lines, payments and refunds are legal records and are
 *    NEVER hard-deleted (no DELETE policy, a trigger refuses it). Erasing a customer anonymises the customer's personal fields
 *    (name becomes "Erased customer", contact details and addresses cleared) but keeps every invoice with its number, dates, lines,
 *    amounts, city and payments.
 * 7. Who sees what: ADMIN all cities, CITY_MANAGER own cities. STAFF sees no invoice or payment. SUBCONTRACTOR never sees a customer
 *    invoice, payment or any internal price; they see only their own self-billing invoices (Phase 4c, `SelfBillingInvoice`).
 */

/** Owner: backend. Most lines on one invoice (a quote has at most 30; room for a job priced without a quote). */
export const INVOICE_MAX_LINES = 40;
/** Owner: backend. Most payments listed on one invoice (bounds the response; a real invoice has a handful). */
export const INVOICE_MAX_PAYMENTS = 50;
/** Owner: backend. Days from sending to the due date unless the sender says otherwise; 0 = due on receipt. */
export const INVOICE_DEFAULT_DUE_DAYS = 7;
export const INVOICE_MAX_DUE_DAYS = 90;
/** Owner: backend. A void reason is 3 to 500 characters (spaces at the ends do not count). */
export const INVOICE_VOID_REASON_MIN = 3;
export const INVOICE_VOID_REASON_MAX = 500;
/** Owner: backend. What an erased (anonymised) customer's name becomes on invoices and lists (working assumption, SEC-19). */
export const ERASED_CUSTOMER_NAME = "Erased customer";

// ───────────────────────────── pure money rules ─────────────────────────────

/** One payment as the totals function sees it. `refundedMinor` = the sum of its SUCCEEDED refunds (and chargebacks). */
export interface InvoicePaymentInput {
  status: PaymentStatus;
  amountMinor: number;
  refundedMinor?: number;
}

export interface InvoiceTotals extends Totals {
  /** The VAT rate used, in basis points (stored on the invoice as a snapshot). */
  vatRateBps: number;
  /** What was received and kept: sum of (amount - refunded) over SUCCEEDED and REFUNDED payments. */
  paidMinor: number;
  /** What the customer still owes: max(0, total - paid). Never negative. */
  amountDueMinor: number;
  /** What was paid on top of the total (to give back or flag in reconciliation): max(0, paid - total). Never negative. */
  creditMinor: number;
}

function assertMinor(name: string, value: number, min: number): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} must be a whole number of minor units, got ${value}`);
  if (value < min || value > MAX_MONEY_MINOR) throw new RangeError(`${name} must be between ${min} and ${MAX_MONEY_MINOR}, got ${value}`);
}

/**
 * Owner: backend. Pure. What one payment adds to "paid": amount minus refunded for SUCCEEDED and REFUNDED, 0 for PENDING and FAILED.
 * Throws RangeError on a value the database would refuse (fraction, amount below 1, refunded above amount, REFUNDED not exactly fully
 * refunded, a PENDING or FAILED payment with a refund): the same rules as the payments CHECKs asked of the db role.
 */
export function paymentNetMinor(p: InvoicePaymentInput): number {
  const refunded = p.refundedMinor ?? 0;
  assertMinor("amountMinor", p.amountMinor, 1);
  assertMinor("refundedMinor", refunded, 0);
  if (refunded > p.amountMinor) throw new RangeError("refundedMinor cannot exceed amountMinor");
  if ((p.status === "REFUNDED") !== (refunded === p.amountMinor)) throw new RangeError("a payment is REFUNDED exactly when it is refunded in full");
  if ((p.status === "PENDING" || p.status === "FAILED") && refunded !== 0) throw new RangeError("only a received payment can be refunded");
  if (p.status !== "SUCCEEDED" && p.status !== "REFUNDED") return 0;
  return p.amountMinor - refunded;
}

/**
 * Owner: backend. THE invoice totals function (SPEC §6 rule 4), used by the API, the UI and the tests. Pure, integers only.
 *
 *   subtotal  = Σ (quantity × unit price)                                    (prices are VAT-exclusive)
 *   tax       = VAT on (subtotal − discount), rounded HALF AWAY FROM ZERO, ONCE PER INVOICE (not per line)
 *   total     = subtotal + tax − discount                                     (= DB CHECK invoices_total_matches)
 *   paid      = Σ paymentNetMinor(payment)                                    (deposits and part payments alike)
 *   amountDue = max(0, total − paid);  credit = max(0, paid − total)          (so amountDue − credit = total − paid)
 *
 * Subtotal, tax and total come from `computeTotals`, the same function behind `computeQuoteMoney`, so an invoice copied from a quote
 * has exactly the quote's totals. Same rounding rule as the quote: per invoice, half away from zero.
 *
 * Throws RangeError (never returns a wrong number) when: more than INVOICE_MAX_LINES lines; a quantity below 1 or a fraction; a negative
 * or fractional price; a discount above the subtotal (a total is never negative); any amount, the subtotal, the total or the paid sum above
 * MAX_MONEY_MINOR (the Postgres integer column); a payment the database would refuse (see `paymentNetMinor`).
 */
export function computeInvoiceTotals(input: {
  lines: readonly { quantity: number; unitPriceMinor: number }[];
  discountMinor?: number;
  vatRateBps?: number;
  payments?: readonly InvoicePaymentInput[];
}): InvoiceTotals {
  if (input.lines.length > INVOICE_MAX_LINES) throw new RangeError(`an invoice has at most ${INVOICE_MAX_LINES} lines`);
  const payments = input.payments ?? [];
  if (payments.length > INVOICE_MAX_PAYMENTS) throw new RangeError(`an invoice has at most ${INVOICE_MAX_PAYMENTS} payments`);
  const vatRateBps = input.vatRateBps ?? VAT_RATE_BPS;

  const totals = computeTotals({ lines: input.lines, discountMinor: input.discountMinor ?? 0, vatRateBps });

  let paidMinor = 0;
  for (const p of payments) {
    paidMinor += paymentNetMinor(p);
    if (paidMinor > MAX_MONEY_MINOR) throw new RangeError("paid amount exceeds the maximum amount");
  }
  return { ...totals, vatRateBps, paidMinor, ...invoiceAmountDue(totals.totalMinor, paidMinor) };
}

/**
 * Owner: backend. Pure. THE split of total and paid into what is still owed and what was paid on top; `computeInvoiceTotals` uses it.
 * The invoice LIST uses it directly on the stored `totalMinor` and `paidMinor` (the database proves at COMMIT that the total matches the
 * lines and the paid amount matches the payments), so a list of N invoices costs no extra query for lines or payments.
 *   amountDue = max(0, total − paid);  credit = max(0, paid − total). Throws RangeError on a fraction, a negative or an amount above MAX_MONEY_MINOR.
 */
export function invoiceAmountDue(totalMinor: number, paidMinor: number): { amountDueMinor: number; creditMinor: number } {
  assertMinor("totalMinor", totalMinor, 0);
  assertMinor("paidMinor", paidMinor, 0);
  const diff = totalMinor - paidMinor;
  return { amountDueMinor: diff > 0 ? diff : 0, creditMinor: diff < 0 ? -diff : 0 };
}

/**
 * Owner: backend. Pure. The status an invoice moves to after its paid amount changes (a payment, a refund, a chargeback, or sending
 * an invoice that already carries a deposit). DRAFT and VOID never change here: a person moves those.
 *   paid >= total -> PAID (a zero total is PAID as soon as it is sent);  paid = 0 -> SENT;  otherwise PART_PAID.
 * Mirrors the CHECKs asked of the database (see handoff), so a refund on a PAID invoice brings it back to PART_PAID or SENT.
 */
export function invoiceStatusAfterPayments(status: InvoiceStatus, totalMinor: number, paidMinor: number): InvoiceStatus {
  assertMinor("totalMinor", totalMinor, 0);
  assertMinor("paidMinor", paidMinor, 0);
  if (status === "DRAFT" || status === "VOID") return status;
  if (paidMinor >= totalMinor) return "PAID";
  if (paidMinor === 0) return "SENT";
  return "PART_PAID";
}

/** Owner: backend. A line as stored on a new invoice (before it has an id). */
export interface InvoiceLineDraft {
  priceItemId: string | null;
  description: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  sort: number;
}

/**
 * Owner: backend. Pure. The snapshot: copies an accepted quote's lines onto a new invoice, in order. Throws RangeError when a stored
 * quote line does not add up (qty × unit price ≠ its total) or there are too many lines, so a corrupt quote can never become an invoice.
 */
export function invoiceLinesFromQuote(lines: readonly QuoteLine[]): InvoiceLineDraft[] {
  if (lines.length > INVOICE_MAX_LINES) throw new RangeError(`an invoice has at most ${INVOICE_MAX_LINES} lines`);
  return lines.map((l, sort) => {
    if (lineTotalMinor(l.qty, l.unitPriceMinor) !== l.totalMinor) throw new RangeError(`quote line ${sort + 1} does not add up`);
    return {
      priceItemId: l.priceItemId,
      description: l.description,
      quantity: l.qty,
      unitPriceMinor: l.unitPriceMinor,
      lineTotalMinor: l.totalMinor,
      sort,
    };
  });
}

/**
 * Owner: backend. Whether an invoice is overdue: it was sent (SENT or PART_PAID), still owes money, and its due time
 * has passed. Pure so the API (Invoice.isOverdue) and any UI badge agree. `now` is injected for testability.
 */
export function isInvoiceOverdue(
  invoice: { status: InvoiceStatus; dueAt: Date | string | null; totalMinor: number; paidMinor: number },
  now: Date,
): boolean {
  if (invoice.status !== "SENT" && invoice.status !== "PART_PAID") return false;
  if (invoice.dueAt === null) return false;
  if (invoice.paidMinor >= invoice.totalMinor) return false;
  const due = typeof invoice.dueAt === "string" ? new Date(invoice.dueAt) : invoice.dueAt;
  return due.getTime() < now.getTime();
}

// ───────────────────────────── responses ─────────────────────────────

/** Owner: backend. One invoice line (a copy of a quote line, or typed by a manager for a job without a quote). */
export const InvoiceLine = z.object({
  id: Uuid,
  /** The price-list item the line was priced from, kept for reports only; the price itself is the snapshot below. */
  priceItemId: Uuid.nullable(),
  description: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(999),
  unitPriceMinor: NonNegativeMoney,
  /** = quantity × unitPriceMinor (DB CHECK invoice_lines_total_matches). */
  lineTotalMinor: NonNegativeMoney,
  sort: z.number().int().min(0),
});
export type InvoiceLine = z.infer<typeof InvoiceLine>;

/**
 * Owner: backend. A payment as ADMIN and CITY_MANAGER see it (never STAFF or SUBCONTRACTOR). No card data, ever: Stripe holds it and only
 * its object id is stored (not returned). A DEPOSIT may exist before the invoice (`invoiceId` null, `quoteId` set).
 */
export const Payment = z.object({
  id: Uuid,
  invoiceId: Uuid.nullable(),
  quoteId: Uuid.nullable(),
  kind: PaymentKind,
  status: PaymentStatus,
  method: PaymentMethod,
  currency: CurrencyCode,
  amountMinor: NonNegativeMoney.min(1),
  /** Sum of SUCCEEDED refunds and chargebacks on this payment, at most `amountMinor`. */
  refundedMinor: NonNegativeMoney,
  paidAt: IsoDateTime.nullable(),
  createdAt: IsoDateTime,
});
export type Payment = z.infer<typeof Payment>;

/** Owner: backend. Phase 4b (types now, endpoints in 4b). A refund or chargeback against one payment. */
export const Refund = z.object({
  id: Uuid,
  paymentId: Uuid,
  kind: RefundKind,
  status: RefundStatus,
  amountMinor: NonNegativeMoney.min(1),
  reason: z.string().nullable(),
  createdAt: IsoDateTime,
  succeededAt: IsoDateTime.nullable(),
});
export type Refund = z.infer<typeof Refund>;

/**
 * Owner: backend. `GET /invoices/:id`: the list item (`Invoice`, unchanged) plus what the detail and the printable preview need.
 * `amountDueMinor` and `creditMinor` come from `computeInvoiceTotals`. `customerName` is ERASED_CUSTOMER_NAME after an erasure.
 */
export const InvoiceDetail = Invoice.extend({
  customerId: Uuid,
  jobId: Uuid.nullable(),
  /** The accepted quote the lines were copied from; null for a job priced without a quote. */
  quoteId: Uuid.nullable(),
  vatRateBps: z.number().int().min(0).max(10_000),
  /** Copied from the quote with the discount; null without a discount. Staff-only, never on a customer-facing page. */
  discountReason: z.string().nullable(),
  /** From computeInvoiceTotals over the stored lines and payments (always equal to the list's value for the same invoice). */
  amountDueMinor: NonNegativeMoney,
  creditMinor: NonNegativeMoney,
  /**
   * The company's display name for the printed copy (the issuer). Nothing else about the company is returned. The API ALWAYS sends it;
   * optional in the schema only so client-side builders written before it keep compiling (required in a later, announced change).
   */
  companyName: z.string().optional(),
  lines: z.array(InvoiceLine).max(INVOICE_MAX_LINES),
  payments: z.array(Payment).max(INVOICE_MAX_PAYMENTS),
  voidedAt: IsoDateTime.nullable(),
  voidReason: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type InvoiceDetail = z.infer<typeof InvoiceDetail>;

// ───────────────────────────── inputs ─────────────────────────────

/**
 * Owner: backend. `POST /invoices` (ADMIN, CITY_MANAGER of the job's city): generate a DRAFT invoice from a DONE job.
 * With an accepted quote the server copies it and `lines`/`discountMinor`/`discountReason` must be left out (422
 * `invoice_lines_from_quote`). Without one, `lines` are required (422 `job_has_no_quote`) and priced like a quote (price-list items are
 * read by the server, custom lines need a manager). 409 `job_not_done`, 409 `job_has_invoice`.
 */
export const CreateInvoiceFromJobInput = z
  .strictObject({
    jobId: Uuid,
    lines: z.array(QuoteLineInput).min(1, "Add at least one line.").max(INVOICE_MAX_LINES).optional(),
    discountMinor: NonNegativeMoney.optional(),
    discountReason: DiscountReason.optional(),
  })
  .refine((v) => v.lines !== undefined || (v.discountMinor === undefined && v.discountReason === undefined), {
    message: "A discount goes with lines: an invoice copied from a quote keeps the quote's discount.",
    path: ["discountMinor"],
  });
export type CreateInvoiceFromJobInput = z.infer<typeof CreateInvoiceFromJobInput>;

/** Owner: backend. `POST /invoices/:id/send`: DRAFT -> SENT (or PART_PAID / PAID when a deposit already covers it). Sets issuedAt and dueAt. */
export const SendInvoiceInput = z.strictObject({
  dueInDays: z.number().int().min(0).max(INVOICE_MAX_DUE_DAYS).default(INVOICE_DEFAULT_DUE_DAYS),
});
export type SendInvoiceInput = z.infer<typeof SendInvoiceInput>;

/** Owner: backend. `POST /invoices/:id/void`: DRAFT or SENT with nothing paid -> VOID (409 `invoice_has_payments` otherwise). Final. */
export const VoidInvoiceInput = z.strictObject({
  reason: safeText().pipe(
    z
      .string()
      .trim()
      .min(INVOICE_VOID_REASON_MIN, "Say why in at least 3 characters.")
      .max(INVOICE_VOID_REASON_MAX, "Keep the reason under 500 characters."),
  ),
});
export type VoidInvoiceInput = z.infer<typeof VoidInvoiceInput>;

/** Owner: backend. Longest invoice search the API accepts (after trimming). Longer is 400, never cut silently. */
export const INVOICE_SEARCH_MAX = 100;

/**
 * Owner: backend. `GET /invoices?q=`: matches the invoice number, the customer's name or the job reference, ignoring case, anywhere in the
 * text. Every character is literal (`%`, `_` and `\` are not wildcards). Spaces at the ends are ignored; an empty or all-space `q` is the
 * same as no `q`. NUL or more than INVOICE_SEARCH_MAX characters is 400.
 */
export const InvoiceSearch = safeText()
  .max(INVOICE_SEARCH_MAX * 2, `Keep the search under ${INVOICE_SEARCH_MAX} characters.`)
  .pipe(z.string().trim().max(INVOICE_SEARCH_MAX, `Keep the search under ${INVOICE_SEARCH_MAX} characters.`))
  .transform((v) => (v === "" ? undefined : v));

/** Owner: backend. `GET /invoices`. City-scoped by the server whatever `cityId` says. `overdue=true` = sent, unpaid, past due. `q` combines with every other filter. */
export const InvoiceListQuery = z.object({
  q: InvoiceSearch.optional(),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: InvoiceStatus.optional(),
  cityId: Uuid.optional(),
  customerId: Uuid.optional(),
  jobId: Uuid.optional(),
  overdue: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
});
export type InvoiceListQuery = z.infer<typeof InvoiceListQuery>;

/**
 * Owner: backend. Phase 4b. `POST /invoices/:id/payments` (ADMIN): record money received outside Stripe. Cards go through Stripe only, so
 * CARD is refused here. Send an `Idempotency-Key` header: a retried request with the same key records nothing twice.
 */
export const RecordPaymentInput = z.strictObject({
  amountMinor: NonNegativeMoney.min(1, "Enter an amount above zero."),
  method: z.enum(["BANK_TRANSFER", "CASH", "OTHER"]),
  receivedAt: IsoDateTime,
  /** Bank reference or receipt number. */
  reference: safeText().pipe(z.string().trim().max(100, "Keep the reference under 100 characters.")).optional(),
});
export type RecordPaymentInput = z.infer<typeof RecordPaymentInput>;

/** Owner: backend. Phase 4b. `POST /payments/:id/refunds` (ADMIN). 422 `refund_exceeds_payment` above what is left. */
export const CreateRefundInput = z.strictObject({
  amountMinor: NonNegativeMoney.min(1, "Enter an amount above zero."),
  reason: safeText().pipe(z.string().trim().min(3, "Say why in at least 3 characters.").max(500, "Keep the reason under 500 characters.")),
});
export type CreateRefundInput = z.infer<typeof CreateRefundInput>;

// ───────────────────────────── Phase 4c (types only) ─────────────────────────────

/**
 * Owner: backend. Phase 4c, types only (no table yet). One job on a self-billing invoice: what the SUBCONTRACTOR earned for it.
 * Strict: there is no field for the customer price, the invoice total or any other crew, and serialising an object that carries one FAILS.
 */
export const SelfBillingLine = z.strictObject({
  jobId: Uuid,
  jobReference: z.string(),
  completedAt: IsoDateTime,
  description: z.string().max(200),
  payoutMinor: NonNegativeMoney,
});
export type SelfBillingLine = z.infer<typeof SelfBillingLine>;

/**
 * Owner: backend. Phase 4c, types only. The invoice the company issues on behalf of a subcontractor for one pay run. The ONLY invoice a
 * SUBCONTRACTOR can read, and only their own (`payeeId` = the user). Strict for the same reason as `CrewJob`.
 */
export const SelfBillingInvoice = z.strictObject({
  id: Uuid,
  number: z.string(),
  payeeId: Uuid,
  payRunId: Uuid,
  cityId: Uuid,
  status: SelfBillingStatus,
  currency: CurrencyCode,
  periodStart: IsoDate,
  periodEnd: IsoDate,
  lines: z.array(SelfBillingLine).max(500),
  totalPayoutMinor: NonNegativeMoney,
  issuedAt: IsoDateTime.nullable(),
  paidAt: IsoDateTime.nullable(),
});
export type SelfBillingInvoice = z.infer<typeof SelfBillingInvoice>;
