# backend -> security, qa
**Task:** Review and test the Phase 4c pay API (`apps/api/src/payroll`) before it merges.
**Why:** it exposes people's pay and lets managers approve it.

**Security, look at:** role and city checks on all 14 routes; `canActOnStatement` against `pay_statement_gate`; the approve route, which runs outside the request transaction; `GET /jobs/:id/payouts` (new); "My pay" returning only what `MyPayStatement` allows.
**QA, add:** a lost dispute and a repayment after a refund, end to end; a job finished before a rule change and paid after it; the pay screens in real mode once they merge.
**Acceptance:** `docs/PAYROLL.md` section 9.
