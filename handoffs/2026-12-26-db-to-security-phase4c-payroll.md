# db -> security
**Task:** Review migration `20261226000100_payroll_pay_runs` before the Phase 4c API and screens merge.
**Why:** it adds SECURITY DEFINER functions that compute and move pay.
**Look at:** the `app_pay_*`, `app_job_payout_set` and `app_my_pay_statements` gates (role, company, city, own statement, manager-on-manager); the triggers `job_assignments_payout_guard` and `commission_rules_audit` (also SECURITY DEFINER); RLS on the six new tables, including that STAFF and SUBCONTRACTOR can SELECT their own approved `pay_statements` and `pay_lines` rows directly; that no path lets a caller supply a computed amount.
**Acceptance:** no role can raise, approve or see pay it should not. Attack cases already covered are in the Phase 4c section of `prisma/verify.ts`.
**Link:** `roles/db/reports/2026-12-26-phase4c-payroll.md`
