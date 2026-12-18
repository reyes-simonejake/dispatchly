# backend → frontend
**Task:** Wire the invoice screens to the Phase 4a API: the list, a detail page with a printable preview, send, void, and a "Create invoice" button on a DONE job. Keep the mock and demo mode alongside it; do not replace it.
**Why:** Phase 4a exit. The API is in PR `backend/phase4a-invoice-api`. The contract (`@dispatchly/shared`) is unchanged apart from three new problem codes.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-api.md`

## Endpoints (ADMIN and CITY_MANAGER only; hide the whole Invoices area for STAFF and SUBCONTRACTOR, the API answers them 403)
| Screen | Call | Notes |
|---|---|---|
| List | `GET /invoices?page&pageSize&status&customerId&jobId&overdue=true\|false` | `paged(Invoice)`. `isOverdue` is computed by the server. There is no OVERDUE status: map the old mock status to `overdue=true` |
| Detail and printable preview | `GET /invoices/:id` | `InvoiceDetail`. Show `lines` (already in order), `subtotalMinor`, `discountMinor`, `taxMinor` at `vatRateBps`, `totalMinor`, `paidMinor`, `amountDueMinor`, and `creditMinor` when it is above 0. Never compute a balance yourself |
| Create from a DONE job | `POST /invoices { jobId }` | For a job booked from a quote, send ONLY `jobId`. For a job without a quote, send `lines` (price-list `{priceItemId, qty}` or custom `{description, unitPriceMinor, qty}`) and optionally `discountMinor` with `discountReason`. Answers 201 with the DRAFT |
| Send | `POST /invoices/:id/send { dueInDays? }` | 0 to 90 days, default 7, 0 = "due on receipt". The answer can be SENT, or PART_PAID / PAID when a deposit already covers it. Nothing is e-mailed yet: say "Marked as sent", not "Emailed" |
| Void | `POST /invoices/:id/void { reason }` | Reason 3 to 500 characters. Final |

## Errors to handle (branch on `code`, never on `detail`)
- 404 `not_found`: the invoice or job does not exist, or is not yours. Do not say which.
- 409 `job_not_done`: "Finish the job before invoicing it." Show the button only when `job.status` is DONE (or PAID).
- 409 `job_has_invoice`: carries `invoiceId` and `invoiceNumber`. Offer "Open INV-000123".
- 422 `job_has_no_quote`: open the line editor (managers only, prices in pesos converted to centavos).
- 422 `invoice_lines_from_quote`: should not happen if you send only `jobId` for a quoted job.
- 422 `discount_reason_required` / `discount_reason_without_discount` / `amount_invalid` / `unknown_price_item` / `price_item_other_city`: same as on quotes.
- 409 `invoice_invalid_transition` (carries `invoiceStatus`): "This invoice was already sent or voided." Reload it.
- 409 `invoice_has_payments` (carries `invoiceStatus`): "Money was received on this invoice. Refund it before voiding." Refunds arrive in 4b, so for now disable Void when `paidMinor > 0`.
- 409 `invoice_frozen`: a sent invoice cannot be edited. No edit UI exists, so this should not appear.
- 400 `validation_failed`: field errors, as elsewhere.

## Plain language (non-technical users)
- Statuses: DRAFT "Draft (not sent)", SENT "Sent", PART_PAID "Part paid", PAID "Paid", VOID "Void". Show the overdue badge from `isOverdue`.
- Void dialog: "Voiding cancels this invoice for good. It stays on record with your reason. You can then make a new invoice for the job."
- Show `discountReason` to staff only. Never print it on the customer preview.
- Money: integer centavos to PHP with the en-PH locale. VAT is 12%, and the preview shows "VAT (12%)" from `vatRateBps / 100`.
- An erased customer reads "Erased customer" (`ERASED_CUSTOMER_NAME`).

**Acceptance:**
- The five screens and actions work against the real API.
- Mock mode still works.
- No total or balance is computed outside the response or `computeInvoiceTotals`.
- The Invoices area is hidden for STAFF and SUBCONTRACTOR.
