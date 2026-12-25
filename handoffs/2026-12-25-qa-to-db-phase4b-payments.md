# qa -> db
**Task:** Let the payment event path record a dispute that closed WON before its `created` event arrived (QA-4B-01), together with backend.
**Why:** today nothing is stored on that close, so the late `created` leaves a chargeback PENDING forever and blocks refunds.
**Exact change needed:** `app_payment_event_apply` accepts a `REFUND_INSERT` of kind CHARGEBACK only as (DISPUTE_OPENED, PENDING) or (DISPUTE_CLOSED LOST, SUCCEEDED): `prisma/migrations/20261219000200_payments_phase4b/migration.sql:664`. It needs (DISPUTE_CLOSED WON, FAILED) as well, if backend takes that fix. A FAILED row moves no money.
**Repro:** see `handoffs/2026-12-25-qa-to-backend-phase4b-payments.md`, QA-4B-01.
**Acceptance:** the `QA-4B-01` test passes with `.fails` removed.
**Link:** `roles/qa/reports/2026-12-25-phase4b-payments-api.md`
