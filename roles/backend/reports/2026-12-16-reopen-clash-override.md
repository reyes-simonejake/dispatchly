# Backend report: reopen clash check and manager override
Branch `backend/reopen-clash-override`. Decision from the user: a manager (ADMIN or CITY_MANAGER, the same roles that may override a booking conflict) may override a reopen that clashes with another job, and must give a reason.

## Endpoint changed: `POST /jobs/:id/reopen` (managers only, unchanged)
- Request: `{ reason, override? }`. `override` is the existing `ScheduleOverrideInput` (`{ reason }`), optional, so old clients keep working. `reason` is still required (3 to 500, NUL-safe).
- New 409 `schedule_conflict` (same body as booking: `conflicts[]`, `overrideAllowed`). Repeat the SAME request with `override: { reason }` to reopen anyway. The check is the booking guard (`ScheduleGuard.run`): another job for the same crew in the same time (including the travel buffer), approved time off, off shift. The job's own slot is excluded.
- BUG FIX (found by QA): reopening a SCHEDULED job used to return 200 and start it. Now 409 `job_invalid_transition`. IN_PROGRESS is 409 `job_invalid_transition`, PAID and CANCELLED are 409 `job_closed`. Crew and subcontractors are 403 (class-level role guard, plus `job_reopen_forbidden` in the service). The status check runs before any clash check, so an override can never start a job.
- Audit: a plain reopen is an `UPDATE` row as before. An overridden reopen is an `OVERRIDE` row on the job: `reason` = the reopen reason, `before` keeps the old status, finish time and on-site minutes (SEC-35), `after` = `{ status, overridden: true, overrideReason }`. The database also writes its own append-only `schedule_override` audit row with the override reason.
- No response shape change (still `JobDetail`).

## Contract (packages/shared), backward compatible
- `ReopenJobInput`: added optional `override: ScheduleOverrideInput`.
- `ScheduleOverrideInput.reason` now rejects NUL bytes (`safeText`). Before, a NUL got through Zod and failed in Postgres. This also tightens booking, assign, reassign and reschedule overrides (they used the same schema); no valid input changes.

## Two things that differ from the task text (please confirm)
1. Override reason length is 5 to 500, not 3 to 500. The task said to reuse the booking override validation, and that one is 5 to 500 (the database function enforces 5 as well). The reopen reason itself stays 3 to 500.
2. A missing or short override reason is 400 `validation_failed`, not 422. That is how every Zod failure and the booking override already answer in this API (`phase3.int.test.ts` expects 400 for a short booking override). A 422 here would be the only exception.

## Behaviour change to expect
Reopening a finished job whose crew has an overlapping job (typically one booked with an override) now needs an override. The existing phase 3 test "crew cannot reopen... a manager reopens" hit exactly this and was updated to expect 409 then 200 with an override.

## Tests
- Unit: `test/unit/job-state.test.ts` (`judgeReopen`: every status and role), `packages/shared/src/phase3.test.ts` (override schema, NUL, too short).
- Integration (real Postgres, `test/integration/reopen-clash.int.test.ts`): clash 409 names the clashing job and changes nothing; override without a usable reason (empty, short, NUL, too long, unknown key) 400; manager override 200 with `OVERRIDE` audit row and `schedule_override` row; crew 403 (also with an override); other city's manager 404 and cannot override; SCHEDULED, IN_PROGRESS reopen 409 and nothing starts; cancelled job `job_closed`; reopen without a clash is a plain `UPDATE` and an unneeded override is ignored (no override row).

## Schema changes needed from db
None.

## How to run
`pnpm services:up && pnpm db:migrate:deploy`, then with `DATABASE_URL`/`DIRECT_URL` set to the compose Postgres: `pnpm --filter @dispatchly/api test`, `pnpm --filter @dispatchly/api test:integration`, `pnpm --filter @dispatchly/api typecheck`, `pnpm --filter @dispatchly/api lint`.
