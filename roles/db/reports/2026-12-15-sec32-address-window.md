# DB report: SEC-32 crew address window
Branch `db/sec32-address-window`, migration `20261215000300_crew_site_window` (new, DOWN block, no applied migration edited). Verify: **130/130 on PGlite** (fresh migrate + seed) and **130/130 on real PostgreSQL 16** (docker `postgres:16-alpine`, `migrate deploy`, seed, verify). With the DOWN block applied the 9 window checks fail (negative control) and DOWN ran without error. `prisma validate` and `tsc --noEmit` clean; the Prisma schema did not change.

## Rule (owner decision: need-to-know plus storage limitation)
STAFF and SUBCONTRACTOR read the site of a job (the `addresses` row: line1/2, postcode, coordinates, contact name, access notes) only while ALL hold: currently assigned (a `job_assignments` row), job not soft-deleted, `now() >= scheduledStart - 24 h` (inclusive), and the job is open or `now() < completedAt / cancelledAt + 48 h` (exclusive; DONE and PAID use `completedAt`, CANCELLED uses `cancelledAt`; a closed job without its closing time fails closed). STAFF also lose the customer row and the customer's notes for a customer reached only through a job. Outside the window the row is not visible (zero rows); the job, checklist, photos, times and status history stay visible. ADMIN, CITY_MANAGER, SYSTEM unchanged. STAFF keeps SEC-17 scope (own jobs/leads/customers) and its city check; SUBCONTRACTOR keeps no customers, pricing, other crew or payroll.

## Schema changes
- `job_site_lead_time()` = 24 hours, `job_site_retention()` = 48 hours: the only two places with the numbers (IMMUTABLE, PUBLIC revoked, execute to `dispatchly_app`, like `job_photo_pending_ttl()`). A verify check changes them inside a rolled-back transaction and shows every edge moves, and that no other function holds a literal interval.
- `app_job_site_opens_at(start)`, `app_job_site_closes_at(status, completedAt, cancelledAt)` (NULL while open), `app_job_site_visible(status, start, completedAt, cancelledAt)`: the rule in one place.
- `app_staff_customer_ids()` replaced (same signature): the job part is windowed, the lead part unchanged. All STAFF reads of `customers`, `customer_notes` and the `addresses` UPDATE policy go through it, so they narrow together.
- Policies `addresses_staff_read` and `addresses_subcontractor_read` replaced (drop + create): the job-site branch is a correlated EXISTS over jobs and assignments with the window. Lead branch of STAFF unchanged.
- `app_job_site_windows(job_ids uuid[])` returns `("jobId", "opensAt", "closesAt", "visible")` for jobs the caller can read, so the API and crew screen never recompute the rule. SECURITY INVOKER, PUBLIC revoked.
- Index `jobs_address_live_idx ON jobs("addressId") WHERE "deletedAt" IS NULL` (jobs had no index on the address; the policy probes it). Partial, migration only, like the other partial indexes.

## Plans (EXPLAIN)
- verify check "crew job list path": with seq scan disabled the job list (`jobs` by start window) and the address lookup contain no Seq Scan, and the lookup uses `jobs_address_live_idx`.
- At scale (PG 16, 60 150 jobs, 120 195 assignments, 30 273 addresses, ANALYZE; a crew member with about 10 000 past assignments, the worst case), seq scan on, `EXPLAIN ANALYZE` as STAFF, address lookup for 5 jobs: **73 ms before (old policy, hashed walk of the whole history) to 0.95 ms after** (correlated probe per address: `jobs_address_live_idx`, then `job_assignments_jobId_userId_key`, loops = 2). SUBCONTRACTOR 0.16 ms. The crew job list uses the unchanged `jobs_field_read` policy and plan. Customers lookup for STAFF (`app_staff_customer_ids()`, a hashed walk of the history) is unchanged in cost: 36 ms before, 33 ms after for that worst-case person; not made worse, not improved (see follow-ups).
- A first version used a helper function; a SQL function containing a subquery cannot be inlined, so the planner could not see inside it. The EXISTS is therefore written in the policies.

## Verify: 10 new checks (SEC-32 section)
1. Each edge, 16 cases (24 h less/plus 1 s, 7 days, overdue open job, IN_PROGRESS, DONE/PAID 48 h less/plus 1 s and 30 days, CANCELLED now / 48 h less 1 s / 48 h plus 1 s / never opened), for STAFF and SUBCONTRACTOR: site, customer, notes follow the window; job, checklist, history never do; another address of the customer never shows.
2. Hidden values really gone: no direct select, no join from `jobs` returns line1, contact, access notes or coordinates; the job row (addressId) still reads.
3. ADMIN, CITY_MANAGER, SYSTEM see everything at every case; another city's manager nothing.
4. Unassigned STAFF and unassigned SUBCONTRACTOR, STAFF with a city list that excludes the job's city, another company's session, soft-deleted job, assignment removed (each person separately).
5. Two jobs at one address: open window of either keeps it; both expired hides it.
6. Lead path kept: a customer reached through the person's own lead stays readable (customer, notes, all addresses) after the window; a colleague without the lead and the subcontractor see nothing.
7. STAFF updates an address or customer only inside the window (rows 1 or 0 at every case); a subcontractor never writes an address and reads zero customers.
8. Constants are 24:00:00 and 48:00:00; no other function holds a literal; start inclusive and end exclusive proved to the microsecond with `now()` in the same statement; a DONE/CANCELLED job without a closing time fails closed; changing the two functions moves every edge.
9. `app_job_site_windows()`: opensAt is exactly start minus 24 h, closesAt NULL while open and about +48 h after DONE, only the caller's jobs, none for an unassigned person, not executable by PUBLIC.
10. EXPLAIN as above.
Table cases keep a 1 second margin (stored timestamps are milliseconds, `now()` has microseconds), exact edges are on the function.

## What this does not close (decisions or follow-ups)
- **Customer lookup cost.** `app_staff_customer_ids()` still walks the person's whole assignment history once per statement (36 ms at 10 000 jobs). Rewriting the customer, note and address-update policies as per-row probes (index `jobs(customerId)` exists) is a possible follow-up; no regression.
- **STAFF with a live lead** keeps the customer and all addresses of that customer without a time limit (the lead is the sales relationship, SEC-17).
- **Open jobs have no end.** A job left SCHEDULED weeks after its date keeps the window open until a manager closes or cancels it. A "stale open jobs" flag for managers is a possible follow-up (backend).
- **Photos and notes are not in the window.** `job_photos` (pictures of a home's interior) and `jobs.notes` stay readable to the assigned person indefinitely; same privacy question as the address, needs an owner decision.
- **`bookings`** behind an assigned job stay readable to STAFF forever: ids, times, status only, no address text.
- **Deactivated accounts** keep their open-job assignments until backend removes them (the review's third fix); the `from` bound on `GET /crew/jobs` is backend's.
- Seed: past demo jobs are outside the window, so a crew demo account sees addresses only on jobs near the seed's today; no seed change was needed.

## Anything others must update
- **Backend** (`handoffs/2026-12-15-db-to-backend-sec32.md`): do not select the required `address` relation for crew (Prisma fails the whole job when the row is hidden); load addresses separately, call `app_job_site_windows()`, return `address: null` + `site { visible, opensAt, closesAt }` (200, not 403/404), change `packages/shared` `CrewJobView` accordingly, treat 0-row address/customer updates as 404.
- **QA** (`handoffs/2026-12-15-db-to-qa-sec32.md`): 20-row matrix and negative checks.
- **Frontend** (`handoffs/2026-12-15-db-to-frontend-sec32.md`): placeholder copy, disabled buttons, refetch at `opensAt`/`closesAt`, no caching of the address, mock mode.
- **Security:** two policies replaced, one function replaced, six functions and one index added; no table or column change; all new functions have PUBLIC revoked and execute only for the app role.
