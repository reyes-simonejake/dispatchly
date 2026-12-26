# DB report: Phase 4c commission and pay runs (2026-12-26)

**Role:** role-db. **Branch:** `db/phase4c-payroll`. **From:** `docs/PAYROLL.md` and the backend handoff of 2026-12-26 (both on `backend/phase4c-payroll-contract`).

## Status
Database half built and checked. Nothing merged. Merge the contract branch first or together: the docs this refers to live there.

## Skills and MCPs
None. Neon was not used; everything ran on a throwaway local Postgres 16.

## Files changed
- `prisma/migrations/20261226000100_payroll_pay_runs/migration.sql` (expand only, manual DOWN block inside)
- `prisma/schema.prisma`, `prisma/seed.ts`, `prisma/seed-payroll.ts`, `prisma/verify.ts`, `prisma/race-check.ts`, `prisma/README.md`
- `handoffs/2026-12-26-db-to-backend-phase4c-payroll.md`, `handoffs/2026-12-26-db-to-security-phase4c-payroll.md`

## Schema
- Enums `PayStatus`, `PayLineKind`, `PayRunWarningKind`.
- `commission_rules.usedAt`, guard and audit triggers.
- Tables `commission_earnings`, `pay_runs`, `pay_statements`, `pay_lines`, `pay_run_warnings`, `pay_adjustment_keys`; composite tenant and city foreign keys; RLS with SELECT only for the app role.
- Trigger on `job_assignments.payoutMinor`.
- Seven functions for the API (signatures and errors in the backend handoff).

## Indexes added
| Index | Purpose |
|---|---|
| `pay_runs_companyId_cityId_periodStart_idx`, `pay_runs_one_draft_per_city` (partial unique), `pay_runs_cityId_periodStart_key` | a city's runs; one draft; one per period |
| `pay_statements_companyId_userId_cityId_approvedAt_idx`, `pay_statements_companyId_cityId_status_idx`, `pay_statements_payRunId_userId_key`, `pay_statements_companyId_number_key` | own pay and carried balance; city inbox; uniqueness |
| `pay_lines_statementId_idx`, `pay_lines_jobId_userId_idx`, `pay_lines_companyId_cityId_idx` (partial), `pay_lines_one_per_job`, `pay_lines_broughtFromStatementId_key` | lines of a statement; what a job already paid; no double line or double carry |
| `commission_earnings_jobId_userId_key`, `commission_earnings_companyId_cityId_earnedAt_idx`, `commission_earnings_ruleId_idx` | one snapshot per person; build scan; rule lookups |
| `pay_run_warnings_payRunId_idx` | warnings of a run |

Plus unique `(id, ...)` keys as foreign key targets. EXPLAIN checks in verify (seq scan disabled) show index plans; no timing claim on large data.

## Verified
- Fresh database: all migrations and the seed.
- Database migrated and seeded from `main`: the new migration applies, existing rows are kept (the old SUBCONTRACTOR rule too), a build works on that data, and reseeding works.
- Seed twice: identical (5661 rows), excluding `job_status_events` and one audit row whose random ids already come from triggers on `main`.
- DOWN block: the schema dump afterwards equals the one before the migration.
- `verify.ts`: 242 passed, 0 failed. `race-check.ts`: all scenes pass.
- Parity with `packages/shared/src/payroll.ts`: commission 6000, split 3000, due 6000, tiers 3000, rule overlap 840, rule choice 2400 cases, 0 differ. Fixed vectors from it are in `verify.ts`, so CI needs no import. Period bounds were not compared case by case.
- API integration suite on this schema: 27 files, 441 tests passed, 1 expected fail, 1 todo.
- `pnpm typecheck`, `pnpm lint` (0 errors, existing warnings), `prisma validate`. `prisma migrate diff` shows only the drift already on `main` (`webhook_events`, `payment_anomalies`).
- Not run: E2E (no API or screens yet), Neon.

## Contract changes
None to `packages/shared`. Readings chosen where the design was silent (`docs/PAYROLL.md` not edited):
1. The snapshot is taken at the first build that sees the job as earned, not the instant it turns PAID. No trigger was added to the payment path, so a crew or manager change in between is included.
2. "Earned" also needs received payments to have reached the invoice total once.
3. Manager commission goes to the city's active managers at snapshot time, and only for a job that had a cleaner or subcontractor on it.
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
- The first build on an existing database picks up every past PAID job not yet on a statement. If some were already paid outside the system, they need negative adjustments.
- Rule choice follows `completedAt`, so whoever can edit that date can change which rule applies to a job not yet snapshotted.
- A refund does not take the city lock. One that lands during an approval is deducted on the next run.
- A soft-deleted job gets no new or changed subcontractor line.
