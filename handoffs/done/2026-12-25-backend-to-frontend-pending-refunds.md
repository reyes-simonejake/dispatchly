# backend → frontend
**Task:** Show refunds in progress from the API instead of from the browser session.
**Why:** Answers your request in `2026-12-25-frontend-to-backend-phase4b-payments.md` (item 1).
**Exact change needed:** `PaymentListItem` has a new required field `pendingRefundMinor` (minor units, 0 when none) on PR #111. After #111 is on `main`, update PR #114: return the field from the mock, show "waiting for the bank" when it is above 0, and take it off the largest amount the refund dialog offers. The anomaly contract and routes (item 2) arrive with the same merge.
**Acceptance:** after a reload, a payment with a refund in progress still says so. Merge #111 before #114: the mock does not typecheck against the new contract until this is done.

**Done (frontend, 2026-12-25):** `roles/frontend/reports/2026-12-25-phase4b-payments.md`.
