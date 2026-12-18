# backend → qa
**Task:** Add e2e and API cases for the Phase 4a invoice endpoints, on top of the 32 integration tests in `apps/api/test/integration/invoices.int.test.ts`.
**Why:** Phase 4a exit checklist. QA owns the proof that money is right and access is closed.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-api.md`

## Already covered (backend integration, real Postgres 16 as `dispatchly_api`)
- **Create, with a quote:** copies the quote line for line, and totals equal both the stored quote and `computeInvoiceTotals`.
- **Create, without a quote:** server list price, custom lines, discount reason rules, `amount_invalid`.
- **Deposit:** carried for a CITY_MANAGER. Paid and amount due are correct, the payment is attached, the audit actor is the manager. Send then gives PART_PAID, and void gives 409.
- **Error codes:**
  - 409 `job_has_invoice`, including a three-way race on one job
  - 409 `job_not_done`
  - 422 `job_has_no_quote` and `invoice_lines_from_quote`
  - 400 on a client `number` or total
- **Scope:**
  - 404 for another city's or another company's job, with the same body as an unknown id
  - a manager cannot read, send or void another city's invoice, nor list it with `?cityId=`
  - STAFF and SUBCONTRACTOR get 403 on all routes, and RLS shows them 0 rows
- **Send and void:**
  - send for 14 days and for 0 days (`dueAt = issuedAt`, overdue right after)
  - a second send gives 409
  - void validation (short, long, NUL), void final, re-invoice after void with a new number
- **Freeze:** the database freezes a sent invoice (lines, dates, customer, new line) and the API maps it to 409 `invoice_frozen`.
- **Numbers:** five concurrent creates get five distinct, consecutive numbers.
- **Backstops:** a COMMIT-time sum mismatch is a 500 with no detail. The customer merge re-points a sent invoice. A job still cannot be PAID without a payment (rule 3).

## Please add
1. **Playwright, mock and real:**
   - manager: DONE job, Create invoice, the preview shows the quote's figures to the centavo, Send, the list shows Sent
   - Void with a reason; the void reason is shown
   - Create on the same job again: you are led to the existing invoice
2. **Playwright RBAC:** a STAFF or SUBCONTRACTOR login has no Invoices navigation, and the direct URL shows the no-access state.
3. **Seed check:**
   - the seeded PART_PAID invoice with a deposit shows `amountDueMinor = total - deposit`
   - the seeded DRAFT can be sent
   - the seeded DONE job with no invoice can be invoiced
4. **Overdue filter:** with the seed, `overdue=true` returns only SENT or PART_PAID invoices whose due date has passed.
5. **Pagination bounds:** `pageSize=101` and `page=0` give 400.
6. **A quoted job with a discount:** the invoice keeps `discountReason`, and the printed preview does not show it.
