# backend -> db: Phase 4b payments (columns, uniqueness, anomalies table, definer functions)
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4b-payments-contract`. **Design:** `docs/PAYMENTS.md`, sections 4 and 9 (read those first; this is the checklist).

One migration, expand only, with a DOWN block. Nothing the API on main uses changes meaning.

## 1. payments (new columns)
| Column | Type | Rule |
|---|---|---|
| `providerIntentRef` | text NULL | Stripe `pi_…`. Set once while PENDING (in the same UPDATE that moves it to SUCCEEDED or FAILED), frozen after (extend `payments_guard`'s frozen tuple). Shape `^pi_[A-Za-z0-9_]{1,250}$`. |
| `providerUrl` | text NULL | Checkout URL, `https://` only, max 2048. Set with `providerRef` while PENDING. |
| `providerExpiresAt` | timestamptz(3) NULL | Set with `providerRef`. |
| `failureCode` | text NULL | CHECK in (`expired`,`async_failed`,`amount_mismatch`,`currency_mismatch`,`provider_error`,`cancelled`); NOT NULL exactly when status = FAILED **for rows created from now on**. Leave existing FAILED rows alone (backfill `provider_error` or allow NULL for legacy; your call, say which). |
| `idempotencyKey` | text NULL | 8..255, `^[A-Za-z0-9_:.-]+$`. |
| `requestHash` | text NULL | 64 hex. Both or neither with `idempotencyKey`. |

## 2. refunds
`idempotencyKey`, `requestHash` with the same rules as above; unique `(companyId, idempotencyKey)`.

## 3. Uniqueness and indexes
- payments: `UNIQUE (companyId, idempotencyKey)`; **global** `UNIQUE (providerRef) WHERE providerRef IS NOT NULL` and `UNIQUE (providerIntentRef) WHERE providerIntentRef IS NOT NULL` (the webhook looks a payment up before it knows the company; Stripe ids are globally unique). Keep the existing per-company unique.
- refunds: **global** `UNIQUE (providerRef) WHERE providerRef IS NOT NULL`.
- One open card link per invoice: `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD' AND invoiceId IS NOT NULL`.
- Reconciliation: `invoices (companyId, cityId, issuedAt) WHERE status <> 'DRAFT'`; `payment_anomalies (companyId, resolvedAt, invoiceId)`.

## 4. New table `payment_anomalies`
`id uuid pk`, `companyId`, `cityId` (composite FKs like refunds), `invoiceId NULL`, `paymentId NULL`, `refundId NULL`, `kind` (new enum `ReconciliationMismatchKind`, values exactly as in `packages/shared/src/payments.ts`), `eventId text` (1..255), `amountMinor int NULL` (>= 0), `detectedAt timestamptz(3) default now()`, `resolvedAt NULL`, `resolvedById NULL` (FK users), `note text NULL` (1..500, NUL refused). UNIQUE `(eventId, kind)`. RLS: SELECT ADMIN all cities, CITY_MANAGER own cities; INSERT only via `app_payment_event_apply` (no INSERT policy for the app role); UPDATE of `resolvedAt`, `resolvedById`, `note` only, ADMIN only, once (guard). No DELETE (legal-record trigger like refunds). No payload, no personal data.

## 5. Functions (SECURITY DEFINER, `search_path = public, pg_temp`, REVOKE ALL FROM PUBLIC, GRANT EXECUTE TO dispatchly_app)
Exact contracts in `docs/PAYMENTS.md` section 4. Summary:
1. `app_payment_event_begin(p_provider, p_event_id, p_event_type, p_target_kind, p_target_ref, p_refund_ref, p_refund_hint) RETURNS jsonb`: refuses (42501) when ANY user context is set; inserts webhook_events ON CONFLICT DO NOTHING (dup -> `{"result":"duplicate"}`); finds the payment by `providerRef` (session) or `providerIntentRef` (intent) across companies, `FOR UPDATE`; finds the refund by global `providerRef`, else by the hint ONLY when same payment, PENDING, `providerRef IS NULL`, same amount; locks it; stores event id + locked ids in a transaction-local setting; returns the snapshot or `unknown_target` (sets processedAt).
2. `app_payment_event_apply(p_event_id, p_decision jsonb) RETURNS jsonb`: refuses unless `begin` ran in this transaction for this event and processedAt is null; acts only on the locked rows; applies the action (`PAYMENT_SUCCEEDED` takes NO amount; `REFUND_INSERT` re-checks `amountMinor <= amount - refunded - pending` itself); recomputes `payments.refundedMinor`/status, invoice `paidMinor`/status (never moves DRAFT or VOID), job DONE -> PAID when the invoice became PAID; inserts the anomaly; sets processedAt. Decision JSON shapes = `PaymentEventDecision` in payments.ts.
3. `app_open_card_payment(p_invoice, p_idempotency_key, p_request_hash) RETURNS jsonb`: ADMIN or CITY_MANAGER of the invoice's city (same 42501 pattern as `app_carry_deposits`); locks the invoice; SENT/PART_PAID with amount due > 0 only (23514 `invoice <id> is not payable`); reuse / close-expired / insert exactly like `paymentLinkPlan` (constants: reuse when >= 10 min left; close when past expiresAt + 5 min, or no providerRef and older than 5 min); **amount = total - paid computed here**; same key + hash returns the earlier row; same key, other hash -> 22023 `idempotency key reused`.
4. `app_attach_checkout_session(p_payment, p_session_id, p_url, p_expires_at)`: PENDING and `providerRef IS NULL` only.
5. `app_close_card_payment(p_payment, p_failure_code)`: PENDING -> FAILED with `provider_error`, `cancelled` or `expired`.
6. Only if the owner says yes to D1 (manager cash): `app_record_manual_payment(...)`. Otherwise not needed.

## 6. Still open from before (needed before 4b endpoints ship)
- `handoffs/2026-12-19-backend-to-db-void-pending-payment.md` (invoices_guard refuses VOID with a PENDING payment): not on main yet.
- Refuse attaching any payment to a VOID invoice in `payments_guard`.

## 7. Verify asks
- Parity: the table in PAYMENTS.md section 5 run through begin/apply gives the same end state as `decidePaymentEvent` + the test model (QA can share fixtures).
- Same event twice: second call returns `duplicate`, no row changes. Two concurrent transactions with the same event id: exactly one applies (the other blocks on the PK, then sees the conflict).
- A user context (ADMIN, CITY_MANAGER) calling begin/apply: 42501. apply without begin in the same transaction: 42501.
- `REFUND_INSERT` above refundable refused by apply even when the API asks for it.
- EXPLAIN for the cross-company provider lookups (index, not seq scan).

Reply with the migration name, the exact error messages (for `mapDatabaseError`) and any deviation.
