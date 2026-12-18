# security: Phase 4a invoice API review (PR #92, with migration #91 and contract #89)

**Status:** done
**Skills used (in order):** `security-review` (diff `origin/main..origin/backend/phase4a-invoice-api`), `owasp-security`, `typescript-react-reviewer` (nothing to review: the PR has no web code)
**MCPs used:** none (no library behaviour was relied on without running it)
**Files changed:** this report, `handoffs/2026-12-18-security-to-backend.md`, `handoffs/2026-12-18-security-to-db.md`. No application code, tests, migrations or config.
**Scope:** PR #92 at `8be2bd3` (`backend/phase4a-invoice-api`), migration `20261218000100_invoices_payments_refunds` (#91) and the shared contract (#89), all on `origin/main` at `3cb36ba` plus the PR.

## How findings were verified

- **Run:** a private `postgres:16` container on `localhost:55436`, started and stopped by this review. All migrations applied, `dispatchly_api` given a throwaway password, the API under test logged in as `dispatchly_api` (non-owner, no BYPASSRLS).
- **Run:** the PR's own suite `invoices.int.test.ts` as `dispatchly_api`: 32 of 32 passed.
- **Run:** a scratch probe test (the real `AppModule` over HTTP with supertest, plus direct `DbContextService` calls, as `dispatchly_api`), probes P1 to P12 below. It lived only in the review worktree and was deleted, not committed.
- **Reading:** everything marked "reading".

**Exposure:** nothing is deployed. No finding is exploitable on a live system today.

## Verdict: MERGE AS IS

No Critical, High or Medium. The in-transaction SYSTEM step cannot be steered by a caller, does not outlive its one statement, and does not leak into pooled connections. The database stops cross-quote, cross-city, cross-company and double attaches (all run). Two Low findings are follow-ups, not merge blockers:

| ID | Sev | One line | Proof | Owner |
|---|---|---|---|---|
| SEC-41 | Low | `asSystemInCurrentTransaction` is a general "run any callback as SYSTEM" method on a shared service. Only a comment keeps it to one use. Replace it with the definer function before any Phase 4b payment route merges | run (not exploitable) / reading (reuse risk) | db, then backend |
| SEC-42 | Low | `payments_guard` lets a deposit be carried onto a VOID (or SENT) invoice of its quote, and lets a FAILED or PENDING deposit be carried at all | run | db |

**On the elevation:** acceptable as a temporary measure for 4a. It must be replaced by the SECURITY DEFINER function below before 4b (Stripe webhook, cash payments, refunds) merges. 4b adds the payment writers that would most likely reuse it. Spec for the function: SEC-41.

---

## 1. The elevation: `DbContextService.asSystemInCurrentTransaction`

`apps/api/src/db/db-context.service.ts:110-127`, single caller `apps/api/src/invoices/invoices.service.ts:257-262` (grep: no other use in `apps/api/src`).

| Question | Answer | Proof |
|---|---|---|
| Left open after success? | No. Back to `CITY_MANAGER`, the manager's user id and city list; inside it was `SYSTEM`, user `''`, cities `''` | run P1 |
| Left open after a thrown JS error the caller catches? | No. Restored; the next query in the same transaction ran as `CITY_MANAGER` | run P2 |
| Left open after a database error? | The restore fails, but the transaction is aborted. The caller's next statement (an attempted payment move) got `25P02` and nothing was written | run P3 |
| Leaks into pooled connections? | No. `set_config(..., true)` is transaction-local. After 10 elevations, 40 bare queries on the pool all saw `app.role = ''` | run P4 |
| Influenced by user input? | No. Payment ids come from `payments WHERE quoteId = <quote of the job> AND invoiceId IS NULL AND kind = DEPOSIT`, read under the caller's RLS. The quote comes from the job's booking. The invoice id is the row just inserted. The request body carries only `jobId`, and the job is RLS-read and `canAccessCity`-checked first. `app.company_id` is never touched | reading |
| Cross-quote attach (SYSTEM window, deposit of quote X onto invoice of quote Y)? | Refused by `payments_guard`, mapped to 409 `payment_state_conflict` | run P5 |
| Cross-city attach (deposit with `cityId` B, on the city-A quote, onto the city-A invoice)? | Never selected: the manager's RLS hides it, and only the city-A deposit was carried. Forced in the SYSTEM window, it is refused by FK `payments_invoiceId_companyId_cityId_fkey` | run P6 |
| Cross-company? | The SYSTEM window still filters on `app.company_id`: 0 rows of other companies visible | run P7 |
| Double attach or move? | Refused: an attached payment cannot be moved (`payment_state_conflict`, even for ADMIN) | run P8 |
| Audit names the real actor? | Yes (PR test "the manager's session is restored after the carry") | run (PR suite) |
| Deferred sum checks fooled by the window? | No. They run at COMMIT, after the restore, and are SECURITY DEFINER re-reads as owner | reading |

**Does the trigger restrict the deposit to the invoice made from its own quote and same company or city?** Partly. It checks `NULL -> value` once, the same `quoteId` and the same `companyId` (`migration.sql:317-325`). The city is enforced by the composite FK (P6). It does **not** check that the target invoice is DRAFT (or even not VOID), or that the payment is not FAILED. See SEC-42.

### SEC-41 [Low] A general SYSTEM-elevation primitive on a shared service (CWE-250, CWE-269, A01:2025; defence in depth)
**Location:** `apps/api/src/db/db-context.service.ts:110-127`
**Path:** any injected caller of `DbContextService` -> `asSystemInCurrentTransaction(work)` -> every query `work` issues on the request's `tx` runs with `app.role = SYSTEM` and no city list.
**Why it matters:** today it is not exploitable: one caller, no client input, and the database backstops hold (P1 to P8). But the method takes an arbitrary callback, and `DbContextService` is injected everywhere. Only a JSDoc comment prevents a second use. Two traps for a future caller:
1. Anything else in flight on the same `tx` during the window also runs as SYSTEM. Services already use `Promise.all` on `tx` (for example `invoices.service.ts:95`), so an unrelated query started in parallel would read every city.
2. A callback that builds its `where` from the request body turns into a cross-city IDOR inside the company.

4b adds the natural next callers (cash payments by a manager, refunds), so the risk grows with the next slice.
**Fix:** the db function asked for in `handoffs/2026-12-18-backend-to-db-phase4a-carry.md`, then delete the method. The function must check all of the following.

`app_carry_deposits(p_invoice uuid) RETURNS integer`:
- `SECURITY DEFINER`, `SET search_path = public, pg_temp`, owner = migration owner. `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE ... TO dispatchly_app` only.
- Caller: `app_role()` in (`ADMIN`, `SYSTEM`, `CITY_MANAGER`), else `42501`. STAFF and SUBCONTRACTOR get 42501, not 0.
- Lock the invoice: `SELECT ... FROM invoices WHERE id = p_invoice AND "companyId" = app_company_id() FOR UPDATE`. Not found raises 42501 (or `no_data_found`), the same as "not yours", so no existence leak.
- City: for `CITY_MANAGER`, `app_city_ok(invoice."cityId")` must be true, else 42501.
- Invoice state: `status = 'DRAFT'`, `"quoteId" IS NOT NULL`, `"paidMinor" = 0` (nothing carried yet), `"deletedAt" IS NULL`.
- Rows moved: `UPDATE payments SET "invoiceId" = p_invoice WHERE "quoteId" = invoice."quoteId" AND "companyId" = invoice."companyId" AND "cityId" = invoice."cityId" AND kind = 'DEPOSIT' AND "invoiceId" IS NULL AND status <> 'FAILED'`. The function derives every filter from the locked invoice and takes no payment ids from the caller.
- Then set `invoices."paidMinor"` to `sum(amountMinor - refundedMinor)` over that invoice's SUCCEEDED and REFUNDED payments, so the deferred `invoices_paid_sum_check` passes. Return the count.
- Touch no other table. Write no audit row (the API writes it as the real actor). `payments_guard` still runs on the update, as a second check.

Backend then calls `SELECT app_carry_deposits($1)` once, compares the returned `paidMinor` to what it priced (409 `state_conflict` if a webhook moved a deposit in between), and deletes `asSystemInCurrentTransaction`. Until then, keep the single-caller rule enforced by a test, not only by a comment: for example a unit test that greps `apps/api/src` for `asSystemInCurrentTransaction(` and expects exactly one call site.
**Confidence:** Confirmed that it is not exploitable today (run). The reuse risk is design (reading).

### SEC-42 [Low] The carry rule in `payments_guard` does not check invoice or payment status (CWE-841, A06:2025)
**Location:** `prisma/migrations/20261218000100_invoices_payments_refunds/migration.sql:317-325`
**Path:** an ADMIN or SYSTEM `UPDATE payments SET "invoiceId"` -> `payments_guard` checks only NULL -> value, the same quote and the same company.
**Attack (run P9):** an admin made an invoice from quote Q and voided it. Then, as ADMIN, `updateMany` set `invoiceId = <the VOID invoice>` on a FAILED deposit and a PENDING deposit of Q. Result: `{"count":2}`, committed. The paid-sum check counts only SUCCEEDED and REFUNDED payments, so nothing fired.
**Impact:** no API route does this today: `carryDeposits` filters out FAILED and targets the new DRAFT. Two consequences remain:
- **Stuck deposit.** In 4b, when that PENDING deposit succeeds, the webhook's update must raise the VOID invoice's `paidMinor`. The status/money CHECK forbids that (VOID has paid 0), so the webhook fails every retry. The customer's money is received but never recorded, and because the payment can never move off the invoice, it cannot be fixed.
- **No backstop.** The same rule would also let a 4b bug carry a deposit onto an already SENT invoice of the same quote, and the database would not stop it.

Integrity, not confidentiality. Only ADMIN and SYSTEM can write payments.
**Fix (db):** in the `NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId"` branch, also require:
- `NEW.status <> 'FAILED'`
- the target invoice has `status = 'DRAFT'`
- the target invoice has `"cityId" = NEW."cityId"`. The FK already holds this; the check gives a clear message.

Use the same checks in `app_carry_deposits`. Add a `verify.ts` case for each.
**Confidence:** Confirmed (run).

---

## 2. Access control (no findings)

- **STAFF and SUBCONTRACTOR:** class-level `@Roles("ADMIN","CITY_MANAGER")` (`invoices.controller.ts:18`). All five routes return 403, and in Postgres they see 0 invoices, lines and payments (PR suite, run). The policies use `app_is_manager()` (`migration.sql:468-495`).
- **City isolation:** `get`, `send` and `void` load under RLS and then check `canAccessCity`. Other city, other company and unknown id all return the same `not_found` body (run, PR suite). The list adds `cityId IN principal.cityIds` for non-admins, whatever `?cityId=` says (run: mgrB `?cityId=<A>` returns `{items:[],total:0}`).
- **`job_has_invoice` existence leak:** none. The job is RLS-read and `canAccessCity`-checked before the live-invoice lookup (`invoices.service.ts:140-143`), so `invoiceId` and `invoiceNumber` go only to someone who can already see that job. P10 (run): mgrB posting city A's invoiced job gets a body identical to an unknown id (`not_found`, "The job does not exist or you cannot access it."), with no `invoiceId` or `invoiceNumber`. The race path (`invoices.service.ts:173`, `db-errors.ts` 23505) carries no ids.
- **Mass assignment and `number`:** `CreateInvoiceFromJobInput`, `SendInvoiceInput` and `VoidInvoiceInput` are `strictObject`. P11 (run): `number`, `totalMinor`, `cityId` and a `unitPriceMinor` on a price-list line all return 400. `invoices_assign_number` also refuses a supplied number in the database. `companyId` and `cityId` are taken from the principal and the job, never from the body.
- **NUL and over-long input:** P11 (run): NUL in a custom line description returns 400, a 201-character description returns 400, NUL in the void reason returns 400, a non-uuid id returns 400.
- **Pagination and filters:** P11 (run): `page=0`, `page=99999999999`, `pageSize=101` and `overdue=yes` all return 400. `overdue` is server-side (`SENT`/`PART_PAID` and `dueAt < now`), never a stored status.
- **Audit content:** `create`, `send` and `void` record the number, status, ids, money totals, counts, dates and the void reason. There is no customer PII, discount reason or provider reference. `payments` in responses have no `providerRef`/`providerEventId` (`invoice-mapper.ts:40`, PR test). The `discountReason` in the detail goes only to managers (route roles).
- **Error text:** commit-time sum failures are parsed only to decide on a 500, and the body is the fixed "Something went wrong on our side." (PR test). An unrecognised commit error returns `null` from the mapper, which gives the generic 500. Trigger texts with ids map to fixed details (`db-errors.ts` TRIGGER_RULES). `priceFromQuote` logs only `quoteId` and an internal reason string (reading).

## 3. Money (no findings)

- **Totals:** totals come only from `computeInvoiceTotals`, either directly (`priceFromInput`) or through `snapshotFromQuote`, which recomputes and refuses any mismatch with the stored quote. The client never supplies totals (strict schema, run).
- **Quote-based jobs:** sending `lines`, `discountMinor` or `discountReason` returns 422 `invoice_lines_from_quote` (PR test, run).
- **Price-list lines** are priced by the server and checked for active and same city (`resolveQuoteLines`). Custom lines are typed by the manager, by design (SPEC: jobs without a quote).
- **Discount and VAT tampering:**
  - A negative discount returns 400 (P11).
  - A discount above the subtotal returns 422 `amount_invalid`.
  - VAT is the server constant `VAT_RATE_BPS`.
  - An overflow (2e9 x 99) returns 422 `amount_invalid` (P11), not a 500.
- **Inconsistent quote returns a 500:** reachable only through stored data. P12: even the owner's direct `UPDATE quotes SET totalMinor = totalMinor + 1` is refused by the quote CHECK. The 500 body is generic and the log has ids only.
- **Void and send:**
  - A paid, part-paid or deposit-carrying invoice cannot be voided: API `voidProblem`, guarded `updateMany ... paidMinor: 0`, and the DB status/money CHECK (PR suite, run).
  - A second send returns 409 and the due date does not move (PR suite).
  - `dueInDays` is bounded to 0..90 (P11: 1e9 returns 400).
- **Rule 3:** a job still cannot be PAID without a successful payment of its own (`jobs_status_guard`; PR test "rule 3 still holds", run).
- **Observation, not a finding:** a no-quote invoice whose lines total 0 moves straight to PAID on send (`invoiceStatusAfterPayments`, paid 0 >= total 0). This is consistent with the rules and needs no payment, but product may want zero-total invoices refused. Owner decision.

## 4. Notes for the 4b payment path (input for the next slice)

1. **Webhook signature:** verify the raw body with `stripe.webhooks.constructEvent` and the endpoint secret. The route needs the raw body (no JSON parser in front), and a missing or bad signature returns 400 `webhook_signature_invalid` with no detail. Reject events older than the tolerance (default 300 s), and check that the event's account and livemode match the config: livemode `false`, keys `sk_test_` and `whsec_` only, refused at boot otherwise.
2. **Replay and idempotency:** insert into `webhook_events(eventId)` first in the same transaction as the payment update, and treat a unique violation as "already processed, 200". Do the provider lookup (if any) before opening the transaction so it stays short.
3. **Server-side amounts:** never trust `amount` from the client or from Checkout metadata alone. Create the PaymentIntent or Checkout Session from the invoice's server-side `amountDueMinor`, store its id as `providerRef`, and on the webhook match on `providerRef` plus `amount_received` and currency `php` against the stored payment. On a mismatch, mark the payment FAILED or flag it, never credit a different amount.
4. **Company from the event:** resolve the company from the stored payment found by `providerRef`, never from event metadata alone. Then `runAsSystem(companyId)`.
5. **Payment writes:** these are ADMIN/SYSTEM in RLS. Manager cash entry (if SPEC wants it) needs its own definer function or a policy change, **not** a second use of `asSystemInCurrentTransaction` (SEC-41).
6. **Refunds:** only on SUCCEEDED, with an amount at most `amountMinor - refundedMinor` checked under `FOR UPDATE` (the database backstops exist). Use an `Idempotency-Key` on both the API route and the Stripe call.
7. **SEC-42 must be fixed before 4b,** or a PENDING deposit can end up stuck on a VOID invoice.
8. **Rate-limit and size-limit** the public webhook route, and log the event id and type only (no payload, no card data, no customer email).

## Checked with no finding

Secrets and config: no new env vars, keys or logged secrets in the diff. Auth: no change to login, tokens or 2FA in this PR. Uploads: none. Client bundle: no web code in this PR.
