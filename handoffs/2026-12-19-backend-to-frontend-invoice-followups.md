# backend -> frontend: invoice follow-ups (amount due on the list, q search, company name, pending void)
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4a-invoice-followups`. All additive: PR #97 merged with this branch typechecks and its 74 web tests pass unchanged.

**1. `Invoice.amountDueMinor` (list item).** What is still owed: `max(0, totalMinor - paidMinor)`. Use it for the tiles ("Waiting for payment", "Overdue") instead of totals. Always sent by the API on `GET /invoices` and on the detail. It equals the detail's `amountDueMinor` (from `computeInvoiceTotals`) for the same invoice, by test.
- In the schema it is **optional** only so your mock builders (`listItemOf`, fixtures) keep compiling. Please add it in mock mode with `invoiceAmountDue(totalMinor, paidMinor).amountDueMinor` (new export from `@dispatchly/shared`); tell me when you have, and I will make it required in a later contract change.

**2. `GET /invoices?q=` (you can switch now, once this PR is merged).** Matches the invoice number, the customer's name or the job reference, ignoring case, anywhere in the text. Every character is literal (`%`, `_`, `\`). Trimmed; blank = no filter. Combines (AND) with `status`, `overdue`, `cityId`, `customerId`, `jobId`, and `total` counts the filtered rows, so normal paging works (`pageSize` up to 100).
- 400 `validation_failed` for more than 100 characters (`INVOICE_SEARCH_MAX`), a NUL character, or `q` given twice. Cap the input at 100.
- Drop the read-500-and-filter-on-screen path; send `q` with the page you show. Debounce it (the list query is cheap, but not free).
- Segment counts: one `GET /invoices?pageSize=1&status=...&q=...` per tab still gives the count in `total`.

**3. `InvoiceDetail.companyName`.** The company's display name for the printed copy. Nothing else about the company is returned. Always sent (on GET, create, send, void); optional in the schema for the same reason as (1). The fixtures already hold `settings.companyName`: put it on the mock detail.

**4. Void: new 409 `invoice_has_pending_payment`.** When a payment on the invoice is still being processed (a card deposit), void is refused with `invoiceStatus` like the others. Suggested words: "A payment on this invoice is still being processed. Wait until it goes through or fails, then void it." Add it to `BY_CODE` in `lib/invoice-errors.ts`; until then the server's own sentence shows (it is the same text). In the detail, a payment with `status: "PENDING"` is the signal; you may disable the Void button with that explanation.

Nothing removed or renamed. OpenAPI at `/docs` lists `q`, the 400 and the new 409.
