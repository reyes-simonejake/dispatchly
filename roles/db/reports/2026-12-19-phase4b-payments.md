# DB report: Phase 4b payments (2026-12-19)

**Role:** role-db. **Branch:** `db/phase4b-payments`. **From:** `docs/PAYMENTS.md` (2, 4, 6, 7, 9, 11, 12, 14), `handoffs/2026-12-19-backend-to-db-phase4b-payments.md`, the security design review and re-check (SEC-43 to SEC-50).

## Migration `20261219000200_payments_phase4b` (one file, expand only, DOWN block inside)
The DOWN block was run on a copy: after it the schema dump equals the dump taken before the migration (only pg_dump's random `\restrict` tokens differ). No applied migration was edited. Main's API and tests are untouched by it (see Proof).

### Schema
- `payments`: `providerIntentRef`, `providerUrl`, `providerExpiresAt`, `failureCode`, `reference` (manual payments; never in `providerRef`), `createdById`, `idempotencyKey`, `requestHash`.
- `refunds`: `createdById`, `idempotencyKey`, `requestHash`; `@@unique([id, companyId, cityId])` for the anomaly FK.
- `webhook_events`: `facts jsonb`, `companyId`, `cityId`, `lockedPaymentId`, `lockedRefundId`, `lockedTxid bigint`.
- New table `payment_anomalies` and enum `ReconciliationMismatchKind` (values equal the shared enum, checked in verify). Columns: ids, kind, eventId, amountMinor (integer), detectedAt, resolvedAt, resolvedById, note. No payload or personal data.
- Legacy rows were backfilled: a manual payment's old `providerRef` moves to `reference`; card refs that are not `cs_`/`pi_` stop the migration with a clear error (none in the seed). Legacy FAILED rows keep `failureCode` NULL (allowed).
- CHECKs: `payments_provider_ref_shape` (a `cs_` id, CARD only, 250 max, no newline), `payments_provider_intent_shape` (`pi_`), `payments_provider_url_shape` (https `checkout.stripe.com`, with its expiry, 2048 max, no whitespace), `payments_failure_code`, `payments_reference_shape`, `payments_idempotency_shape` (key 8..255 `[A-Za-z0-9_-]`, 64 hex hash, creator required), `refunds_provider_ref_shape` (`re_`/`pyr_` for REFUND, `dp_`/`du_` for CHARGEBACK), `refunds_idempotency_shape`, `webhook_events_shape`, `webhook_events_facts_shape`, `webhook_events_lock_shape`, anomaly shape/note/amount checks.

### Indexes added
| Index | Purpose |
|---|---|
| `payments_provider_ref_global_key` (partial, unique) | one Stripe session = one payment, across companies |
| `payments_provider_intent_global_key` (partial, unique) | same for the PaymentIntent |
| `refunds_provider_ref_global_key` (partial, unique) | same for refund and dispute ids |
| `payments_one_open_card` (partial, unique on `invoiceId` where PENDING + CARD) | one open card link per invoice |
| `payments_idempotency_key`, `refunds_idempotency_key` (partial, unique on `companyId, createdById, idempotencyKey`) | SEC-43 |
| `payment_anomalies_eventId_kind_key` (unique), `payment_anomalies_company_resolved_invoice_idx`, `payment_anomalies_paymentId_idx` | idempotent flags, the reconciliation inbox (company, open first), anomalies by payment |
| `payments_open_card_idx` (partial: PENDING CARD by `createdAt`), `refunds_pending_idx` (partial: PENDING by `createdAt`) | sweeper scans and the SEC-50 refund sweep |
| `invoices_issued_city_idx` (partial, non-DRAFT) | reconciliation by city and issue date |
| `refunds_id_companyId_cityId_key` (unique) | composite FK target for anomalies |

EXPLAIN proof in verify (seq scan disabled): session, intent and refund reference lookups, the open card of an invoice, both idempotency lookups, the anomaly inbox, the sweeper scans. Note: the refund idempotency lookup may use `refunds_id_companyId_cityId_key` on the tiny seeded table; the planner picks it on cost, the unique index still enforces the rule.

### Guards (replaced or new; all SECURITY INVOKER triggers)
- `payments_guard`: amount, currency and session are frozen once a session is attached (message `... its amount, currency and session are frozen`); session, link and expiry are set once, together, on a PENDING CARD payment; the intent is set once with the move out of PENDING; `failureCode` once with the move to FAILED; reference, creator and key never change.
- `payments_insert_guard`: also refuses a non-CARD payment while a card link is open on the invoice (`invoice <id> has a pending payment: a card link is open ...`). A payment onto a VOID invoice stays refused.
- `refunds_guard`: payment row locked, refund <= amount left (PENDING and SUCCEEDED refunds and chargebacks count), key and hash freeze.
- `webhook_events_guard` (existed on main, extended): facts never change; company, city, locked ids and txid set once; only `processedAt` moves.
- `payment_anomalies`: RLS (ADMIN and SYSTEM all cities, a manager their cities, STAFF and SUBCONTRACTOR nothing), no INSERT or DELETE for the app role, only an ADMIN may resolve, once, as themselves, with a note; a guard trigger makes the rest immutable.
- `webhook_events`: INSERT, UPDATE and DELETE revoked from `dispatchly_app` (and so from `dispatchly_api`); the SYSTEM write policies are gone; SELECT stays SYSTEM-only.

### Functions (all SECURITY DEFINER, `search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE` to `dispatchly_app` only; internal `pay_*` helpers have no grant). Signatures and errors are in `handoffs/2026-12-19-db-to-backend-phase4b-payments.md`.
`app_payment_event_begin`, `app_payment_event_apply`, `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment`, `app_sweep_card_payments`, `app_refunds_unresolved`, `app_flag_stale_refunds`, `app_fail_unresolved_refund`.

Rules as built:
- Webhook and sweeper functions refuse (42501 `not allowed`) when `app_role()`, `app_company_id()` or `app_user_id()` is set. The user-facing ones check role + company + city on the NAMED target first, before any key lookup; one identical message for every refusal, so a cross-city caller learns nothing.
- No amount, company, city or payment id comes from a caller of `app_open_card_payment`; the amount is total minus paid read under the invoice lock.
- `begin` locks invoice -> payment -> refund (same order everywhere), stores facts, company, city, locked ids and `txid_current()` on the row, and answers `duplicate` or `unknown_target`.
- `apply` acts only on the ids begin locked, in the same transaction (SEC-44), and re-checks every decision against the stored facts: action and key set, intent, `paidAt = createdAt`, amount, currency = PHP on both sides (also REFUND_INSERT and REFUND_SETTLE, SEC-49), `settledAt = createdAt`, reference and status of the event, refundable amount under lock, invoice open for payment. Anything else is `42501 ... decision refused: <check>`.
- A unique violation inside apply on `payments_provider_intent_global_key`, `refunds_provider_ref_global_key` or `refunds_companyId_providerRef_key` rolls the writes back and becomes `NOOP` + a `DUPLICATE` anomaly; any other violation raises.
- A job moves to PAID only through `pay_recompute_invoice` on a PAID invoice (rule 3); a refund afterwards never reopens it.

### SEC-50: what the DB provides for refunds stuck PENDING
- `app_refunds_unresolved(now, limit)` (no-context): PENDING REFUNDs older than 1 h with no provider reference on a card payment that has its intent: refund id, `paymentIntent`, amount, createdAt, ageMinutes, `recallable`. `recallable` is true only while the row is under 23 h old, measured on the DATABASE clock (a later `p_now` is clamped, so the sweeper cannot age a row).
- Backend sweeper: for each row call Stripe refund create again with the SAME idempotency key (our refund id) only when `recallable`; Stripe returns the existing refund, the sweeper feeds it through the normal event path (REFUND_SETTLE).
- `app_flag_stale_refunds(now)`: every PENDING REFUND older than 24 h gets one `REFUND_UNMATCHED` anomaly (eventId `sweep:refund:<refundId>`), once.
- `app_fail_unresolved_refund(refund, now)`: marks FAILED only a 24 h old, reference-less PENDING REFUND (so the amount is refundable again); false otherwise.

## Seed
Existing PAID invoices carry a SUCCEEDED CARD payment with `cs_demo_<n>` and `pi_demo_<n>` ids; bank rows use `reference`; FAILED card rows carry `failureCode: expired`. RNG draw order unchanged. No new fictional data was needed.

## Proof (throwaway Postgres 16 on port 54877, containers stopped)
- All migrations deploy, seed runs, typecheck is green.
- `verify.ts`: **218 passed, 2 failed** (was 179 passed before this work: about 40 new checks). The 2 failures are the existing flake from the 4a report (the time-off and crew site-lookup EXPLAIN checks on a fresh database); they are not related to payments. The job-counter check passes on a fresh seed.
- New checks cover: the shape and ACL of every function (SECURITY DEFINER, search_path, no PUBLIC, app role only, internal helpers without grant, exact argument lists), enum parity, every CHECK and unique index, the guards, webhook_events and anomaly RLS, direct INSERT/UPDATE refused for ADMIN, SYSTEM and CITY_MANAGER, begin/apply refused in every user context, apply without begin, with a hand-set marker, from another txid, forged facts, tampered amount and currency, non-PHP refunds, `paidAt`/`settledAt` mismatch, a refund of another payment, cross-city, cross-company and cross-caller key replay, the key reused with another hash or invoice, duplicate events, out-of-order refund and dispute events, the unique-violation NOOP, a payment onto a VOID invoice, job PAID only via a PAID invoice, and a parity matrix of 6 stored states x 19 events fed through `decidePaymentEvent` (88 cases reach apply, all accepted).
- `race-check.ts` scene 4 (all OK): 4a the same event twice at once gives one apply and one duplicate; 4b refund vs refund, the second refused; 4c link create vs link create (two keys) gives CREATE then REUSE, one payment; 4d same key gives CREATE then REPLAY; 4e expired re-open vs late completion in both orders with no deadlock and no double credit (the late payment after a re-open is flagged `ORPHAN_PAYMENT`). Scenes 1 to 3 still pass.
- API integration suites on the migrated database with `API_DATABASE_URL` = the `dispatchly_api` login (owner for fixtures), as CI does: **24 files, 337 passed, 1 expected fail, 1 todo**. API unit tests 234 passed, shared tests green.

## Deviations and residuals
- `eventId` must match `^evt_[A-Za-z0-9_]{1,250}$` (Stripe ids), enforced by `webhook_events_shape`.
- `begin` locks the invoice first; an abandoned unprocessed row of the same event id (a rolled-back earlier delivery) is replaced, a processed one answers `duplicate`.
- No `app_record_manual_payment`: D1 = No, manual payments stay a plain INSERT guarded by `payments_insert_guard`.
- Residual (not in the design): an ADMIN under RLS can still INSERT or UPDATE a CARD SUCCEEDED row directly. `jobs_status_guard` still only requires a SUCCEEDED payment, not a PAID invoice, for a direct update; the definer path is strict.
- race-check leaves nothing behind except the invoice counter and job counter advance; reseed after it.

## Backend must
See `handoffs/2026-12-19-db-to-backend-phase4b-payments.md`.
