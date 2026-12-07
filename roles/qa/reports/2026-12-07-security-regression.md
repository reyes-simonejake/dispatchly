# qa: un-skipped browser tests and security regression tests
**Branch:** `qa/regression-and-unskip` (local commits, not pushed). Production code untouched.

## Task A: the 10 `test.fixme` are real tests
- `flows.spec.ts`: "starting a job persists across a reload" and "a job moved to Cleaning now stays there after a reload" are active. `a11y.spec.ts`: the strict "no violations at all" test now runs for 4 screens x light and dark (8). `KNOWN_RULES`, `disableRules` and the redundant "beyond the known" variant are deleted; the README note is updated.
- **The Invoices light-mode flake could not be reproduced.** Tried: 60 runs with 12 workers, 40 runs with 8 workers while 14 busy loops saturated the CPU, 3 cold Vite caches, `--repeat-each 10` on both themes, all with `--retries 0`. Zero failures. The likely cause is axe reading a colour while an element was mid-fade (the screen's "ready" check waited for a button, not for animations to end), or a font swap. I made the test wait for a state, not a time: after the page is ready it waits for `document.fonts.ready` and for `document.getAnimations()` to have nothing running (`settled()` in `a11y.spec.ts`). If the flake comes back in CI, the trace (`trace: on-first-retry`) will show the offending node. No frontend handoff because no real violation was seen.
- Final runs (port 5231 via `E2E_PORT`, `VITE_USE_MOCKS=true`):
  - `pnpm e2e`: `80 passed (30.0s)`, 0 skipped.
  - `playwright test --repeat-each 3 --retries 0`: `240 passed (1.6m)`.
- Seen in the Vite log during the run, not a test failure: `Cannot update a component (LiveIndicator) while rendering a different component (AddLeadSheet)` (React setState during render). Frontend should look.

## Task B: security regression tests
| File | Covers | Count |
|---|---|---|
| `apps/api/test/integration/security-rls.int.test.ts` | SEC-01, 02, 03, 04, 05, 07 through the real `DbContextService` (`SET LOCAL ROLE dispatchly_app`, app.* settings) | 57 |
| `apps/api/test/unit/http-security.test.ts` | SEC-09 API side: `x-demo-persona` ignored (no token stays 401; cannot raise a real token's role); expired token `token_expired`; validly signed `role: SYSTEM` token is 401 and never opens a transaction | 4 |
| `apps/api/test/integration/db-limits-and-boot.int.test.ts` | SEC-13 `statement_timeout` cancels `pg_sleep(3)` with `DB_TX_TIMEOUT_MS=1000` (skipped on PGlite); SEC-08 production boot refuses a superuser login (`it.fails`, see below) | 1 + 1 |
| `apps/web/src/security/mock-gating.build.test.ts` | SEC-09 web side: a real `vite build` with no flag or `false` has no `mockServiceWorker.js`, no `setupWorker`, no `x-demo-persona`; `true` does; `true` + `VITE_API_URL` refuses to build | 4 |

Already covered by backend/frontend and re-checked, not duplicated: SEC-06 (`env.test.ts`, `boot.test.ts`), SEC-10 (`http.test.ts` stale token, `principal-validator.test.ts`), SEC-13 page cap (`schemas.test.ts`), SEC-14 raw-SQL ban, SEC-15 trust proxy, SEC-12 CSV (`csv.test.ts`, includes TAB and CR). SEC-11 (quote tokens) stays in `prisma/verify.ts`.

What the DB tests assert (all as the app role, fixture company `sec-fixture-co` plus a second company, cleaned up afterwards; audit rows only in rolled-back transactions):
- SEC-01: STAFF and SUBCONTRACTOR read 0 invoices, lines, payments; cannot insert them (403); cannot rewrite a total; cannot mark a job PAID even with a SUCCEEDED payment present; see only their own `job_assignments` row and only assigned jobs. CITY_MANAGER reads payments and edits invoices in its city but cannot insert a payment; a manager of city B sees none of city A's money; ADMIN can record a payment.
- SEC-02: no role (ADMIN included) can select `passwordHash`, `totpSecretEnc`, `rateMinor` (also `SELECT *` and `WHERE` on them), nor update them; rates only via `app_user_rates()` (admin all, manager shared cities, staff self); `app_set_user_rate` is admin-only and company-bound; a manager sees only users sharing a city, a subcontractor only self, admin the company but never another company; `app_login_lookup` still works with no session.
- SEC-03: a subcontractor changing `addressId`, `customerId`, `cityId`, `scheduledStart` or `deletedAt` is 403 and the row is unchanged; STAFF the same; `status`/`startedAt`/`notes` still work; cannot skip states, create or delete jobs, or touch an unassigned job.
- SEC-04: crew cannot insert or delete checklist items, cannot rename or move one; DONE with an open item is 409 `job_checklist_incomplete`; DONE after ticking works.
- SEC-05: jobs cannot reference another company's customer, address or service, nor another city's address; invoices, payments, refresh tokens and job assignments cannot cross company or city; the 422 is identical for a real foreign id and a made-up one (no existence oracle).
- SEC-07: forged audit actor (STAFF as ADMIN, manager as STAFF, or NULL) is 403; an honest actor and SYSTEM with NULL are accepted; audit rows cannot be updated or deleted; STAFF, CITY_MANAGER and ADMIN cannot delete `lead_routing_decisions`; deleting the lead still cascades.
  The audit tests use a raw `INSERT` without `RETURNING` on purpose: Prisma's `create()` adds `RETURNING`, and a row the caller cannot read makes that fail with a policy error even when the INSERT would have been allowed. My first version passed on the old schema for that reason; it now fails there.

## Proof the tests fail when the protection is removed
Same test file, DB migrated with the pre-fix migrations (`dbfix/oldmig`, the 12 migrations before `20261207001000`), in the PGlite harness:
```
current migrations (16): Tests 72 passed | 1 expected fail | 1 skipped (74)
old migrations    (12): security-rls.int.test.ts  Tests  41 failed | 16 passed (57)
```
Failing on the old schema: SEC-01 6 of 10 (the money, payout and PAID tests), SEC-02 12 of 13, SEC-03 7 of 7 non-control, SEC-04 4 of 5, SEC-05 7 of 7, SEC-07 5 of 9 (forged actor x2, routing delete x3). The 16 that pass on the old schema are controls (legitimate writes still work, own-row reads, cascade) or things the old schema already did (audit rows not editable by the app role). Example failures on the old schema: `STAFF reads no invoices, invoice lines or payments`, `ADMIN cannot select passwordHash...`, `a subcontractor changing addressId is rejected`, `a job cannot point at another company's customer...`.

## Failures and bugs
1. **SEC-08 boot check is not implemented** (backend left it out). Test is `it.fails` so the suite is green and flips red when the fix lands. Handoff: `handoffs/2026-12-07-qa-to-backend-sec08-boot-check.md`.
   Repro: `NODE_ENV=production`, strong secret, `TRUST_PROXY=1`, `DATABASE_URL` as a superuser, boot `AppModule`: `app.init()` resolves.
2. Not a bug but a trap, noted in the handoff: any Prisma `User` query without `select`/`omit` is now refused with 42501.
3. Frontend nits, no handoff file: the React setState-in-render warning above; the `drop-mock-service-worker` plugin in `apps/web/vite.config.ts` deletes `dist/mockServiceWorker.js` by a fixed path, so `vite build --outDir elsewhere` without mocks would still ship the worker script. My build test uses the default `dist/` for that reason.

## Could not verify
- **Real PostgreSQL.** Everything ran on PGlite (Postgres 19-based WASM build) over the socket server. CI integration runs Postgres 16: nothing version-specific is used, but run it there. The `statement_timeout` test is skipped on PGlite (it does not enforce the setting: a 2 s sleep ran 2006 ms with a 500 ms timeout) so it has never executed. Its assertion accepts the 503 from either SQLSTATE 57014 or Prisma's own transaction timeout, because both fire at 1000 ms.
- Docker was not available, so no `pnpm services:up` run.

## Coverage gaps
- Endpoint-level checks from the db and backend handoffs that need Phase 2 routes: 403 (not empty list) on invoice and payment routes for crew, `PATCH /jobs/:id` with forbidden fields, checklist DELETE over HTTP, 422 on a foreign `customerId`, one audit row per mutation, `page=10001` on real lists, `/docs` 404 on a deployed preview, SEC-10 role demotion end to end, demo admin cannot log in on a non-local seed.
- SEC-09 is enforced by the web test job (`pnpm --filter @dispatchly/web test` runs a real build). A separate CI step is optional: `VITE_USE_MOCKS= pnpm --filter @dispatchly/web exec vite build && test ! -e apps/web/dist/mockServiceWorker.js && ! grep -l "setupWorker\|x-demo-persona" apps/web/dist/assets/*.js`.
- `app_set_password_hash` and `app_set_totp_secret` are not exercised (no API route uses them yet).
- Not run: SEC-01/05 per-role checks for `quotes`, `bookings` and other tables (not in the security handoff).

## How to run
```bash
pnpm --filter @dispatchly/shared test && pnpm --filter @dispatchly/api test && pnpm --filter @dispatchly/web test
# integration: a migrated database whose login can SET ROLE dispatchly_app
pnpm services:up && pnpm --filter @dispatchly/db migrate:deploy
DATABASE_URL=... pnpm --filter @dispatchly/api test:integration
pnpm e2e            # E2E_PORT=xxxx if 5199 is busy
```
