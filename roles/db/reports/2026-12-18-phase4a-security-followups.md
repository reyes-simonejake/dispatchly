# DB report: Phase 4a security follow-ups (SEC-41, SEC-42)
Branch `db/phase4a-security-followups`, one new migration `20261218000200_carry_deposits_definer` (with DOWN block, tested). Verify on a fresh Postgres 16: **177 passed, 0 failed** (was 170, +7). Spec: `roles/security/reports/2026-12-18-phase4a-invoice-api-review.md` (PR #94) and `handoffs/2026-12-18-backend-to-db-phase4a-carry.md`.

## Schema changes
No table, column, index, enum or grant change. Expand only, so the API on `main` keeps working.
- **SEC-42: `payments_guard()` replaced** (same signature, still SECURITY INVOKER, same trigger). In the `invoiceId` NULL -> value branch it now also refuses (23514, check_violation):
  - a FAILED payment (`payment % failed: it cannot be attached to an invoice`);
  - an invoice that is not DRAFT (`can only be carried onto a DRAFT invoice, this one is <status>`);
  - an invoice in another city than the payment (`is in another city than the invoice it is carried onto`).
  The existing quote/company message (`own quote`) and `cannot be moved` are unchanged and still fire first. Everything outside that branch is byte-identical to before.
- **SEC-41: `app_carry_deposits(p_invoice uuid) RETURNS integer`**, SECURITY DEFINER, `search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO dispatchly_app` only.
  - Caller role must be ADMIN, SYSTEM or CITY_MANAGER with a company in the session, else 42501 `not allowed`.
  - Invoice read `WHERE id = p_invoice AND "companyId" = app_company_id() FOR UPDATE`. Not found, or a manager without `app_city_ok(cityId)`, gives the same 42501 `not allowed`.
  - Invoice must be DRAFT, have a `quoteId`, `paidMinor = 0` and not be deleted, else 23514 `invoice % is not a DRAFT made from a quote with nothing paid yet`.
  - Moves only payments with the invoice's quote, company and city, kind DEPOSIT, `invoiceId IS NULL`, status <> FAILED. No payment id is accepted from the caller.
  - If it moved anything, sets `paidMinor = sum(amount - refunded)` over the invoice's SUCCEEDED and REFUNDED payments (the same sum `invoices_paid_sum_check` proves at COMMIT). Returns the count. Writes no audit row.
  - `payments_guard` still runs on the update, as a second check.

## Behaviour to know
- Idempotent in the safe sense: if only a PENDING deposit was carried, `paidMinor` stays 0, so a second call returns 0. If a SUCCEEDED deposit was carried, `paidMinor > 0` and a second call is refused with 23514.
- A PENDING deposit is carried (it is not FAILED) but counts for nothing until it succeeds.
- Not found and not yours are indistinguishable (42501 `not allowed`, proved with identical messages). Wrong state is a different error (23514), reachable only by someone who may see the invoice.
- The SEC-42 hole (P9) is closed for the database itself: a FAILED or PENDING deposit can no longer be attached to a VOID or SENT invoice, even as ADMIN or SYSTEM.

## Indexes
None added. The carry reads `payments` by `quoteId` (existing partial index `payments_quoteId_idx`) and `invoices` by primary key.

## Proof (all `verify.ts`, new checks)
1. Function shape: definer, pinned search_path, one `uuid` argument, ACL has only owner and `dispatchly_app`, PUBLIC cannot execute.
2. Other roles cannot execute it: a throwaway NOLOGIN role and `dispatchly_api` used directly both get 42501, and nothing moved.
3. CITY_MANAGER of the city, ADMIN and SYSTEM each carry exactly the SUCCEEDED and PENDING deposits of the quote, in the invoice's company and city; the FAILED deposit, a deposit of another quote and a deposit of another city stay put; `paidMinor` recomputed (336); every deferred constraint passes (`SET CONSTRAINTS ALL IMMEDIATE`); audit row count unchanged.
4. Double carry: PENDING-only carry returns 1 then 0, `paidMinor` 0; after a SUCCEEDED carry the second call is refused.
5. Refused with 42501 and the same message: STAFF, SUBCONTRACTOR, no session, manager of another city, another company's session, an unknown invoice id, another company's invoice (as ADMIN and as SYSTEM). Nothing changes.
6. Refused with 23514 and nothing moved, as manager, admin and system: SENT invoice, VOID invoice, DRAFT without a quote, DRAFT with a paid amount.
7. `payments_guard` (P9): as ADMIN and as SYSTEM, FAILED deposit onto VOID refused, PENDING onto VOID refused, SUCCEEDED onto VOID refused, PENDING onto SENT refused, FAILED onto DRAFT refused, deposit of another city onto the DRAFT refused; a PENDING and a SUCCEEDED deposit of the same quote and city onto a DRAFT still work.

## Results (throwaway postgres:16-alpine on port 55441, redis:7-alpine on 56391; both stopped and removed)
- Fresh DB: 45 migrations, seed, verify 177/0. `race-check.ts`: both scenes OK. `prisma validate` ok, `tsc` ok, `prisma migrate diff` from migrations to schema: no difference.
- DOWN block run on the migrated DB: function gone, `payments_guard` body equal to the one in `20261218000100` (compared after stripping whitespace and comments).
- API integration suite on a fresh migrated DB with `API_DATABASE_URL` = the `dispatchly_api` login (fixtures on the owner): **23 of 23 files, 313 passed, 1 expected fail, 1 todo**. That includes `invoices.int.test.ts` and its "a CITY_MANAGER's invoice carries the deposit" test through the existing `asSystemInCurrentTransaction` path, so the stricter guard does not break `main`'s API.
- Note: running `verify.ts` twice on the same database can fail unrelated plan and counter checks (verify is meant for one pass on a freshly seeded DB; the first run after a reset is clean). Not caused by this migration.

## Backend must update
See `handoffs/2026-12-18-db-to-backend-phase4a-followups.md`. Backend's PR must be merged AFTER this one.
