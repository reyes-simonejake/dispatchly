# security → qa
**Task:** Add regression tests for SEC-43 to SEC-47 when the 4b DB and API PRs land.
**Why:** Each finding in `roles/security/reports/2026-12-19-phase4b-payments-design-review.md` needs a test that fails if it comes back.

**Exact change needed:**
1. **Property test (shared, can land now):** `decidePaymentEvent` over random integer inputs.
   - Assert that `PAYMENT_SUCCEEDED` happens only for CHECKOUT_PAID + PENDING + equal amount + PHP on both sides.
   - Assert that `REFUND_INSERT` happens only on SUCCEEDED with no stored refund and `1 <= amount <= refundableMinor`.
   - Assert that `REFUND_SETTLE` happens only on PENDING, and that nothing throws.
   - The security review ran this ad hoc at 300 000 cases with 0 violations; make it a permanent test with a fixed seed.
2. **SEC-43 (API integration):**
   - Manager A (city X) creates a pay link with key K. Manager B (city Y, same company) sends K for an invoice in Y → 422 or 404, and the body never contains X's invoice id or URL.
   - The same user sends K for a second invoice → 422.
   - Repeat for refunds (two payments) and manual payments (two invoices).
3. **SEC-44 (DB, verify.ts or an int test as `dispatchly_api`):**
   - `apply` with a hand-set `dispatchly.payment_event` and no `begin` → 42501.
   - `begin` with a CHECKOUT_PAID event of a different amount, then `apply` with `PAYMENT_SUCCEEDED` → refused.
   - A direct INSERT into `webhook_events` → permission denied.
4. **SEC-45:** the sweeper job runs end to end without SYSTEM (closes a stale link, feeds a completed session's event).
5. **SEC-46:** a refund event whose `re_` belongs to another payment in the same company → `unknown_target` or anomaly, never settles it. A cash payment's reference `cs_test_x` is not matched by a checkout event.
6. **SEC-47:**
   - a signed 40 KB event → 200
   - 257 KB → 413
   - the limiter answers before the body is read (a large body over the limit gets 429 quickly)

**Acceptance:** each test fails on a build without the corresponding fix, and is listed in the qa report with the SEC id.
