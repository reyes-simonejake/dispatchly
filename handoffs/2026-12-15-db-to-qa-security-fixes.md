# db -> qa
**Task:** regression cover for SEC-33 and SEC-34. Branch `db/phase3-security-fixes`. Report: `roles/db/reports/2026-12-15-phase3-security-fixes.md`. `prisma/verify.ts` now has 120 checks (5 new "SEC-33/34" ones); CI already runs it on Postgres 16.

## Cases to cover in API and E2E tests (after backend wires the sweeper and the manager delete)
1. **Cap is not poisoned:** a STAFF member announces 45 photos and uploads nothing; the next announce after the 1-hour window (move the clock in the test, or insert rows with an old `createdAt` as the owner) returns 201, not 409. Within the hour, 40 live photos still gives 409 `photo_limit_reached`.
2. **Late confirm:** confirming a photo announced more than 1 hour ago is refused (409), the row stays PENDING.
3. **Sweeper:** run it (as SYSTEM) with N stale PENDING rows, a fresh PENDING and a READY: only the stale ones get `deletedAt`, their keys come back, the READY and fresh ones stay visible to crew, a second run returns nothing, a STAFF caller gets 42501. Objects for the returned keys are removed from storage.
4. **Manager soft delete** (once the route exists): manager of the city can; crew cannot (403); another city's manager gets 404.
5. **Booking race (real Postgres only):** `pnpm --filter @dispatchly/db exec tsx race-check.ts` (local throwaway DB, commits rows, leaves one audit row; reseed after). Expected: session 2 fails with 23P01 and exactly C and the overridden B remain. A QA-owned version through the API: two managers, one normal and one overridden booking for the same person at the same moment, expect one 200 and one 409. PGlite serialises connections and passes with or without the fix, so do not use it for this one.
6. Existing cases that must stay green: normal booking over an overridden one is 409; one override is single use; an override stops covering a moved job.
