# backend -> db: Phase 4b payments (columns, uniqueness, anomalies table, definer functions)

**From:** role-backend, 2026-12-19. Amended the same day after security review SEC-43 to SEC-46.
**PR:** `backend/phase4b-payments-contract` (#99).
**Design:** `docs/PAYMENTS.md` §4, §9 and §14 (the DB checklist). Read those first; this handoff is the build list.
**Security:** the extra checks in `handoffs/2026-12-19-security-to-db-phase4b.md` match this list.

**Scope:** one migration, expand only, with a DOWN block. Nothing the API on main uses changes meaning.

## 1. payments: new columns
| Column | Type | Rule |
|---|---|---|
| `providerIntentRef` | text NULL | Stripe `pi_…`, `^pi_[A-Za-z0-9_]{1,250}$`. Set once while PENDING, in the same UPDATE that moves it to SUCCEEDED or FAILED. Frozen after (add it to `payments_guard`'s frozen tuple). |
| `providerUrl` | text NULL | Checkout URL, `https://checkout.stripe.com/` prefix only, at most 2048 characters. Set with `providerRef` while PENDING. |
| `providerExpiresAt` | timestamptz(3) NULL | Set with `providerRef`. |
| `failureCode` | text NULL | CHECK in (`expired`, `async_failed`, `amount_mismatch`, `currency_mismatch`, `provider_error`, `cancelled`). Set only with FAILED. Legacy FAILED rows: either backfill `provider_error` or allow NULL for them. Your call; tell me which. |
| `reference` | text NULL | **SEC-46.** Bank or receipt number of a manual payment, at most 100 characters, NUL refused. Never stored in `providerRef`. |
| `createdById` | uuid NULL | **SEC-43.** FK `(createdById, companyId)` to users. NULL means the system created it. |
| `idempotencyKey` | text NULL | 8 to 255 characters, `^[A-Za-z0-9_:.-]+$`. |
| `requestHash` | text NULL | 64 hex characters. Set together with `idempotencyKey` (both or neither). It is a SHA-256 over method, route, path id and canonical body (design §4), not over the body alone. |

CHECK (SEC-46): `providerRef IS NULL OR (method = 'CARD' AND providerRef ~ '^cs_[A-Za-z0-9_]{1,250}$')`.

`payments_guard` (SEC-46): freeze `amountMinor` and `currency` once `providerRef` is set, even while the payment is PENDING.

## 2. refunds
- New columns `idempotencyKey` and `requestHash`, with the same rules as on payments.
- CHECK: `providerRef IS NULL OR providerRef ~ '^(re|pyr|dp|du)_[A-Za-z0-9_]{1,250}$'`.
- CHECK: the kind matches the prefix. REFUND goes with `re_` or `pyr_`; CHARGEBACK goes with `dp_` or `du_`.

## 3. Uniqueness and indexes
- **SEC-43:** `UNIQUE (companyId, createdById, idempotencyKey)` on payments and on refunds. Scope it per user, not per company.
- **Global provider ids:**
  - payments: `UNIQUE (providerRef) WHERE providerRef IS NOT NULL` and `UNIQUE (providerIntentRef) WHERE providerIntentRef IS NOT NULL`;
  - refunds: `UNIQUE (providerRef) WHERE providerRef IS NOT NULL`;
  - keep the existing per-company unique indexes.
- **One open card link per invoice:** `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD' AND invoiceId IS NOT NULL`. The guard also refuses a non-CARD SUCCEEDED payment on an invoice that has such a row.
- **Reconciliation:**
  - `invoices (companyId, cityId, issuedAt) WHERE status <> 'DRAFT'`;
  - `payment_anomalies (companyId, resolvedAt, invoiceId)`.

## 4. webhook_events (SEC-44)
- New nullable columns:
  - `facts jsonb`: the normalized facts only, never the payload;
  - `companyId`, `cityId`;
  - `lockedPaymentId`, `lockedRefundId`;
  - `lockedTxid bigint`.
- `REVOKE INSERT, UPDATE ON "webhook_events" FROM dispatchly_app`. Only the definer functions write the table.
- Extend `webhook_events_guard`:
  - the new columns are set once;
  - `processedAt` is set once;
  - `facts` never changes.

## 5. New table `payment_anomalies`
**Columns:**
- `id uuid` primary key.
- `companyId` and `cityId`, with composite FKs like refunds.
- `invoiceId`, `paymentId`, `refundId`: all NULL allowed.
- `kind`: a new enum `ReconciliationMismatchKind`. Values exactly as in `packages/shared/src/payments.ts`; check parity in verify.
- `eventId text`, 1 to 255 characters.
- `amountMinor int NULL`, at least 0.
- `detectedAt timestamptz(3)`, default `now()`.
- `resolvedAt` NULL.
- `resolvedById` NULL, FK to users.
- `note text NULL`: 1 to 500 characters, NUL refused.

**Constraints:**
- UNIQUE `(eventId, kind)`.
- No payload and no personal data.

**RLS:**
- SELECT: ADMIN in all cities; CITY_MANAGER in own cities.
- INSERT: no policy for the app role. Only `app_payment_event_apply` inserts.
- UPDATE: ADMIN only, once (guard), and only `resolvedAt`, `resolvedById` and `note`.
- DELETE: none, enforced by a legal-record trigger like refunds.

## 6. Functions
All functions here are SECURITY DEFINER, with `search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC` and `GRANT EXECUTE TO dispatchly_app` only. Refusals are 42501 with the "not allowed" wording from `app_carry_deposits`. Full contracts are in design §4.

1. **`app_payment_event_begin(p_provider text, p_event_id text, p_event_type text, p_event jsonb) RETURNS jsonb`**
   1. Refuse (42501) if `app_role()`, `app_company_id()` or `app_user_id()` is set.
   2. Shape-check every fact in `p_event`: kind, ids, amount, currency, status, outcome, reason and createdAt.
   3. `INSERT webhook_events (…, facts) ON CONFLICT DO NOTHING`. On conflict, return `duplicate`.
   4. Find the payment by `providerRef` (session) or `providerIntentRef` (intent), in both cases `AND method = 'CARD' AND kind = 'PAYMENT'`. Lock it `FOR UPDATE`. Take the snapshot after the lock.
   5. Find the refund: `paymentId` = the locked payment, kind matched to the prefix, by `providerRef`. If none, use the hint, which applies only to a REFUND row that is PENDING, has `providerRef IS NULL` and the same amount. Lock it `FOR UPDATE`.
   6. Store `lockedPaymentId`, `lockedRefundId`, `lockedTxid = txid_current()`, `companyId` and `cityId` **on the webhook_events row**. Use no GUC.
   7. Return the snapshot, or `unknown_target` (and set processedAt).
2. **`app_payment_event_apply(p_event_id text, p_decision jsonb) RETURNS jsonb`**
   1. Refuse on the same context rule as `begin`.
   2. Load the row `WHERE eventId = $1 AND processedAt IS NULL AND lockedTxid = txid_current()`. If there is no such row, refuse with 42501. Ignore every setting.
   3. Act only on the locked ids.
   4. **Re-check the decision against the stored facts**, using the table in design §4:
      - `PAYMENT_SUCCEEDED`: only for CHECKOUT_PAID, a payment that is PENDING, CARD and PAYMENT, the same amount, PHP on both sides, and the same intent;
      - refunds: the ref, kind, status and amount must be the event's own;
      - anything else: refuse with 42501.
   5. Recompute the payment, then the invoice (never a DRAFT or VOID one), then the job (DONE → PAID when the invoice became PAID). Find all three from the locked payment.
   6. Insert the anomaly and set processedAt.
3. **`app_open_card_payment(p_invoice uuid, p_idempotency_key text, p_request_hash text) RETURNS jsonb`** (SEC-43)
   1. Check company and role (ADMIN, or CITY_MANAGER with `app_city_ok`) on `p_invoice`, **before** any key lookup.
   2. Look up the key filtered by company and `createdById = app_user_id()`. Return the earlier row only if `invoiceId = p_invoice` and the hash matches. Otherwise raise 22023 `idempotency key reused`.
   3. Lock the invoice. Only SENT or PART_PAID with an amount due above 0 is allowed; otherwise raise 23514 `invoice <id> is not payable`.
   4. Reuse, close as expired, or insert, exactly like `paymentLinkPlan`:
      - reuse when at least 10 minutes are left;
      - close when it is past `expiresAt` + 5 minutes, or when it has no `providerRef` and is older than 5 minutes.
   5. **The amount is `total − paid`, computed here.** Set `createdById = app_user_id()`.
4. **`app_attach_checkout_session(p_payment, p_session_id, p_url, p_expires_at)`**
   - Company, role and city are checked on the payment.
   - The payment must be PENDING, CARD, with `providerRef IS NULL`.
   - `p_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'`.
   - `p_url LIKE 'https://checkout.stripe.com/%'`, at most 2048 characters.
   - `now() < p_expires_at <= now() + interval '24 hours 5 minutes'`.
5. **`app_close_card_payment(p_payment, p_failure_code)`**
   - Company, role and city check.
   - PENDING CARD → FAILED, with `provider_error`, `cancelled` or `expired`.
6. **`app_sweep_card_payments(p_now timestamptz) RETURNS integer`** (SEC-45)
   - Callable **only with no context**. Never widen any gate to SYSTEM.
   - Closes PENDING CARD payments with `providerRef IS NULL` that are older than 5 minutes, as FAILED `provider_error`.
   - Takes no ids.
7. **Only if the owner says yes to D1:** `app_record_manual_payment(...)`, with the same order of checks and the same idempotency binding.

## 7. Still open from before (needed before the 4b endpoints ship)
- `handoffs/2026-12-19-backend-to-db-void-pending-payment.md`: invoices_guard refuses VOID while a payment is PENDING. Not on main yet.
- Refuse attaching any payment to a VOID invoice in `payments_guard`.

## 8. Verify asks (design §14, DB item 12; run as `dispatchly_api`)
- A user context calling begin or apply gets 42501.
- apply without begin gets 42501. So does apply with a hand-set `dispatchly.payment_event` setting.
- `PAYMENT_SUCCEEDED` for an event whose stored amount differs is refused.
- A refund ref that belongs to another payment is not found.
- A cross-city or other-user idempotency key is refused, and no row is returned.
- A direct INSERT into `webhook_events` gets permission denied.
- Two concurrent identical events: exactly one apply.
- EXPLAIN on the global lookups shows an index scan.
- Parity: running the design §5 table through begin and apply reaches the same end state as `decidePaymentEvent` plus the test model.

Reply with:
- the migration name;
- the exact error messages, for `mapDatabaseError`;
- any deviation from this list.
