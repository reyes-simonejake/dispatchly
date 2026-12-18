# backend → security
**Task:** Notes for the Phase 4 payment-path review. Nothing to review yet beyond the contract; this lists what 4a/4b will rely on so the review can be planned.
**Why:** Phase 4 security task: signature verification, replay, amount tampering, test keys only, no card data stored, payroll visibility by role.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-contract.md`

## Contract decisions to check later
1. **The client never sends prices or totals.**
   - `CreateInvoiceFromJobInput` is strict and carries only `jobId`, plus `lines` for a job that has no quote.
   - Price-list lines are priced by the server. Custom lines need a manager.
   - Totals always come from `computeInvoiceTotals` on the server.
   - Database CHECKs (`invoices_total_matches`, the proposed `invoices_tax_matches`, the deferred `subtotal = Σ lines`) refuse a tampered total, even one that comes from a bug in the API.
2. **Amount tampering in 4b:**
   - The Stripe Checkout amount is taken from `amountDueMinor` on the server, never from the request.
   - The webhook handler compares the amount and currency Stripe reports with the invoice before it records a payment.
   - A mismatch is recorded as a reconciliation flag and is never applied as a payment.
3. **Webhooks in 4b:**
   - The raw body is verified with the Stripe signature and a tolerance window. A bad or missing signature gives 400 `webhook_signature_invalid` with no detail.
   - The event id is stored under a unique key (a `webhook_events` table is proposed to db), so the same event processed twice changes nothing (SPEC rule 8).
   - The heavy work goes through BullMQ, and the handler answers 2xx fast.
4. **Test keys only.** In 4b, the boot check refuses any Stripe key that does not start with `sk_test_` or `rk_test_`, and any webhook secret that is missing.
5. **No card data.** `Payment` has no card fields. Only the Stripe object id is stored, and it is not returned. `RecordPaymentInput` refuses CARD: cards only ever go through Stripe.
6. **Immutability.** A SENT invoice cannot be edited, only voided and re-issued. Invoices, payments and refunds cannot be deleted (no DELETE policy, plus a trigger). Please verify the db migration does what the handoff asks.
7. **Visibility.**
   - STAFF and SUBCONTRACTOR see no invoice, payment or refund (API guard plus RLS).
   - A subcontractor will see only their own self-billing invoices in 4c. Those types are strict and have no customer price field (`SelfBillingLine`).
   - City managers read payments for their own cities only, and cannot write them.
8. **Personal data.**
   - Invoices store no bill-to snapshot; the customer name is joined from `customers`.
   - Erasing a customer anonymises that row and keeps the invoice (working assumption, SEC-19 still open with the owner).
   - Logs must never carry the customer name, email or phone, or the Stripe client secret.
9. **Idempotent manual payments.** `POST /invoices/:id/payments` will require an `Idempotency-Key` header, so a double click or retry cannot record cash twice.

**Acceptance:** Security's Phase 4 review covers points 1 to 9 against the 4a/4b PRs and the db migration, and files findings to the owning role.
