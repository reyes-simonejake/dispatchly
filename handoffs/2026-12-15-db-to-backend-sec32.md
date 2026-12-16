# db -> backend
**Task:** SEC-32 (crew keep customer address data for every past job). Branch `db/sec32-address-window`, migration `20261215000300_crew_site_window`. Report: `roles/db/reports/2026-12-15-sec32-address-window.md`. Owner decision: need-to-know plus storage limitation.

## The rule (enforced in Postgres, your API must follow it)
STAFF and SUBCONTRACTOR read a job's **site** (the `addresses` row: line1, line2, postcode, contactName, accessNotes, latitude, longitude) only while they are currently assigned to the job and `now()` is in this window:
- opens `scheduledStart - 24 hours` (inclusive),
- open jobs (SCHEDULED, IN_PROGRESS): no end,
- closes `48 hours` after `completedAt` (DONE, PAID) or `cancelledAt` (CANCELLED) (exclusive). A reopened job (DONE -> IN_PROGRESS) is open again.
STAFF also lose the **customer** (name, phone, email, notes) and the customer's notes for a customer they reached only through a job, under the same window. A customer reached through the STAFF member's own live lead stays readable (SEC-17), with all that customer's addresses.
Unchanged: the job row, checklist, photos, times, status history stay readable to the assigned person. ADMIN, CITY_MANAGER, SYSTEM see everything in scope as before. The numbers live in `job_site_lead_time()` and `job_site_retention()`; do not copy 24 and 48 into code.

## What changes for you
1. **The address row is simply not returned** (zero rows, no error, no SQLSTATE) when hidden. A job whose address is hidden is still returned by `jobs`.
2. **Prisma breaks on the nested select.** `CREW_JOB_SELECT.address` is a required relation; with the row hidden Prisma raises "Inconsistent query result: field address is required to return data, got null" and the whole job fails. Remove `address` from the nested select for crew and load it separately: read `addressId` from the job, then `tx.address.findMany({ where: { id: { in: ids } }, select: {...} })` (one query for a list). Missing id in the result = hidden. Never `include` it.
3. **Ask the database for the window, do not compute it.** `SELECT * FROM app_job_site_windows(ARRAY[...job ids]::uuid[])` returns `("jobId", "opensAt", "closesAt", "visible")` for the jobs the caller can read (`closesAt` is NULL while the job is open). Use `visible` to decide, and pass `opensAt` / `closesAt` to the client so it can say when the address appears. One call for a whole list.
4. **Response shape (suggested, needs a change in `packages/shared`, you own it):** in `CrewJobView` make `address` nullable (key always present) and add `site`:
   `address: { line1, line2, postcode, contactName, accessNotes, latitude, longitude } | null` and `site: { visible: boolean, opensAt: string (ISO UTC), closesAt: string | null }`.
   Hidden means `address: null` and `site.visible: false`; never a half-filled address, never empty strings (a blank `accessNotes` is a real value, so null must mean "not shown"). The list and the detail use the same shape. Hidden is **200 with null**, not 403/404: the person may still open the job to tick the checklist and add photos. Keep the Zod `strictObject` so nothing else slips in.
5. **Do not rely on the API alone:** if a mapper bug ever selects the address for a hidden job, RLS still returns nothing. Do not add a bypass (no SYSTEM role for crew reads, no SECURITY DEFINER read of addresses).
6. **Crew reads of customers:** the crew routes never read customers; keep it so (STAFF customer rows are now window-limited too, a route that reads them would show "customer not found" outside the window).
7. **Writes:** STAFF may edit an address or customer only while they can see it (the same window); outside it an UPDATE touches 0 rows. Handle 0 rows as 404 (as for any hidden row), not as a server error. SUBCONTRACTOR never writes addresses.
8. **Manager views unchanged:** no change to `MANAGER_JOB_INCLUDE` or the manager routes.

## Not in this migration (still yours, see the review)
- `from` of `GET /crew/jobs` has no lower bound beyond the 31-day span: limit it to about 7 days back (the review's second point). The window hides the address, not the job's existence.
- Deactivating a crew account should remove assignments to open jobs (the review's third point). Until then a deactivated person with an open job keeps the address until the job is closed.
- Job `notes` and photos are free text and pictures written by crew and managers; they are not covered by the window.
- Stale open jobs (SCHEDULED weeks in the past, never closed) keep the window open by the rule as written. A manager closing or cancelling them ends access; a sweeper that flags them is a possible follow-up.

## Verify against
`prisma/verify.ts`, section "SEC-32" (10 checks) is the executable spec.
