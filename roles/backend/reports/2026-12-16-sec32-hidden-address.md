# Backend report: SEC-32 hidden address (API side)
Branch `backend/sec32-hidden-address`. Works WITHOUT and WITH the db migration `20261215000300_crew_site_window` (PR #70); merge order: this first, then #70.

## Endpoints changed (response shape, additive except `address` now nullable)
- `GET /crew/jobs/today`, `GET /crew/jobs`, `GET /crew/jobs/:id`, `POST /crew/jobs/:id/start|finish`, `PATCH .../checklist/:itemId`, `PUT .../notes`: `CrewJobView` / `CrewJobDetail` now carry `address: {...} | null` (key always present) and `site: { visible, opensAt, closesAt|null }` (`CrewJobSite` in `packages/shared/src/jobs.ts`, strict). Hidden = `address: null`, `site.visible: false`, HTTP 200. A job that is not yours is still 404.
- `GET /crew/jobs`: `from` more than 7 days in the past (1 hour grace) is 422 `invalid_range`; when only `to` is sent, `from` defaults to 7 days back (was 24 hours). The 31-day span limit is unchanged.
- Manager routes, other crew fields, strict schemas: unchanged. Still no price, payout, customer, billing or other crew in crew responses.

## How it works
- `CREW_JOB_SELECT` no longer selects the `address` relation (a required relation makes Prisma throw when RLS hides the row). It selects `addressId` plus `cancelledAt`; `CrewService` loads the sites of all jobs with ONE `address.findMany` and a missing row means hidden.
- `apps/api/src/jobs/site-window.ts` holds the rule in one place: `SITE_LEAD_HOURS = 24`, `SITE_RETENTION_HOURS = 48`, pure `siteWindow(job, now)`. The database (`job_site_lead_time()`, `job_site_retention()`) is the source of truth; `test/unit/site-window.test.ts` pins both numbers to the db doc and tests every edge (24h inclusive, 48h exclusive, open job no end, DONE/PAID/CANCELLED, closed job without closing time fails closed).
- Defence in depth both ways: the address is shown only when the db returned the row AND the computed window is open (so the API hides it even before #70 is migrated); `site.visible` = both. If the two ever disagree the client gets the safer answer (hidden), never a half address.
- I did not call `app_job_site_windows()`: it does not exist on main, and computing keeps one code path that works on both databases. Possible follow-up once #70 is live: cross-check in a test.

## Open items from the task
2. Writes against a hidden address/customer: the API has NO address or customer update endpoint today (only create), so nothing can hit 0 rows. `mapDatabaseError` already maps Prisma `P2025` to 404 `not_found`; any future `update` (not `updateMany`) on a hidden row lands there. Nothing to change now.
5. Deactivated accounts: already denied at the next request (SEC-10 `principalStaleReason` `user_inactive`, every authenticated request). Removing their open-job assignments needs a staff deactivate endpoint, which does not exist yet: OPEN, add it with the staff module (delete `job_assignments` of open jobs in the same transaction).

## Tests
- Unit 419 pass, shared 105 pass, typecheck and oxlint clean.
- Integration (throwaway PGlite, 15 files, redis files excluded: no Redis here): 200 pass on main's 38 migrations AND 200 pass with #70's migration copied into a scratch dir (39 migrations).
- QA files touched, please review: `apps/api/test/integration/security-phase3.int.test.ts`: the two SEC-32 `it.fails` are now plain tests (detail after 48h is `address: null` and `site.visible: false`; 7-day bound is 422), plus one new test (job more than 24h away: null in detail and list, 200; moved into the window: address shows; not assigned: 404). The three tests that failed on #70 (SEC-35 x2, "a crew response never contains price") pass with the migration.

## Known breakage for others
- `apps/web` fails typecheck against the new shared type (`crew-job-card.tsx`, `crew-job-page.tsx`, `mocks/phase3.ts`: `address` nullable, `site` required). Frontend must adapt; I do not edit `apps/web`.

## Run it
`pnpm --filter @dispatchly/api test`; integration: serve PGlite with the migrations (`@electric-sql/pglite-socket`) and `DATABASE_URL=... pnpm --filter @dispatchly/api test:integration`.
