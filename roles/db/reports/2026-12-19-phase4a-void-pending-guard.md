# DB report: void refused while a payment is PENDING (2026-12-19)

**Role:** role-db. **Branch:** `db/phase4a-void-pending-guard`. **From:** `handoffs/2026-12-19-backend-to-db-void-pending-payment.md`.

## Migration `20261219000100_void_pending_payment_guard` (expand only, DOWN block inside)
- `invoices_guard` (replaced, same signature, still SECURITY INVOKER): moving to VOID is refused while any payment on the invoice is PENDING. Message: `invoice <id> has a pending payment: it cannot be voided until the payment succeeds or fails` (check_violation). It matches the existing `mapDatabaseError` rule, so the API answers 409 `invoice_has_pending_payment` with no change.
- `payments_guard` (replaced): the attach branch (NULL -> invoiceId) now reads the invoice with `FOR SHARE`. Refusing a VOID invoice was already there from #95 (only a DRAFT takes a carried payment); the lock is what makes it race-safe.
- `payments_insert_guard` (new BEFORE INSERT trigger): a payment inserted with an invoiceId takes `FOR SHARE` on that invoice and is refused if it is VOID (`payment <id> can only be carried onto a live invoice, this one is VOID`, mapped to `payment_state_conflict` by the existing pattern). The #95 guard covered only UPDATE; a plain INSERT was a gap, and the foreign key only takes FOR KEY SHARE, which does not conflict with the void's UPDATE.
- No table, column, index or grant changes. No new indexes: the EXISTS uses `payments_invoiceId_status_idx`.

## Why it is race-safe
The void's UPDATE holds the invoice row lock before the trigger runs. Every payment attach takes FOR SHARE on that same row. So: attach first -> the void waits, then its EXISTS runs on a new READ COMMITTED snapshot and sees the payment; void first -> the attach waits, re-reads the invoice as VOID and is refused.

## City question from the handoff
Confirmed: `payments_invoiceId_companyId_cityId_fkey` forces a payment into its invoice's city, so the invoker's RLS on payments (managers read their cities) sees every payment of an invoice a manager may void. No definer helper needed.

## Proof (throwaway Postgres 16, port 55447, containers removed)
- All 53 migrations deployed, seed, `verify.ts`: **179 passed, 0 failed** (was 177; two new checks: the void rule for ADMIN and CITY_MANAGER on DRAFT and SENT incl. allowed after FAILED and not blocked by another invoice's payment; the insert guard for ADMIN and SYSTEM). Both new checks fail on a database without the migration.
- `race-check.ts` scene 3 (two sessions, 4 cases: payment inserted first / void first, and the same with a deposit carried by UPDATE): all serialised, no VOID invoice with a PENDING payment attached. Run against the pre-migration schema, all four cases end with a VOID invoice and a PENDING payment (FAIL), so the scene really detects the race.
- API integration suites against the migrated DB, owner `DATABASE_URL` plus the low-privilege `dispatchly_api` login as `API_DATABASE_URL` (as CI does): `invoices.int`, `invoice-followups.int`, `security-rls.int`: 3 files, 118 tests passed.

## Notes
- Existing flake, not from this change: `verify.ts` run after `pnpm reseed` on the same database can fail the job-reference counter and an EXPLAIN check (planner stats); on a freshly migrated and seeded database it is green. `race-check.ts` also moves the job counter, so reseed (or use a new database) after it.
- Optional `pg_trgm` indexes for invoice search: not done, not asked.

## Backend must
- Nothing required. The API's own pre-check and `payments: none { status: PENDING }` stay valid as the fast path. For 4b: recording a payment onto a VOID invoice now fails with `payment_state_conflict`; the webhook should record it unattached or refund it.
