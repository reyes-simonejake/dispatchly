# backend: Phase 4b payments API
**Status:** built and tested; security re-check says MERGE after #107 and #112; QA has not tested it yet
**Files changed:** `apps/api/src/payments/**` (new), `app.module.ts`, `setup-app.ts`, `config/env.ts`, `db/db-context.service.ts`, `common/db-errors.ts`, `packages/shared/src/payments.ts` and `problem-codes.ts`, `docs/PAYMENTS.md`, `apps/api/README.md`, tests.

**What works:** pay links, cancel link, cash and bank payments, refunds, the signed Stripe webhook, `GET /payments`, reconciliation, anomalies, and the 15-minute sweeper. Design: `docs/PAYMENTS.md`.

**Verified (2026-12-25, throwaway Postgres 16 and Redis 7, API logged in as `dispatchly_api`):**
- `payments.int.test.ts`: 31 pass on main's migrations, and 31 pass with `20261219000300` (PR #107) applied.
- Full API integration suite on main's migrations: 369 pass, 1 expected fail, 1 todo. API unit: 608 pass. Shared: 234 pass. Typecheck and lint pass.
- NOT verified: a real Stripe test account. Everything ran against a fake provider.

**Contract changes (additive):** `PaymentAnomaly`, `PaymentAnomalyListQuery`, `ResolveAnomalyInput`, `CancelPaymentLinkInput`, `WebhookAck`, `RECONCILIATION_MAX_INVOICES`; problem codes `reconciliation_too_large`, `anomaly_already_resolved`.

**Changed from the design:** Stripe SDK v23 removed `payment_method_types`. Checkout now sends `allowed_payment_method_types: ["card"]`, a filter on the methods enabled in the Stripe dashboard.

**After the security review (same day):** SEC-54 to SEC-60 are fixed, each with a test. The "payment received" message is built (queued after the webhook commits; the sweep writes any that were missed in the last 48 hours). The sweep of links past expiry works once PR #112 is merged; tested with #107 and #112 applied. The payment integration file now has 40 tests; the totals above are from before these fixes.

**After the security re-check (MERGE, after #107 and #112):** the rest of SEC-59 (pay links), SEC-61 (the sweep now searches all 30 days of Stripe events) and SEC-62 (late payments get their message) are fixed, each with a test.

**Needs from other roles:** db, devops, security, qa: `handoffs/2026-12-25-backend-to-*-phase4b-api.md`.
