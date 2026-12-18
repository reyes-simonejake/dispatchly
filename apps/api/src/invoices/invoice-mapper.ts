import { computeInvoiceTotals, type Invoice, invoiceAmountDue, type InvoiceDetail, type InvoiceLine, isInvoiceOverdue, type Payment } from "@dispatchly/shared";
import type { Invoice as InvoiceRow, InvoiceLine as InvoiceLineRow, Payment as PaymentRow } from "@prisma/client";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** What the list needs beside the invoice row: the customer's name (already "Erased customer" after an erasure) and the job reference. */
export interface InvoiceListRow extends InvoiceRow {
  customer: { name: string } | null;
  job: { reference: string } | null;
}

export interface InvoiceDetailRow extends InvoiceListRow {
  lines: InvoiceLineRow[];
  payments: PaymentRow[];
  /** The issuer's display name for the printed copy; nothing else of the company row is read. */
  company: { name: string };
}

/**
 * Pure. The list item. `isOverdue` is derived (never stored) by the shared rule, with `now` injected. `amountDueMinor` is the shared split
 * over the stored total and paid amount (both proved by the database at COMMIT), so the list reads no lines or payments.
 */
export function toInvoice(row: InvoiceListRow, now: Date): Invoice {
  return {
    id: row.id,
    number: row.number,
    customerName: row.customer?.name ?? "Customer",
    cityId: row.cityId,
    status: row.status,
    isOverdue: isInvoiceOverdue(row, now),
    currency: "PHP",
    subtotalMinor: row.subtotalMinor,
    discountMinor: row.discountMinor,
    taxMinor: row.taxMinor,
    totalMinor: row.totalMinor,
    paidMinor: row.paidMinor,
    issuedAt: iso(row.issuedAt),
    dueAt: iso(row.dueAt),
    paidAt: iso(row.paidAt),
    jobReference: row.job?.reference || null,
    lastReminderAt: iso(row.lastReminderAt),
    amountDueMinor: invoiceAmountDue(row.totalMinor, row.paidMinor).amountDueMinor,
  };
}

/** Pure. One payment for managers. No provider reference or event id is ever returned. */
export function toPayment(p: PaymentRow): Payment {
  return {
    id: p.id,
    invoiceId: p.invoiceId,
    quoteId: p.quoteId,
    kind: p.kind,
    status: p.status,
    method: p.method,
    currency: "PHP",
    amountMinor: p.amountMinor,
    refundedMinor: p.refundedMinor,
    paidAt: iso(p.paidAt),
    createdAt: p.createdAt.toISOString(),
  };
}

export function toInvoiceLine(l: InvoiceLineRow): InvoiceLine {
  return { id: l.id, priceItemId: l.priceItemId, description: l.description, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.lineTotalMinor, sort: l.sort };
}

/**
 * Pure. The detail and printable preview. `amountDueMinor` and `creditMinor` come from computeInvoiceTotals over the stored lines and
 * payments (the same function that priced it), never from a subtraction here.
 */
export function toInvoiceDetail(row: InvoiceDetailRow, now: Date): InvoiceDetail {
  const lines = [...row.lines].sort((a, b) => a.sort - b.sort);
  const totals = computeInvoiceTotals({
    lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })),
    discountMinor: row.discountMinor,
    vatRateBps: row.vatRateBps,
    payments: row.payments.map((p) => ({ status: p.status, amountMinor: p.amountMinor, refundedMinor: p.refundedMinor })),
  });
  return {
    ...toInvoice(row, now),
    customerId: row.customerId,
    jobId: row.jobId,
    quoteId: row.quoteId,
    vatRateBps: row.vatRateBps,
    discountReason: row.discountReason,
    amountDueMinor: totals.amountDueMinor,
    creditMinor: totals.creditMinor,
    companyName: row.company.name,
    lines: lines.map(toInvoiceLine),
    payments: row.payments.map(toPayment),
    voidedAt: iso(row.voidedAt),
    voidReason: row.voidReason,
    createdAt: row.createdAt.toISOString(),
  };
}
