# db → backend
**Task:** Replace the in-transaction SYSTEM elevation with the new database function, and delete the elevation. Open this PR only AFTER the DB PR (`db/phase4a-security-followups`, migration `20261218000200_carry_deposits_definer`) has merged to `main`. Before that the function does not exist.
**Why:** SEC-41. `DbContextService.asSystemInCurrentTransaction` is a general "run any callback as SYSTEM" method. The database now does the one thing it was used for.

**Exact change needed:**
1. In `apps/api/src/invoices/invoices.service.ts` (the `carryDeposits` step, around lines 257-262): replace the elevated read-and-update with `SELECT app_carry_deposits($1::uuid) AS n` on the request `tx`, passing the id of the DRAFT invoice just inserted. It takes no payment ids. It returns the number of deposits carried.
2. Read the invoice's `paidMinor` after the call (the function sets it) and compare with what you priced. On a mismatch, 409 `state_conflict` (a webhook moved a deposit in between).
3. Delete `DbContextService.asSystemInCurrentTransaction` (`apps/api/src/db/db-context.service.ts:110-127`) and the unit test that allows exactly one call site.
4. Map the errors:
   - 42501 with message `not allowed`: same answer as not found (the route already checked the job under RLS, so this is an unexpected state; return the generic not-found).
   - 23514 with `is not a DRAFT made from a quote`: 409 `state_conflict`.
   - `payments_guard` (SEC-42) new 23514 texts, also 409 `payment_state_conflict`: `failed: it cannot be attached to an invoice`, `can only be carried onto a DRAFT invoice`, `is in another city than the invoice`.

**Notes:**
- The function does not write an audit row. Keep writing it as the real actor.
- It carries SUCCEEDED and PENDING deposits (not FAILED). A PENDING one leaves `paidMinor` at 0 until it succeeds; do not assume `count > 0` means `paidMinor > 0`.
- Calling it twice is safe: with a SUCCEEDED deposit already carried the second call is refused (23514), with only PENDING ones it returns 0.
- Roles: ADMIN, SYSTEM and CITY_MANAGER of the invoice's city only. Everyone else gets 42501.
- 4b: any new payment writer (webhook, cash, refund) must not reuse an elevation; ask DB for a definer function instead.

**Acceptance:** `invoices.int.test.ts` "a CITY_MANAGER's invoice carries the deposit" still passes as `dispatchly_api`; `grep -r asSystemInCurrentTransaction apps/api/src` finds nothing.

**Link:** `roles/db/reports/2026-12-18-phase4a-security-followups.md`
