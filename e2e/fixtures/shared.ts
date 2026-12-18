/**
 * The contract's own money rule, imported from source so a test compares what the app shows (or the API stored) with the function
 * both of them are meant to use, never with a second copy of the arithmetic written in a test.
 */
export { computeInvoiceTotals, INVOICE_MAX_DUE_DAYS, INVOICE_VOID_REASON_MIN, INVOICE_VOID_REASON_MAX } from "../../packages/shared/src/invoice.js";
