# DB report: pay follow-ups, SEC-75 to SEC-78 (2027-01-01)

**Branch:** `db/pay-follow-ups`. **Migration:** `20261227000100_pay_follow_ups` (functions and one trigger; no table, index or data change).

## Changes
- SEC-77: `app_job_payouts(p_job)`; backend handoff `handoffs/2027-01-01-db-to-backend-pay-follow-ups.md`.
- SEC-78: manager rule in `app_job_payout_set`, and in the payout trigger so a direct write follows it too.
- SEC-75: `jobs_pay_delete_guard` also runs on a change of `jobs.deletedAt`, including the update that finishes the job.
- SEC-76: `CREW_CHANGED` only for STAFF and SUBCONTRACTOR (role recorded for the job, else current).

## Verified (throwaway local Postgres 16)
- `verify.ts`: 261 passed, 0 failed, on a database migrated and seeded from `main` and then upgraded, and on a fresh one.
- Upgrade: 6060 rows before, none changed. DOWN: schema dump equals the one before.
- Seed twice: identical except the one audit row with a random id (also on `main`).
- `race-check.ts`: all scenes pass. API typecheck; unit 629 passed; integration 465 passed, 1 expected fail, 1 todo.
- `pnpm lint` 0 errors, `prisma validate`.
- Not run: E2E locally, Neon.
