# DB report: tighten city scope of schedule checks (2027-01-01)

**Branch:** `db/schedule-scope`. **Migration:** `20261227000200_schedule_city_scope` (three function bodies and one data step; no table or index change).

## Changes
- `app_schedule_check`, the booking trigger's message and stored override records carry detail for the caller's cities only.
- A CITY_MANAGER adds people who work in one of their cities to jobs of their cities.
- The double-booking rule and the override flow are unchanged. `app_schedule_check` keeps its signature and columns.
- No API change needed.

## Verified (throwaway local Postgres 16)
- `verify.ts`: 257 passed, 0 failed, fresh and upgraded from a database seeded from `main`.
- Upgrade changes no seeded row; the data step checked with a fixture. DOWN: schema dump equals the one before.
- Seed twice: identical except the one audit row with a random id (also on `main`). `race-check.ts` passes.
- API typecheck; unit 629 passed; integration 465 passed, 1 expected fail, 1 todo. `pnpm lint` 0 errors.
- Not run: E2E locally, Neon.
