import { ApiError } from "@/api/client";

/**
 * What went wrong with an invoice, in plain words. Branches on the API's stable `code`, never on its text.
 * Unknown problems keep the server's own sentence.
 */
const BY_CODE: Record<string, string> = {
  job_not_done: "Finish the job before invoicing it.",
  job_has_invoice: "This job already has an invoice.",
  job_has_no_quote: "This job was not booked from a quote, so add the lines to charge.",
  invoice_lines_from_quote: "This job was booked from a quote, so the invoice copies the quote. Nothing to type.",
  invoice_invalid_transition: "This invoice was already sent or voided. We’ve reloaded it.",
  invoice_has_payments: "Money was received on this invoice. Refund it before voiding.",
  invoice_has_pending_payment: "A pay link is out on this invoice. Cancel it before voiding.",
  invoice_frozen: "A sent invoice can’t be changed. Void it and make a new one.",
  discount_reason_required: "A discount needs a reason. Say why, so the next person knows.",
  discount_reason_without_discount: "A reason only goes with a discount. Clear it or add the discount.",
  amount_invalid: "One of the amounts isn’t valid. Check the prices and the discount.",
  unknown_price_item: "One of the prices is no longer on the list. Pick it again.",
  price_item_other_city: "One of the prices belongs to another city. Pick it again.",
  not_found: "We couldn’t find that. It may belong to another city or someone may have removed it.",
};

export const invoiceProblem = (e: unknown): string => {
  if (e instanceof ApiError && e.code && BY_CODE[e.code]) return BY_CODE[e.code] as string;
  return e instanceof Error ? e.message : "Something went wrong. Try again.";
};

/** The id and number the API sends with a 409 `job_has_invoice`, so the screen can offer "Open INV-000123". */
export function existingInvoiceOf(e: unknown): { id: string; number: string } | null {
  if (!(e instanceof ApiError) || e.code !== "job_has_invoice") return null;
  const { invoiceId, invoiceNumber } = e.extra;
  return typeof invoiceId === "string" && typeof invoiceNumber === "string" ? { id: invoiceId, number: invoiceNumber } : null;
}
