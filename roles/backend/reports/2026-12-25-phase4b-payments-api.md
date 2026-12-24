# backend: Phase 4b payments API
**Status:** partial: built and tested; two items below are not built, and security has not reviewed it
**Files changed:** `apps/api/src/payments/**` (new), `app.module.ts`, `setup-app.ts`, `config/env.ts`, `db/db-context.service.ts`, `common/db-errors.ts`, `packages/shared/src/payments.ts` and `problem-codes.ts`, `docs/PAYMENTS.md`, `apps/api/README.md`, tests.

**What works:** pay links, cancel link, cash and bank payments, refunds, the signed Stripe webhook, `GET /payments`, reconciliation, anomalies, and the 15-minute sweeper. Design: `docs/PAYMENTS.md`.

**Verified (2026-12-25, throwaway Postgres 16 and Redis 7, API logged in as `dispatchly_api`):**
- `payments.int.test.ts`: 31 pass on main's migrations, and 31 pass with `20261219000300` (PR #107) applied.
- Full API integration suite on main's migrations: 369 pass, 1 expected fail, 1 todo. API unit: 608 pass. Shared: 234 pass. Typecheck and lint pass.
- NOT verified: a real Stripe test account. Everything ran against a fake provider.

**Contract changes (additive):** `PaymentAnomaly`, `PaymentAnomalyListQuery`, `ResolveAnomalyInput`, `CancelPaymentLinkInput`, `WebhookAck`, `RECONCILIATION_MAX_INVOICES`; problem codes `reconciliation_too_large`, `anomaly_already_resolved`.

**Changed from the design:** Stripe SDK v23 removed `payment_method_types`. Checkout now sends `allowed_payment_method_types: ["card"]`, a filter on the methods enabled in the Stripe dashboard.

**Not built:**
- The "payment received" message after a webhook commits (`docs/PAYMENTS.md` section 2, step 8).
- The sweep of attached links past their expiry. It needs a database function and is skipped until that exists. Until then Stripe's own `expired` webhook, or the next pay-link call, closes such links.

**Needs from other roles:** db, devops, security, qa: `handoffs/2026-12-25-backend-to-*-phase4b-api.md`.
