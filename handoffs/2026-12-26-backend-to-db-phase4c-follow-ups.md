# backend -> db
**Task:** Small follow-ups from the pay API review. One PR.
**Why:** a person's role can change after a job is finished, and two places then disagree.

1. **SEC-77:** a manager-only read function for a job's subcontractors, using the role recorded at DONE (`job_pay_people.role`) and the current role only when nothing is recorded, as `app_job_payout_set` does. Return `userId`, `payoutMinor`, `locked`. The API will use it for `GET /jobs/:id/payouts`, which today goes by the current role.
2. **SEC-78:** in `app_job_payout_set`, apply the manager check of `pay_statement_gate` (P7), so only an ADMIN sets an amount for someone who is now a manager.
3. **SEC-75 and SEC-76**, already agreed with security.

**Acceptance:** `verify` covers each; the API integration tests still pass.
