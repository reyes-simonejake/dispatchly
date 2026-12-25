# qa -> backend
**Task:** Fix three Phase 4b defects, each pinned by an `it.fails` test in `apps/api/test/integration/payments-qa.int.test.ts`.
**Why:** QA-4B-01 and QA-4B-02 leave permanent states that nobody can clear in the app.

## QA-4B-01 (Medium): dispute closed WON before created leaves a chargeback PENDING forever
**Where:** `packages/shared/src/payments.ts:826` (WON with no stored chargeback is a NOOP), then `:809-816` (the late `created` inserts PENDING). Also needs db: `handoffs/2026-12-25-qa-to-db-phase4b-payments.md`.
**Repro:** pay an invoice by card. Deliver `charge.dispute.closed` (status `won`, full amount), then `charge.dispute.created` for the same `dp_` id. Then `POST /payments/:id/refunds` with any amount.
**Expected:** no PENDING chargeback; the refund is accepted (201). `docs/PAYMENTS.md` section 2.2 says a dispute closed before "created" is recorded in its final state (true for LOST only).
**Actual:** one CHARGEBACK PENDING row; the refund answers 409 `payment_not_refundable`; reconciliation shows CHARGEBACK for good. No event or sweep settles it (`app_fail_unresolved_refund` takes REFUND rows only), and no route resolves it.
**Trigger:** the `created` delivery failing or arriving after the close (outage, redelivery).

## QA-4B-02 (Low): refunded in full, then paid again by card, is reported DUPLICATE for good
**Where:** `packages/shared/src/payments.ts:990-996`.
**Repro:** pay an invoice by card; refund all of it (deliver `refund.updated` succeeded); make a new pay link and pay it; `GET /reconciliation`.
**Expected:** MATCHED. The invoice is PAID with exactly its total.
**Actual:** MISMATCH, `DUPLICATE` on the second payment. It is computed, not stored, so the resolve route cannot clear it.
**Suggestion (not tested):** compare what each payment still holds (`amountMinor - refundedMinor`) instead of `amountMinor`. The same applies after a lost chargeback.

## QA-4B-03 (Info): year 9999 in a date filter answers 500
**Where:** `apps/api/src/payments/reconciliation.service.ts:28-30`.
**Repro:** as ADMIN, `GET /payments?to=9999-12-31` or `GET /reconciliation?from=9999-12-01&to=9999-12-31`.
**Expected:** 200 or 400. **Actual:** 500.

## Doc nit (no test)
`apps/api/src/payments/reconciliation.controller.ts:49` documents 422 for a bad resolve note; the API answers 400.

**Acceptance:** the `it.fails` markers are removed and the tests pass.
**Link:** `roles/qa/reports/2026-12-25-phase4b-payments-api.md`
