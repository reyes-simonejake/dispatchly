# backend → qa
**Task:** Review and extend the unit cases for the Phase 4a invoice contract (`packages/shared/src/invoice.ts`). Later, when the 4a API lands, add the API cases below.
**Why:** SPEC §6 rule 4 says invoice totals come from one pure function, and Phase 4's exit checklist says no money value is ever a float. QA owns the proof.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-contract.md`

## Already covered (backend's first tests, `packages/shared/src/invoice.test.ts`)
- **Totals:** lines + 12% VAT − discount; the deposit comes off `amountDueMinor`.
- **Rounding:** 0.48 → 0, 0.60 → 1, 125.52 → 126. Exact halves at a 5% rate round up. Proof that 12% never lands on an exact half. Tax is taken once per invoice, not per line (three lines of 4 centavos carry 1 centavo of VAT, not 0).
- **Zero lines:** every figure is 0.
- **Discount:** one above the subtotal is refused; one equal to it gives a total of 0.
- **Overpayment:** a deposit above the total becomes `creditMinor`, and the amount due is never negative.
- **Which payments count:** PENDING and FAILED count for nothing. SUCCEEDED counts net of refunds. REFUNDED counts for nothing. Inconsistent payments are refused (fractions, refunded above the amount, REFUNDED not refunded in full, SUCCEEDED refunded in full, a refund on a PENDING payment).
- **Overflow:** the largest subtotal whose total fits the Int column (1 917 396 113 gives exactly 2 147 483 647) is accepted and one more is refused. A line, subtotal or paid sum above the column is refused, as are more than 40 lines.
- **Property check:** 2 000 seeded random invoices. Every figure is a safe integer ≥ 0. Subtotal = Σ lines. Tax matches an independent BigInt oracle. Total = subtotal + tax − discount. Paid = Σ net succeeded. amountDue − credit = total − paid, and at most one of the two is non-zero. Invoice totals equal `computeQuoteMoney` for the same lines.
- **`invoiceStatusAfterPayments`:** the full table, including refund back to PART_PAID or SENT, a zero total becoming PAID, and DRAFT and VOID never moving.
- **Snapshot:** `invoiceLinesFromQuote` copies the lines in order, and the copied totals equal the quote totals. A corrupt quote line is refused.
- **Schemas:** strict inputs; a discount without lines is refused; `overdue` is read as a strict true/false; no CARD on manual payments; NUL refused; the strict self-billing types refuse a customer price.

## Please add (unit)
1. A table of real demo prices from the seed (once db seeds invoices). Hand-calculated totals must equal `computeInvoiceTotals`.
2. Rate changes: the same lines at `vatRateBps` 0, 1200 and 10000.
3. Deposit then refund: the deposit takes the invoice to PART_PAID; a full refund of the deposit gives paid 0 and status SENT.
4. `isInvoiceOverdue` with a deposit: a PART_PAID invoice past its due date is overdue, and the same invoice paid in full is not.

## For the 4a API PR (integration, when it lands)
- Generating from a job that is not DONE gives 409 `job_not_done`. A second generation gives 409 `job_has_invoice`. A job with an accepted quote plus `lines` gives 422 `invoice_lines_from_quote`. A job with no quote and no lines gives 422 `job_has_no_quote`.
- The generated invoice equals the accepted quote line for line, with the same subtotal, discount, discount reason, tax and total.
- Any change to lines or totals after SENT gives 409 `invoice_frozen`, and the database also refuses it.
- VOID with money paid gives 409 `invoice_has_payments`. VOID is final.
- The invoice number is `INV-` plus a sequential number per company, and the server ignores any number the client sends.
- RBAC:
  - STAFF and SUBCONTRACTOR get 403 on every `/invoices` route. The database denies them too.
  - A CITY_MANAGER for Manchester gets 404 for a Leeds invoice.
  - No route deletes an invoice.
