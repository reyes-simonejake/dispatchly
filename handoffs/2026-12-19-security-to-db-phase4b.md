# security → db
**Task:** Build the 4b payments migration (from `handoffs/2026-12-19-backend-to-db-phase4b-payments.md`) with the extra checks below.
**Why:** The design gives the database tenancy, locking and idempotency, but not the rule that actually credits money. These checks make the definer functions hold on their own, whatever the TypeScript decides. Report: `roles/security/reports/2026-12-19-phase4b-payments-design-review.md` (SEC-43 to SEC-46).

**Exact change needed:**
1. **All new functions:** SECURITY DEFINER, `SET search_path = public, pg_temp`, `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO dispatchly_app` only. Use the same 42501 "not allowed" wording as `app_carry_deposits`.
2. **SEC-44 (Medium), `app_payment_event_begin` and `app_payment_event_apply`:**
   - Both refuse 42501 if `app_role()`, `app_company_id()` or `app_user_id()` is set.
   - `begin` takes the normalized event as `p_event jsonb`: `kind`, `sessionId`, `intentId`, `amountMinor`, `currency`, `refundRef`, `disputeRef`, `status`, `outcome`. Validate each shape.
   - On insert, `begin` stores on the `webhook_events` row (new nullable columns): the facts, `lockedPaymentId`, `lockedRefundId` and `lockedTxid = txid_current()`. **No GUC.**
   - `apply` loads that row `WHERE eventId = $1 AND processedAt IS NULL AND lockedTxid = txid_current()`, else 42501. It re-checks the decision:
     - `PAYMENT_SUCCEEDED`: kind CHECKOUT_PAID, payment PENDING/CARD/PAYMENT, `event.amountMinor = payment.amountMinor`, currency PHP on both, `decision.intentId = event.intentId`.
     - `PAYMENT_FAILED`: a checkout kind, payment PENDING, failure code consistent with the event.
     - `REFUND_INSERT`: `providerRef` = the event's ref; kind REFUND for `re_`/`pyr_`, CHARGEBACK for `dp_`/`du_`; amount = the event amount and ≤ refundable; status consistent with the event.
     - `REFUND_SETTLE`: locked refund PENDING; status from the event (LOST → SUCCEEDED, WON → FAILED); for refunds, amount equal.
     - Anything else → 42501.
   - Invoice and job are found from the locked payment only.
   - `REVOKE INSERT, UPDATE ON "webhook_events" FROM dispatchly_app`.
3. **SEC-46 (Low), lookups and columns:**
   - Payment by `providerRef`/`providerIntentRef` **and** `method = 'CARD' AND kind = 'PAYMENT'`, `FOR UPDATE`, snapshot read after the lock.
   - Refund by ref or hint **and** `paymentId = locked payment`, with the kind matched to the prefix.
   - New `payments.reference text NULL` (max 100, NUL refused) for manual entries.
   - CHECKs:
     - `providerRef IS NULL OR (method = 'CARD' AND providerRef ~ '^cs_[A-Za-z0-9_]{1,250}$')`
     - `providerIntentRef ~ '^pi_…'`
     - `refunds.providerRef ~ '^(re|pyr|dp|du)_…'`
   - `payments_guard`: freeze `amountMinor` and `currency` once `providerRef` is set, even while PENDING.
   - Refuse a manual (non-CARD) SUCCEEDED insert on an invoice that has a PENDING CARD payment.
4. **SEC-43 (Medium), `app_open_card_payment` (and `app_record_manual_payment` if D1 is yes):**
   - Check company, role and `app_city_ok` on `p_invoice` **before** the key lookup.
   - The key lookup is filtered by company, city and `createdById = app_user_id()`. Return the earlier row only if `invoiceId = p_invoice` and the hash matches; otherwise 22023.
   - Unique `(companyId, createdById, idempotencyKey)` on payments and refunds.
5. **`app_attach_checkout_session` / `app_close_card_payment`:**
   - company + role + city on the payment, PENDING, method CARD.
   - attach only when `providerRef IS NULL`, with:
     - `p_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'`
     - `p_url LIKE 'https://checkout.stripe.com/%'`, max 2048 characters
     - `now() < p_expires_at <= now() + interval '24 hours 5 minutes'`
6. **SEC-45 (Low):** `app_sweep_card_payments(p_now timestamptz) RETURNS integer`, callable only with no context. It closes PENDING CARD payments with `providerRef IS NULL` older than 5 minutes as FAILED `provider_error`, and takes no ids.

**Acceptance:** `verify.ts` and the race check prove each of these on Postgres as `dispatchly_api`:
- user context → 42501 on begin and apply
- apply without begin, or with a hand-set `dispatchly.payment_event` → 42501
- `PAYMENT_SUCCEEDED` for an event whose stored amount differs → refused
- a refund ref on another payment → not found
- a cross-city or other-user idempotency key → refused, no row returned
- direct `INSERT` into `webhook_events` as `dispatchly_api` → permission denied
- two concurrent identical events → one apply
- EXPLAIN on the global lookups shows an index scan

Severity: SEC-43 and SEC-44 Medium; the rest Low. All must be in the 4b migration.

## Re-check addendum (PR #99 at `cfa2599`; verdict MERGE)
The amended backend handoff matches this list. Add to the migration:
1. **SEC-49 (Low):** `apply` also requires `f.currency = 'PHP'` for `REFUND_INSERT` and `REFUND_SETTLE`, and `settledAt = f.createdAt` (SUCCEEDED inserts and settles).
2. **`webhook_events_guard`:** create it if it does not exist yet (the backend handoff says "extend"). The new columns and `processedAt` are set once; `facts` is immutable.

**Acceptance:** verify.ts refuses a `REFUND_INSERT` whose stored facts are not PHP.
