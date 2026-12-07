import type { InvoiceStatus } from "./enums.js";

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
