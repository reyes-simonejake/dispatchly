# db -> backend
**Task:** Build the Phase 4c API on the database functions from migration `20261226000100_payroll_pay_runs`.
**Why:** the database computes every amount and is the only writer of pay tables. The app role has SELECT only (nothing on `pay_adjustment_keys`).

## Functions
All are SECURITY DEFINER, run by `dispatchly_app` only, inside the usual RLS transaction. Company, user, role and cities come from the session settings, never from parameters.

| Function | Returns (jsonb) | Who |
|---|---|---|
| `app_pay_run_build(p_city uuid, p_period_start date)` | `{payRunId, status, created, statementCount}` | ADMIN, the city's CITY_MANAGER |
| `app_pay_adjustment_add(p_statement uuid, p_amount integer, p_reason text, p_idempotency_key text, p_request_hash text)` | `{action: CREATE or REPLAY, statementId, lineId}` | same |
| `app_pay_adjustment_remove(p_line uuid)` | `{statementId, lineId}` | same |
| `app_pay_statement_approve(p_statement uuid, p_expected_net integer)` | `{statementId, payRunId, status, number, netMinor, payoutMinor, runStatus}` | same |
| `app_pay_statement_mark_paid(p_statement uuid)` | `{statementId, payRunId, status, number, runStatus}` | same |
| `app_job_payout_set(p_job uuid, p_user uuid, p_amount integer)` (`null` clears it) | `{jobId, userId, payoutMinor, payRunId}`; also recalculates the city's draft | same |
| `app_my_pay_statements(p_statement uuid DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)` | one row per statement, shaped as `MyPayStatement`; limit capped at 100 | any signed-in person, own APPROVED and PAID only |

- Nobody acts on their own statement. A CITY_MANAGER also cannot adjust, approve or mark paid any manager's statement (P7): that is 42501.
- `p_request_hash` is 64 lowercase hex characters; the key is 8 to 255 of `A-Za-z0-9_:.-`. A removed adjustment's key stays used.
- "My pay" must use `app_my_pay_statements` for every role, including a manager's own. Never build it from the tables.

## Errors
| SQLSTATE | Message starts with | Problem code | HTTP |
|---|---|---|---|
| PC001 | `commission_rule_backdated` | commission_rule_backdated | 422 |
| PC002 | `commission_rule_overlap` | commission_rule_overlap | 409 |
| PC003 | `commission_rule_locked` | commission_rule_locked | 409 |
| PC004 | `pay_run_draft_exists: <payRunId>` | pay_run_draft_exists (take `payRunId` from the message) | 409 |
| PC005 | `pay_period_invalid` | pay_period_invalid | 422 |
| PC006 | `pay_run_changed` | pay_run_changed | 409 |
| PC007 | `pay_statement_invalid_transition` | pay_statement_invalid_transition | 409 |
| PC008 | `pay_statement_own` | pay_statement_own | 403 |
| PC009 | `payout_amount_missing` | payout_amount_missing | 409 |
| PC010 | `payout_locked` | payout_locked | 409 |
| 22023 | `idempotency key reused` | idempotency_key_reused (existing) | as existing |
| 22023 | `invalid ...` (adjustment amount or reason, key or hash, payout amount, total too large) | validation error | 422 |
| 42501 | `not allowed` | forbidden; a missing row looks the same | 403 or 404 |
| 23514 | `invalid commission tiers`, `commission_rules_role` | validation error | 422 |

The custom `PC...` codes need mapping in `apps/api/src/common/db-errors.ts`; unmapped they become 500.

## Things the API must do
1. **After PC006 on approve**, the function has rolled back its own recalculation, so the stored draft is still stale. In a new transaction call `app_pay_run_build(city, periodStart)`, then answer 409.
2. **Rules** are written with normal inserts and updates (ADMIN, RLS). Triggers refuse overlap, past dates and edits of used or running rules, and write the audit row: do not write a second one. `used` is `usedAt IS NOT NULL`. A start of "now" is accepted with 5 minutes of clock slack.
3. **Audit:** the functions and triggers already audit build, adjustment, approval, payment, rule and payout changes.
4. `job_assignments.payoutMinor` is refused (PC010) for every writer once it is on an approved statement, including removing and re-adding the person with another amount.
5. Reads of runs, statements, lines and warnings are plain SELECTs under RLS. STAFF and SUBCONTRACTOR see only their own approved rows there, but those rows carry more than `MyPayStatement`, so do not serve them.
6. **Pay facts are frozen when a job becomes DONE.** For the app role: a supplied `completedAt` on the move to DONE is replaced by
   the database time; `completedAt` and `serviceId` cannot change on a DONE or PAID job; crew cannot be added, removed or re-led on a
   DONE or PAID job; an assignment's `jobId`, `userId`, `companyId` and `cityId` never change. Each refusal is 42501. The current API
   already does none of these (`job_closed` comes first), so 42501 can only surface if a job is finished between the check and the write.
   Also refused for the app role: a `startedAt` later than now (23514), deleting a job that was ever finished (42501), and anyone
   writing their own `payoutMinor` (PC008). DONE and PAID history rows take the database clock.
   Each person keeps the role and standard rate first recorded for a job, also after a reopen.
   **New warning kind `CREW_CHANGED`** (last value of `PayRunWarningKind`, with `jobId` and `userId`): that person is on a finished job
   but not in its recorded crew, so they are not paid automatically. It does not block approval, and is listed until an approved run
   has shown it.
7. Jobs finished before the migration are never paid (no pay facts), and do not appear in warnings. The screens should not promise otherwise.
8. A build can remove an empty draft of another period, and removes statements that no longer have any line: a statement id from an old draft may be gone (PC006 or 42501).

**Acceptance:** every `Phase4cProblemCode` is reachable through the API, and no API path sends an amount other than an adjustment or a subcontractor's agreed amount.
**Link:** `roles/db/reports/2026-12-26-phase4c-payroll.md`
