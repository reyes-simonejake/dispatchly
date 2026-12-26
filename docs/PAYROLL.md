# Commission and pay runs design (Phase 4c)

**Owner:** role-backend. **Status:** design, 2026-12-26. The contract and the pure rules are in `packages/shared/src/payroll.ts`, with unit tests. The database is in migration `20261226000100_payroll_pay_runs` and the API in `apps/api/src/payroll`.

**Inputs:** SPEC 4.5, 4.10 and rules 5 and 6; demo step 8; `docs/PHASES.md` Phase 4.

**Not included:** hourly wages, salaries, tax, statutory deductions, and sending real money. "Paid" means someone recorded that they paid it.

## 1. Owner decisions (2026-12-26)

| # | Question | Decision |
|---|---|---|
| P1 | When is commission earned? | When the job's invoice is **paid in full**. |
| P2 | How does a crew share it? | **Equally.** The job pays one commission, whatever the crew size. |
| P3 | Are wages included? | **No.** Commission, subcontractor payouts and manual adjustments only. |
| P4 | Refund after commission was paid? | The matching share is **deducted from the next pay run**, on its own line. |

## 2. What each person earns

| Who | Amount | Earned when |
|---|---|---|
| **STAFF** on the job | Commission from the rule, split equally among the STAFF on that job | The job first becomes PAID |
| **CITY_MANAGER** of the job's city | Commission from the manager rule, split equally if the city has several | The job first becomes PAID |
| **SUBCONTRACTOR** on the job | Their agreed amount: `job_assignments.payoutMinor`, else their standard per-job rate `users.rateMinor`. Never commission | Job is DONE |

- **When:** a job becomes PAID when its invoice is paid in full, and stays PAID after a refund. The time comes from its status history.
- **Base amount:** the invoice's `subtotalMinor - discountMinor`. VAT is never part of it.
- **Missing amount:** a subcontractor with neither amount blocks approval of their statement (`payout_amount_missing`). It is never treated as zero.
- **No crew or no matching rule:** no commission, and the draft lists the job as a warning.

## 3. Choosing the rule

1. Keep the rules in force when the job was **first DONE** (`effectiveFrom <= first done < effectiveTo`). Neither a reopen nor the payment date selects a newer rule.
2. Take the most specific: service and role, then service only, then role only, then neither.
3. **Freeze who and what when the job becomes DONE** (SEC-64, SEC-65): the service, the crew with their roles and standard rates, and the city's managers at that moment. A manager who joins later is not paid for older jobs, and a later role or rate change does nothing. If the job is reopened, managers stay as first recorded, and each person already on it keeps their first recorded role and rate. Crew changes are picked up at the next DONE, unless pay was already approved. In that case the run warns `CREW_CHANGED`, and a manager can add an adjustment.
4. Snapshot the rule id, base amount and shares when the commission is first earned.

**Start date:** jobs already DONE or PAID when this ships are never paid automatically. They were settled outside the app.

**Changing a rule** means ending the old one and adding a new one. `effectiveFrom` cannot be in the past, two rules for the same service and role cannot overlap, and a rule that has been used cannot be edited or deleted. This is what makes "affects only jobs after its effective date" true, even for a job that is completed but not yet paid.

**Kinds:** PERCENT is `base * rateBps / 10000`. FLAT is one amount per job. TIERED charges each slice of **one job's** base at that slice's rate, so every line still traces to one job.

**Rounding:** half up to the centavo, once per job, using integers only. When a split leaves spare centavos, the crew lead gets the first, then the others by user id. The shares always add up to the job's commission.

## 4. Refunds and corrections: one formula

For each job and person:

```
due now  = share * min(paidMinor, totalMinor) / totalMinor      (once earned; rounded half up)
new line = due now - everything already on APPROVED or PAID statements
```

`paidMinor` is already net of refunds and lost disputes. So the same formula covers the first payment, a partial refund (a negative line), a repayment after a refund (a positive line), and nothing new (no line). Running it twice adds nothing.

- An invoice with a zero total counts as fully paid.
- **Subcontractors:** due now is the agreed amount while the job is DONE or PAID and they are on it, otherwise zero. A customer refund does not reduce it. A manager can add an adjustment.
- **Deductions larger than earnings:** the statement pays ₱0 and the remainder is carried to the next run as a visible "brought forward" line. A payout is never negative.

## 5. Pay runs and statements

- One pay run per **city and period**. Periods are the 1st to 15th and the 16th to month end, in the city's time zone.
- It includes everything earned before the period ends that no earlier statement holds, so late items are picked up.
- Only **one DRAFT run per city** at a time. With the formula above, this prevents paying the same job twice.
- A **statement** is one person's part of a run: `DRAFT → APPROVED → PAID`. The run is approved or paid when all its statements are.
- A draft can be recalculated freely. Approving recalculates under a lock and refuses with `pay_run_changed` if the total differs from what the approver saw.
- A draft may be built while its period is still running, but approved only after the period ends (`pay_period_invalid`).
- After approval, lines are frozen. Corrections go on the next run.
- A subcontractor's approved statement is their self-billing invoice, numbered on approval. It is not a tax document.

**Lines:** `COMMISSION`, `REFUND_DEDUCTION`, `SUBCONTRACTOR_PAYOUT`, `CORRECTION`, `ADJUSTMENT`, `BROUGHT_FORWARD`. All but the last two must have a job. A `REFUND_DEDUCTION` also names the refund when there is exactly one. An `ADJUSTMENT` needs a reason and an author.

## 6. Who can do what

| Action | ADMIN | CITY_MANAGER | STAFF, SUBCONTRACTOR |
|---|---|---|---|
| Read commission rules | Yes | Yes | No |
| Change commission rules | Yes | No | No |
| See runs and statements | All | Own cities | Own statements, once approved |
| Build a run, add adjustments, approve, mark paid | Yes | Own cities, **never their own statement** | No |
| Set a subcontractor's agreed amount | Yes | Own cities, until it is on an approved statement | No |

- Enforced in the API **and** in RLS.
- **The database does the sums.** Building, adjusting, approving and paying happen only in database functions, which calculate every amount from stored rows and never accept one from the API (except an adjustment). `payroll.ts` holds the same rules for demo mode, and tests check that the two agree to the centavo.
- STAFF and SUBCONTRACTOR see job reference, service, date and their own amount. They do **not** see the rate or base, because either reveals the customer's price.
- Every build, adjustment, approval, payment and rule change writes an audit row.

## 7. API

| Endpoint | Purpose |
|---|---|
| `GET /commission-rules`, `POST /commission-rules`, `POST /commission-rules/:id/end` | List, add and end rules |
| `POST /pay-runs` | Build or recalculate the draft for a city and period |
| `GET /pay-runs`, `GET /pay-runs/:id` | List; one run with statements and warnings |
| `GET /pay-statements/:id` | One statement with its lines and jobs |
| `POST /pay-statements/:id/adjustments`, `DELETE .../adjustments/:lineId` | Draft only |
| `POST /pay-statements/:id/approve`, `POST /pay-statements/:id/mark-paid` | Move a statement forward |
| `GET /me/pay-statements` | A person's own approved statements |
| `PUT /jobs/:id/assignments/:userId/payout` | Set or clear a subcontractor's agreed amount |
| `GET /jobs/:id/payouts` | The subcontractors on a job, their agreed amount, and whether it is locked |

- `POST /pay-runs` answers 201 for a new draft and 200 for a recalculated one. Every change to a statement answers with the whole statement.
- `/commission-rules`, `/me/pay-statements` and `/jobs/:id/payouts` return plain arrays; `/pay-runs` returns `{ items, total }`.
- Adding an adjustment needs an `Idempotency-Key`.
- When approval is refused with `pay_run_changed`, the draft has already been recalculated: reload it.
- `canAct` is false on the caller's own statement, and for a CITY_MANAGER on any manager's (P7). Acting anyway is a 403.

## 8. Order of work

One PR each, all based on `main`:

1. **backend:** shared contract and the pure calculator, with unit tests.
2. **db:** `commission_earnings` (the snapshot), `pay_runs`, `pay_statements`, `pay_lines`; functions, RLS and seed. Remove the seeded SUBCONTRACTOR commission rule, and lower the seeded manager tiers so one job can reach the second.
3. **backend:** the API above.
4. **frontend:** rules editor, pay runs, printable statement with links to jobs, and "My pay" for crew, in demo and real mode.
5. **qa and security:** tests from section 9, then a review before the API and screens merge.

## 9. Must be proven by tests

- The demo path: a job is done, the invoice is paid, and the commission is on the next run and links to the job.
- Changing a rule leaves jobs completed before its start date alone, including those paid later.
- Building or approving twice, or two approvals at once, never pays a job twice.
- Partial refund, full refund, refund then repayment, and lost dispute each give the exact centavos.
- Shares always add up to the job's commission, for any amount and crew size.
- No one approves their own statement. A manager cannot reach another city. STAFF and SUBCONTRACTOR see only their own approved statements, without rate or base.

## 10. Defaults the owner can still change

| # | Default |
|---|---|
| P5 | Pay runs are twice a month. |
| P6 | City managers earn commission on their city's jobs, as the seeded rules already assume. |
| P7 | City managers approve their crew's pay; an ADMIN approves the managers'. |
| P8 | Subcontractors are paid for a done job even if the customer has not paid. |
| P9 | Crew see their amount per job, not the percentage or the job's price. STAFF can already read price lists and their own quotes, so a cleaner who also handles quotes could work the rate out (SEC-67). |
