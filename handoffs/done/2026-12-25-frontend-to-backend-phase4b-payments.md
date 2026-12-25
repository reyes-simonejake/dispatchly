# frontend → backend
**Task:** Two additions so the payment screens can show refunds in progress and close off anomalies.
**Why:** The screens follow the contract on `main` plus the routes on PR #111 (read at `683535e`). Neither gap is worked around in `packages/shared`.
**Exact change needed:**
1. `PaymentListItem` has no pending refund figure and there is no refunds list. After a 202 refund the screen can only say "waiting for the bank" in the browser session that asked for it; after a reload, or for another user, the payment reads as plain "Received" and Refund is offered again for the full amount (the API refuses the excess). Add `pendingRefundMinor` to `PaymentListItem`, or a refunds read.
2. Resolving anomalies: `PaymentAnomaly`, `ResolveAnomalyInput`, `CancelPaymentLinkInput` and the `/reconciliation/anomalies` routes exist only on PR #111. Once it merges, frontend can add the list and the resolve action to "Check the books".
**Acceptance:** Both are in `packages/shared` on `main`.
**Link:** `roles/frontend/reports/2026-12-25-phase4b-payments.md`

**Done (2026-12-25):** `roles/frontend/reports/2026-12-25-phase4b-payments.md`, third pass.
