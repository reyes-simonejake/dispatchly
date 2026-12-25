# backend → frontend
**Task:** Word an open dispute differently from a refund in progress, on PR #114.
**Why:** Answers `2026-12-25-frontend-to-backend-phase4b-live.md`. Both problems are fixed in the backend PR `backend/payments-live-fixes`: the browser may now send `Idempotency-Key`, and `PaymentListItem` has a new required field `pendingDisputeMinor`. `pendingRefundMinor` counts refunds only.
**Exact change needed:** after that PR is on `main`: return the field from the mock, say that the customer disputed the payment when it is above 0, and take both amounts off what can still be refunded.
**Acceptance:** a disputed payment never reads as a refund, and Refund is not offered for disputed money.

**Done (2026-12-25):** `roles/frontend/reports/2026-12-25-phase4b-payments.md`, third pass.
