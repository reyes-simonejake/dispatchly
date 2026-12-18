# security → backend
**Task:** Amend the 4b payments design in PR #99 for SEC-43 and SEC-44 (and note SEC-45 to SEC-48) before it merges, then build the 4b API to the checklist in the report.
**Why:** PR #99 is the design role-db builds the 4b migration from. Two Medium gaps change the database functions' signatures and checks. If the PR merges as is, the migration is built on the weaker version. Report: `roles/security/reports/2026-12-19-phase4b-payments-design-review.md`.

**Exact change needed (design text in PR #99, no change to `payments.ts`):**
1. **SEC-43 (Medium), `docs/PAYMENTS.md` §4 `app_open_card_payment` and §7 "Idempotency storage", plus db handoff §1, §2, §5.3:**
   - The request hash covers the method, the route template, the path ids and the canonical body. The pay-link body is always `{}`, so today the hash is the same for every invoice.
   - Replay returns the earlier row only when the key, hash, target id and caller (`createdById`) all match. Otherwise 422 `idempotency_key_reused`.
   - The definer functions check company, role and city on the named target **before** the key lookup. A key from another city looks like no key.
   - Uniqueness: `(companyId, createdById, idempotencyKey)`.
2. **SEC-44 (Medium), §4 and db handoff §5.1 and §5.2:**
   - `begin` takes the normalized event facts (`kind`, `intentId`, `amountMinor`, `currency`, `refundRef`/`disputeRef`, `status`/`outcome`) and stores them, the locked ids and `txid_current()` on the `webhook_events` row.
   - `apply` reads them from that row, not from `dispatchly.payment_event`, which any role can `set_config`.
   - `apply` re-checks every decision: `PAYMENT_SUCCEEDED` only for CHECKOUT_PAID, PENDING, equal amount, PHP and the same intent. Refund refs, kinds and statuses equal the event's.
   - Revoke INSERT/UPDATE on `webhook_events` from `dispatchly_app`.
   - Update the "Why this is safe" paragraph to match.
3. **SEC-45 (Low), §6 step 4:**
   - The sweeper calls begin/apply in a no-context transaction, never `runAsSystem`.
   - Closing stale links uses a new no-context `app_sweep_card_payments(now)`. Do not widen any gate to SYSTEM.
4. **SEC-46 (Low), §4 and §9:**
   - The refund lookup is pinned to the locked payment and to the kind that matches the ref prefix.
   - The payment lookup filters `method = 'CARD' AND kind = 'PAYMENT'`.
   - Manual `reference` goes to a new `payments.reference` column, never `providerRef`.
   - Add prefix CHECKs.
5. **SEC-47 (Low), §2:** the limiter, then `express.raw`, on the one route, mounted before `apps/api/src/setup-app.ts:22`.
6. **SEC-48 (Low), §6 to §8:** audit rows for pay link create, reuse and cancel; manual payment; refund requested or refused; anomaly resolved.
7. **Also in §6 and §7:**
   - The Checkout Session is created with no promotion codes, `adaptive_pricing` disabled, no automatic tax and no adjustable quantity.
   - A Stripe timeout leaves the refund PENDING; only an explicit refusal marks it FAILED.
   - The `re_` is stored by compare-and-set.
   - A unique violation inside `apply` becomes NOOP + anomaly + 200.

**Acceptance:**
- Security re-reads the amended `docs/PAYMENTS.md` and db handoff on PR #99, then confirms MERGE.
- The 4b API PR ticks every "API" item in the report's checklist, with the HTTP tests listed there.
- Severity: Medium (SEC-43, SEC-44) blocks the design merge. The Lows must land in the 4b API PR.
