# backend: SEC-39 and SEC-40 (STAFF customer site data outside the SEC-32 window)
**Status:** done
**Skills used (in order):** `nestjs-best-practices`, `nestjs-patterns`, `javascript-testing-patterns`, `owasp-security`
**MCPs used:** none (no new library API; only Prisma filters and Nest decorators already used in this module)
**Files changed:**
- `apps/api/src/jobs/site-window.ts`: new pure `siteVisibleJobWhere(now)`, the SEC-32 window as a Prisma job filter, built from `SITE_LEAD_HOURS` and `SITE_RETENTION_HOURS` (no new numbers anywhere).
- `apps/api/src/customers/customers.service.ts`: `customerScopeWhere(principal, now = new Date())`; the STAFF job branch now carries `siteVisibleJobWhere(now)`. The lead branch is unchanged (not time-limited, exactly as `app_staff_lead_customer_ids()` in the database). Used by list, get, addresses, timeline and notes.
- `apps/api/src/customers/customers.controller.ts`: `GET /customers/:id/addresses` is `@Roles("ADMIN", "CITY_MANAGER")` (method-level, same style as `POST /customers` and `POST /customers/merge`); OpenAPI now documents the 403 `role_forbidden`.
- `packages/shared/src/customers.ts`: doc comment on `CustomerAddress` says managers and admins only. No schema change.
- Tests: `apps/api/test/unit/customer-scope.test.ts` (new), `apps/api/test/integration/security-customer-scope.int.test.ts` (new), `apps/api/test/integration/phase3-gaps.int.test.ts` (one case changed: STAFF now 403 on the addresses route, was 200/404).

**Verified:**
- Private `postgres:16-alpine` on `127.0.0.1:55731` (container `be-sec39-pg`, started and removed by me; ports 5173, 5199, 5321, 5330 and the shared 5432/6379 untouched). All migrations on `main` applied, `dispatchly_api` given a throwaway password, API under test logged in as `dispatchly_api`.
- Before the fix (tests written first, run on unchanged service and controller): 3 of 8 new integration tests failed (`SEC-39: STAFF whose only link is an old LOST lead get 403 and no access notes`: got 200; `SEC-39: STAFF inside the SEC-32 window of a job still get 403`: got 200; `SEC-40 (API alone): ... the service still answers 404 for the 60-day-old job's customer`: resolved with the customer). Unit: `the job branch of the STAFF scope carries the window ...` failed.
- After: 8 of 8 integration, 17 of 17 new unit. All non-Redis integration suites: 17 files, 220 passed, 1 expected fail, 1 todo (the expected-fail and todo were already there). API unit suite run three times: 438 of 438 each time, no flaky failure seen. `pnpm typecheck` and `pnpm lint` (api) clean; shared tests 105 of 105, shared typecheck clean.
- How the API-only check is proved: over HTTP, RLS already hides the old customer, so the HTTP test passes before and after. The "API alone" tests run the real `CustomersService` inside a SYSTEM database session (RLS does not narrow by person there) with a STAFF principal; a control assertion shows the SYSTEM session can read the customer, so the 404 comes only from the API filter.

**Contract changes:** `GET /customers/:id/addresses` is now managers and admins only (STAFF 403 `role_forbidden`, was 200 for their customers). Response shape unchanged. The web app does not call this route.
**Needs from other roles:**
- qa: see `handoffs/2026-12-17-backend-to-qa-sec39-sec40.md`.
- security: re-verify, see `handoffs/2026-12-17-backend-to-security-sec39-sec40.md`.
- db: none required. Optional owner decision raised by security (limit `app_staff_lead_customer_ids()` to open or recent leads) is not needed for SEC-39 now that the route is manager-only; left to the db role and the owner.
**Risks / open questions:**
- STAFF who held a LOST or old lead still see that customer's record (name, phone, notes) via `GET /customers/:id`. That matches the database rule ("the lead is the sales relationship") and was not part of these findings.
- Redis-backed suites were not run (they would need the shared Redis on 6379).
