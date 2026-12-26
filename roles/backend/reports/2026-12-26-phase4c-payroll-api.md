# Phase 4c payroll API

**Role:** backend. **Branch:** `backend/phase4c-payroll-api`. **Design:** `docs/PAYROLL.md` section 7.

## Built
- `apps/api/src/payroll`: commission rules, pay runs, statements (adjust, approve, mark paid), "My pay", subcontractor amounts.
- `db-errors.ts`: every `Phase4cProblemCode` from SQLSTATE PC001 to PC010. `pay_run_draft_exists` carries `payRunId`; no other value leaves a database message.
- Contract: `JobPayout`, and `GET /jobs/:id/payouts`, which the design did not have. Without it a manager could not see the amount they were about to change.

## Decisions
- The database does every sum and writes every audit row; the routes are `@AuditExempt` so there is no second row.
- Approve runs outside the request transaction. A refusal rolls back its recalculation, so the draft is rebuilt in a second transaction before the 409.
- A manager acting on another manager's pay gets a 403 with a reason. The database alone answers "not allowed", which would read as a 404 for a statement they can see.
- A person who has left the manager's cities shows as "Former team member", because row-level security hides their user row.
- "My pay" is for CITY_MANAGER, STAFF and SUBCONTRACTOR (`MY_PAY_ROLES`). Someone promoted to ADMIN cannot open their old payslips there.

## Tests
- `test/integration/payroll.int.test.ts` (17), `test/unit/payroll.test.ts` (15), and the OpenAPI list.
- Removing the draft rebuild or the own-pay check makes them fail.
- Full run: shared 264, API unit 629, API integration 459 passed (1 expected failure and 1 todo, both older).

## Not covered here
- A lost card dispute, and a repayment after a refund, through HTTP. The database tests cover the formula.
- QA tests and the security review.
