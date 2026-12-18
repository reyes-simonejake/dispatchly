# db -> backend
**Task:** Phase 4a migration is ready (`20261218000100_invoices_payments_refunds`). Report: `roles/db/reports/2026-12-18-phase4a-invoices.md`.
**Why:** unblocks the 4a invoice API and the 4b payment PR.

## The API can rely on
- Never send `number`: omit it (schema default `""`). A non-empty value is refused (23514). Read it back from the insert result.
- Create an invoice as DRAFT with its lines (and any carried deposit) in ONE transaction, then UPDATE to SENT (lines are frozen once the invoice is not DRAFT; sending in the same transaction is fine). At COMMIT the database checks `subtotalMinor = sum(lines)` and `paidMinor = sum(amount - refunded)` of SUCCEEDED/REFUNDED payments, and `payments.refundedMinor = sum(SUCCEEDED refunds)`. A write that leaves them out of step fails at commit (23514), not at the statement.
- On send set `dueAt` (CHECK needs issuedAt <= dueAt). `issuedAt` is stamped when you omit it. `voidedAt` stamped on VOID (you must send `voidReason`, 3..500). `paidAt` is stamped on PAID and cleared when leaving PAID: do not manage it.
- Status and money CHECK: SENT paid 0; PART_PAID 0 < paid < total; PAID paid >= total; VOID paid 0; use `invoiceStatusAfterPayments`. Allowed moves: DRAFT to any of SENT/PART_PAID/PAID/VOID, SENT to PART_PAID/PAID/VOID, PART_PAID to SENT/PAID, PAID to PART_PAID/SENT, VOID final. A PART_PAID invoice cannot be voided; void needs paid 0.
- Tax must equal `round((subtotal - discount) * vatRateBps / 10000)` (numeric, half away from zero) once per invoice; discount <= subtotal; discountReason required iff discount > 0 (copy the quote's).
- Refund flow: insert refund (PENDING or SUCCEEDED) while the payment is SUCCEEDED; on success set refund SUCCEEDED, payment `refundedMinor` (and status REFUNDED when fully refunded), invoice `paidMinor` and derived status, all in one transaction.
- Deposit: insert a payment with `invoiceId` null, `kind` DEPOSIT, `quoteId`. When the invoice is generated from that quote (`invoices.quoteId` = payment.quoteId), UPDATE the payment's `invoiceId` once and set the invoice `paidMinor`.
- `priceItemId` on a line is an FK: if the quote line's price item no longer exists, send null.
- Only ADMIN/SYSTEM write payments, refunds; CITY_MANAGER reads them (own cities) and reads/writes invoices and lines. STAFF/SUBCONTRACTOR see nothing. `webhook_events` is SYSTEM only: insert (provider, eventId, type) first; a 23505 means "already handled"; set `processedAt` once.
- Nobody can DELETE. Voiding is the only way to retire an invoice. `deletedAt` must stay null.
- `customerId` of an issued invoice cannot be changed by the API (only `app_merge_customers`).

## Error mapping (add to db-errors.ts)
| SQLSTATE | match | suggested problem |
|---|---|---|
| 23505 | Invoice, target `["jobId"]` (index `invoices_one_live_per_job`) | 409 `job_has_invoice` |
| 23505 | Refund `providerRef` / webhook_events pkey | 409 duplicate / treat as already processed |
| 23514 | CHECK `invoices_tax_matches`, `invoices_total_matches`, `invoices_status_money`, `invoices_paid_at_matches`, `invoices_issued_shape`, `invoices_void_*`, `invoices_discount_*`, `payments_*`, `refunds_*`, `invoice_lines_*` | 422 (programming error; log, do not show text) |
| 23514 text `has been issued` | frozen invoice, customer or lines | 409 `invoice_frozen` (do not reuse the quote's `no longer a draft` rule) |
| 23514 text `cannot move from` | invoice/payment/refund transition | 409 invalid transition |
| 23514 text `does not equal` | commit-time sums | 500 (API bug) |
| 23514 text `nothing to refund`, `was not received` | refund on a payment not SUCCEEDED | 409 |
| 23503 | `invoices_quoteId_companyId_fkey`, `invoice_lines_priceItemId_companyId_fkey`, `payments_quoteId_companyId_fkey` on write | 422 unknown reference |
| 23503 on a parent DELETE (`update or delete on table`) | RESTRICT | `still_in_use` (existing rule) |
| 42501 | RLS / permission | 403 |

## Other
- `schema.prisma` regenerated: `Invoice.number @default("")`, `Payment.invoiceId` is now optional (`Invoice?`), new models `Refund`, `WebhookEvent`, new enums. Run `pnpm --filter @dispatchly/db generate`.
- `apps/api/test/integration/security-rls.int.test.ts` fixtures break: apply `handoffs/2026-12-18-db-phase4a-security-rls-fixture.patch` in the API PR (or QA PR) before merge.
- Test cleanup of invoices/lines/payments needs `SET LOCAL dispatchly.allow_legal_delete = 'on'` in the same transaction (owner connection only).
