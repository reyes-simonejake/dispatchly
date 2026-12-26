# DB report: Phase 4c commission and pay runs (2026-12-26)

**Role:** role-db. **Branch:** `db/phase4c-payroll`. **From:** `docs/PAYROLL.md` and the backend handoff of 2026-12-26 (both on `backend/phase4c-payroll-contract`).

## Status
Database half built and checked. Nothing merged. Merge the contract branch first or together: the docs this refers to live there.

## Security review follow-up (SEC-63 to SEC-66)
- SEC-63: the app role can no longer change `jobId`, `userId`, `companyId` or `cityId` on an assignment. No function relied on it.
- SEC-64 and SEC-65: pay facts are recorded when a job becomes DONE and are the only source for people, roles, rates, service and the
  rule date. Finished jobs have a fixed finish time, service and crew for the app role. Jobs finished before the migration are never paid.
- SEC-66: the payout lock looks only at the company and city of the row being written.
- The non-PHP currency check in `verify.ts` now picks a DRAFT invoice in a fixed order.
- SEC-67 is left to the owner.
- SEC-68: the app role cannot set `startedAt` in the future; the first finish time is never later than now.
- SEC-69: the app role cannot delete a job that was ever finished, has pay facts or was cut over. An insert as DONE or PAID was already
  refused for everyone by the state machine.
- SEC-70: nobody writes their own payout, directly or through the function.
- SEC-71: DONE and PAID history times written by the app are `now()`. `job_status_events_write` is replaced; DOWN restores it.
- SEC-72: `app_job_payout_set` takes the person's booking lock before the row lock. The other new functions lock no assignment rows.
- SEC-73: pay facts to users is `ON DELETE RESTRICT`. The owner's replica-mode clean-up removes facts with their job through an
  `ENABLE ALWAYS` trigger; no application file changed.
- New warning `CREW_CHANGED` for someone on a finished job but not in its recorded crew.
- Each person keeps the role and standard rate first recorded for a job.

## Skills and MCPs
Skills `supabase-postgres-best-practices`, `owasp-security`, `prisma-orm-setup`, `prisma-postgres-setup` were loaded in the follow-up.
No MCP. Neon was not used; everything ran on a throwaway local Postgres 16.

## Files changed
- `prisma/migrations/20261226000100_payroll_pay_runs/migration.sql` (expand only, manual DOWN block inside)
- `prisma/schema.prisma`, `prisma/seed.ts`, `prisma/seed-payroll.ts`, `prisma/verify.ts`, `prisma/race-check.ts`, `prisma/README.md`
- `handoffs/2026-12-26-db-to-backend-phase4c-payroll.md`, `handoffs/2026-12-26-db-to-security-phase4c-payroll.md`

## Schema
- Enums `PayStatus`, `PayLineKind`, `PayRunWarningKind`.
- `commission_rules.usedAt`, guard and audit triggers.
- Tables `commission_earnings`, `pay_runs`, `pay_statements`, `pay_lines`, `pay_run_warnings`, `pay_adjustment_keys`; composite tenant and city foreign keys; RLS with SELECT only for the app role.
- Tables `job_pay_facts`, `job_pay_people`, `job_pay_cutover` (no app access) and the capture trigger on `jobs`.
- Guards on `jobs` (finish time, service) and `job_assignments` (crew, identity), and the payout lock on `job_assignments.payoutMinor`.
- Seven functions for the API (signatures and errors in the backend handoff).

## Indexes added
| Index | Purpose |
|---|---|
| `pay_runs_companyId_cityId_periodStart_idx`, `pay_runs_one_draft_per_city` (partial unique), `pay_runs_cityId_periodStart_key` | a city's runs; one draft; one per period |
| `pay_statements_companyId_userId_cityId_approvedAt_idx`, `pay_statements_companyId_cityId_status_idx`, `pay_statements_payRunId_userId_key`, `pay_statements_companyId_number_key` | own pay and carried balance; city inbox; uniqueness |
| `pay_lines_statementId_idx`, `pay_lines_jobId_userId_idx`, `pay_lines_companyId_cityId_idx` (partial), `pay_lines_one_per_job`, `pay_lines_broughtFromStatementId_key` | lines of a statement; what a job already paid; no double line or double carry |
| `commission_earnings_jobId_userId_key`, `commission_earnings_companyId_cityId_earnedAt_idx`, `commission_earnings_ruleId_idx` | one snapshot per person; build scan; rule lookups |
| `pay_run_warnings_payRunId_idx`, `pay_run_warnings_jobId_userId_idx` | warnings of a run; whether an approved run showed one |
| `job_pay_facts_companyId_cityId_firstDoneAt_idx` | a city's finished jobs up to the end of a period |

Plus unique `(id, ...)` keys as foreign key targets. EXPLAIN checks in verify (seq scan disabled) show index plans; no timing claim on large data.

## Verified
- Fresh database: all migrations and the seed.
- Database migrated and seeded from `main`: the new migration applies, rows are kept, all 121 finished jobs are cut over, a build in
  each of the 4 cities gives 0 statements, and reseeding works.
- Seed twice: identical (6059 rows), excluding `job_status_events` and one audit row whose random ids already come from triggers on `main`.
- DOWN block: the schema dump afterwards equals the one before the migration.
- `verify.ts` on two separate fresh seeds: 256 passed, 0 failed. `race-check.ts`: all scenes pass.
- The attack cases of each review round were run against the version of the migration they were written for: they fail there
  (scenes 5e and 5f deadlock on it).
- Parity with `packages/shared/src/payroll.ts`: commission 6000, split 3000, due 6000, tiers 3000, rule overlap 840, rule choice 2400
  cases and period bounds for 9857 dates (648 periods), 0 differ. Fixed vectors are in `verify.ts`, so CI needs no import.
- API integration suite on this schema: 27 files, 441 tests passed, 1 expected fail, 1 todo.
- `pnpm typecheck`, `pnpm lint` (0 errors, existing warnings), `prisma validate`. `prisma migrate diff` shows only the drift already on
  `main` (`webhook_events`, `payment_anomalies`).
- Not run: E2E locally (CI runs it), Neon.

## Contract changes
None to `packages/shared`. Readings chosen where the design was silent (`docs/PAYROLL.md` not edited):
1. What a job pays on is frozen when it becomes DONE (people, roles, rates, service, first finish time). The money snapshot is still made
   at the first build that sees the job as paid, from those facts. No trigger was added to the payment path.
2. "Earned" also needs received payments to have reached the invoice total once.
3. Manager commission goes to the city's active managers at the job's first DONE, and only for a job that had a cleaner or subcontractor
   on it. A reopen never re-reads them, and "no manager" stays none. Crew are replaced by a new DONE only while nothing is computed or
   approved, and each person keeps the role and rate first recorded for that job.
4. A CITY_MANAGER cannot act on any manager's statement (P7); an ADMIN does.
5. A rule already in force is frozen except its end, even if unused.
6. The role CHECK on rules is `NOT VALID`, so a database holding the old SUBCONTRACTOR rule still migrates. Nothing matches that rule.
7. An agreed subcontractor amount is fixed once approved; a later standard rate change creates no correction.
8. An empty draft run is dropped when another period is built.
9. New items for a person already approved in the current run go to the next run.
10. A statement holds at most 900 computed lines and 999 in all (the contract allows 1000).

## Needs
- backend: `handoffs/2026-12-26-db-to-backend-phase4c-payroll.md` (error mapping, rebuild after `pay_run_changed`).
- security: `handoffs/2026-12-26-db-to-security-phase4c-payroll.md`.

## Risks
- Cut-over: crew not yet paid for work finished before the migration must be paid outside the app, or by an adjustment on a later statement.
- Once commission is computed or a line approved, someone added to a reopened job is never paid for it automatically. The run warns
  (`CREW_CHANGED`); a manager adds an adjustment. The warning appears in runs whose period reaches the job's last finish.
- An assignment added at the very moment the job is finished may be missed by the capture, so that person is not paid automatically.
- A refund does not take the city lock. One that lands during an approval is deducted on the next run.
- A soft-deleted job gets no new or changed subcontractor line.
