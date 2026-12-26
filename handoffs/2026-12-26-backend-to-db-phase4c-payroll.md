# backend → db
**Task:** Tables, functions, RLS and seed for commission and pay runs (Phase 4c).
**Why:** `docs/PAYROLL.md` is the design. `packages/shared/src/payroll.ts` holds the enums and the reference calculator: your SQL must agree with it to the centavo.

**Exact change needed**
1. **Enums:** `PayStatus`, `PayLineKind`, same values and order as shared.
2. **`commission_rules`:** a `usedAt` or equivalent "used" fact; no overlap for the same service and role (treat null as a value); valid tiers; role is null, STAFF or CITY_MANAGER. A used rule is frozen except for its end, no rule is deleted once used, and the app role cannot start or end one in the past.
3. **`commission_earnings`:** the snapshot, one row per job and person: rule, base, job commission, share, shared by, role, earned at. Never updated or deleted.
4. **`pay_runs`** (unique city and period; one draft per city), **`pay_statements`** (one per run and person; number `PS-000123` from `company_counters` on approval; approver, payer, times) and **`pay_lines`** (amount, kind, job, refund, earning, reason, author). Lines freeze on approval. Nothing is hard-deleted after approval. Composite tenant and city foreign keys, as elsewhere.
5. **Functions,** the only writers. Suggested: `app_pay_run_build(city, period_start)`, `app_pay_adjustment_add(statement, amount, reason, idempotency key, request hash)`, `app_pay_adjustment_remove(line)`, `app_pay_statement_approve(statement, expected net)`, `app_pay_statement_mark_paid(statement)`, `app_job_payout_set(job, user, amount)`. Each checks role, city and "not my own statement" itself, takes one lock per city, and raises a distinct error for every `Phase4cProblemCode`. List the SQLSTATE and message for each in your handoff back.
6. **Rebuilding a draft** keeps its adjustments and replaces only computed lines. Approving recalculates first and refuses if the net differs from `expected net`.
7. **Brought forward:** the negative remainder of the person's last approved statement in that city, used once, and only when they have another line.
8. **RLS:** ADMIN all; CITY_MANAGER own cities; a person their own APPROVED or PAID statements. Rows cannot hide columns, so STAFF, SUBCONTRACTOR and a manager reading their own pay must not reach base, rate, share count or rule: give them a function or view with only the `MyPayStatement` fields.
9. **Seed:** drop the SUBCONTRACTOR commission rule; lower the manager tiers so one job reaches the second. Build past periods through the functions so history is approved and paid, the last ended period has a draft to approve, and there is at least one refund deduction, adjustment, carried balance and missing subcontractor amount. Stay deterministic.

**Acceptance**
- `verify.ts` covers every rule above, including attacks as each role: direct writes, another city or company, own statement, a changed frozen line.
- A race check: two builds, two approvals, and a refund during approval never pay a job twice.
- A parity check against `payroll.ts` over many amounts, crew sizes, tiers and paid fractions.
- Migrations apply to a fresh and to an already seeded database.
