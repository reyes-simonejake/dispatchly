# backend: Phase 4a deposit carry through `app_carry_deposits` (SEC-41, SEC-42 follow-up)
**Status:** done
**Skills used (in order):** `nestjs-best-practices`, `nestjs-patterns`, `javascript-testing-patterns`, `owasp-security`
**MCPs used:** none (no new library API: one Prisma tagged-template `$queryRaw`, which this codebase already uses)
**Input:** `handoffs/2026-12-18-db-to-backend-phase4a-followups.md`, `roles/security/reports/2026-12-18-phase4a-invoice-api-review.md` (SEC-41, SEC-42), migration `20261218000200_carry_deposits_definer` (DB PR #95, merged).

**Files changed:**
- `apps/api/src/invoices/carry-deposits.ts` (new): `carryQuoteDeposits(tx, invoiceId, expectedPaidMinor)`. Runs `SELECT app_carry_deposits($1::uuid)` on the request's own transaction, then reads the invoice's `paidMinor`. If it differs from what the API priced, it returns 409 `state_conflict` and the throw rolls the request back.
- `apps/api/src/invoices/invoices.service.ts`: the invoice is inserted with `paidMinor: 0` (the function refuses an invoice that already shows money paid, and sets `paidMinor` itself). The old `carryDeposits` (elevated `updateMany`) is gone. The audit row is still written by the API as the real actor, after the carry.
- `apps/api/src/db/db-context.service.ts`: `asSystemInCurrentTransaction` deleted.
- `apps/api/src/common/db-errors.ts`:
  - 42501 with the bare text `not allowed` (the function's only refusal text) is 404 `not_found`, the same body as an unknown record. The longer `not allowed to ...` texts of other functions stay 403 `forbidden`.
  - 23514 `invoice ... is not a DRAFT made from a quote` is 409 `state_conflict`.
  - The new `payments_guard` texts (`failed: it cannot be attached`, `can only be carried onto a DRAFT invoice`, `is in another city than the invoice`) are 409 `payment_state_conflict`. The second one was already matched by `can only be carried`.
  - Fixed details only. No id, status or SQL text reaches the response.
- Tests:
  - `apps/api/test/unit/carry-deposits.test.ts` (new): one bound-parameter call, PENDING (count 1, paid 0) accepted, paid more or less than priced gives 409, a database refusal propagates. It also has a source-scan guard: nothing in `apps/api/src` mentions `asSystemInCurrentTransaction`, and `set_config('app.role', ...)` appears only in `db-context.service.ts`, exactly twice (`run` and `listCompanyIds`, both opening a new transaction).
  - `apps/api/test/unit/db-errors-phase4a.test.ts`: the new mappings, in Prisma, pg and unknown-error shapes.
  - `apps/api/test/integration/invoices.int.test.ts`: new describe block with:
    - ADMIN carries.
    - A city-B manager or STAFF calling the function on a city-A invoice gets 404 (same as an unknown id) and nothing moves. The city-A manager then may.
    - A second carry onto a paid invoice gives 409 `state_conflict`.
    - PENDING is carried with `paidMinor` 0, and a repeat call returns 0.
    - FAILED is never carried, by the API, by a direct call, or by an ADMIN direct update (409 `payment_state_conflict`).
    - Repeat create gives 409 `job_has_invoice` and moves nothing. Void then create again is clean.

  The deleted method had no unit test of its own in the repo; the "one call site" guard security asked for was replaced by the zero-call-site guard above.

**What can still switch to SYSTEM (checked):**
- `DbContextService.run(systemContext(..))` through `runAsSystem(companyId, work)`. Callers: auth (login, refresh, logout, logout-all), quotes public-token routes, routing and the lead worker, reference public data. Each opens a NEW transaction. `run()` throws "Nested DB context" when called inside a request transaction, so it cannot elevate an authenticated request's transaction.
- `listCompanyIds()`: boot-time SLA sweeper only. It also refuses to run inside a request transaction and only calls `app_system_company_ids()`.
- Nothing else sets `app.role`. The unit guard fails if a third `set_config('app.role'` appears or if one appears outside `db-context.service.ts`.

**Verified (all on my own throwaway containers, both stopped):**
- `postgres:16-alpine` on 55436 and `redis:7-alpine` on 56386.
- All migrations applied plus seed, as the owner. `dispatchly_api` was given a throwaway password, and the API under test ran on `API_DATABASE_URL` = `dispatchly_api` (as in CI).
- `invoices.int.test.ts`: 37 of 37. The existing "a CITY_MANAGER's invoice carries the deposit" and "the audit row names the manager" pass unchanged.
- `pnpm test:integration`: 23 files, 318 passed, 1 expected fail, 1 todo. The expected fail and the todo were already there.
- `pnpm test` (unit): api 541 of 541, shared 161 of 161.
- `pnpm lint` and `pnpm typecheck` are clean.
- `grep -r asSystemInCurrentTransaction apps/api/src` finds nothing.

**Contract changes:** none. Response shapes are unchanged. `state_conflict`, `not_found` and `payment_state_conflict` already exist. A raw 42501 `not allowed` was 403 `forbidden` before and is now 404 `not_found`. No route reached it before this PR.

**Needs from other roles:**
- security: re-verify SEC-41 is closed (method deleted, guard test in place).
- db: see the risk below.

**Risks / open questions:**
- **A PENDING deposit can still end up on a VOID invoice (db, security).** The function carries PENDING deposits by design. A DRAFT whose only carried deposit is PENDING has `paidMinor` 0, so the API (and the DB status CHECK) allow voiding it. When that deposit later succeeds in 4b, the webhook must raise a VOID invoice's `paidMinor`, which the status CHECK forbids. This is the "stuck deposit" consequence of SEC-42, now reached through void rather than carry. Options before 4b:
  - backend refuses void while any attached payment is PENDING (small API change, I can do it), and/or
  - db adds the same rule to `invoices_guard`.

  Not changed here, to keep this PR to the handoff.
- The 409 on a `paidMinor` mismatch is unit-tested only. A webhook race cannot be produced deterministically in the integration suite until 4b adds the webhook.
