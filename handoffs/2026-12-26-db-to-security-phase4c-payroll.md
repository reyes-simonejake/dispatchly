# db -> security
**Task:** Review migration `20261226000100_payroll_pay_runs` before the Phase 4c API and screens merge.
**Why:** it adds SECURITY DEFINER functions that compute and move pay.
**Look at:** the `app_pay_*`, `app_job_payout_set` and `app_my_pay_statements` gates (role, company, city, own statement, manager-on-manager); the triggers `job_assignments_payout_guard` and `commission_rules_audit` (also SECURITY DEFINER); RLS on the six new tables, including that STAFF and SUBCONTRACTOR can SELECT their own approved `pay_statements` and `pay_lines` rows directly; that no path lets a caller supply a computed amount.
**Since the first review (SEC-63 to SEC-66):** `job_assignments_crew_guard` and `jobs_pay_guard` (app role), pay facts captured by
`jobs_pay_facts_capture` (SECURITY DEFINER) into `job_pay_facts` and `job_pay_people` (no app access), `job_pay_cutover`, and the payout
guard's lookup limited to the company and city. SEC-67 is an owner decision and is unchanged. Each attack is replayed in
`prisma/verify.ts`; those cases fail on the previous version of the migration.
**Since the re-check (SEC-68 to SEC-73):** no future `startedAt` and `firstDoneAt` never after now; `jobs_pay_delete_guard`; own payout
refused in the payout guard; app-written DONE and PAID event times use `now()`; `app_job_payout_set` takes the booking lock before the
row (race scenes 5e and 5f); pay facts are RESTRICT on users, with `jobs_pay_facts_remove` (ENABLE ALWAYS) for the owner's replica-mode
clean-up.
**Please re-check:** managers are fixed at the first DONE (a reopen never re-reads them); a person keeps the role and rate first recorded
for that job; the crew is replaced after a reopen only while no commission is snapshotted and no line is approved.
**Acceptance:** no role can raise, approve or see pay it should not. Attack cases already covered are in the Phase 4c section of `prisma/verify.ts`.
**Link:** `roles/db/reports/2026-12-26-phase4c-payroll.md`
