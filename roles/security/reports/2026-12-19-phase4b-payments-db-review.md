# security: Phase 4b payments migration review (PR #105)

**Status:** done
**Skills used (in order):** `owasp-security` (A01, A04, A05, A06, A08, A10; ASVS V8), `security-review` (diff `origin/main...origin/db/phase4b-payments`), `typescript-react-reviewer` (nothing to review: the PR has no web code)
**MCPs used:** none
**Files changed:** this report and `handoffs/2026-12-19-security-to-db-phase4b-followup.md`. No application code, tests, migrations or config.
**Scope:** PR #105, `prisma/migrations/20261219000200_payments_phase4b/migration.sql`, read against `docs/PAYMENTS.md` §14 (DB checklist, 12 items), my design review and its re-check addendum (SEC-43 to SEC-50), `roles/db/reports/2026-12-19-phase4b-payments.md` and `handoffs/2026-12-19-db-to-backend-phase4b-payments.md`. Reviewed at `209d07e`. The branch later moved to `82eab01`, which only adds one line to the test fixture in `apps/api/test/unit/invoice-policy.test.ts`. The migration is the same in both.
**Contract changes:** none
**Needs from other roles:** db: SEC-51 in a follow-up migration that merges **before** the 4b API PR. SEC-52 can come later. devops and qa: SEC-53.

## How it was verified

I ran everything on a throwaway `postgres:16-alpine` on port 54931 (databases `pr105`, `mainv` and `race`). The container is stopped and removed, and the worktrees are removed.

- **Run:** all migrations and the seed on the PR branch, then `verify.ts` and `race-check.ts`.
- **Run:** `verify.ts` on main's migrations as well, for residual (c).
- **Run:** two attack scripts as the `dispatchly_api` login. Each case used `SET LOCAL ROLE dispatchly_app` and the session context the case needed, and was rolled back unless noted. One link and one webhook credit were committed on purpose. The results are below.
- **Reading:** every function body, checked against the checklist line by line.

## Verdict: MERGE

No Critical, High or Medium findings. All 12 DB checklist items hold in the SQL, and the attacks below fail. SEC-43 to SEC-46 and SEC-49 are closed in the database. SEC-50 has what the database owes it.

Residual (a) is real, and it goes further than the db report says (SEC-51). An ADMIN, or any SYSTEM-context worker, can plant a card link with any `checkout.stripe.com` URL, any amount and any expiry. The row can be attributed to another user's idempotency key, and later pay-link calls hand that link out. Today only raw SQL can do this, because no API route writes payments yet. It does not block this expand-only migration. It **must** be closed before the 4b API PR merges, because that PR adds the manual-payment and refund write paths that would make it reachable.

| ID | Sev | One line | Proof | Owner | Gate |
|---|---|---|---|---|---|
| SEC-51 | Low | The app role (ADMIN or SYSTEM) can still write CARD payments and settled refunds directly. This bypasses the attach checks and the "no manual payment while a link is open" rule, can forge `createdById`, and can leave a real Stripe payment unrecorded (the webhook gets 500 forever) | run | db | before the 4b API PR merges |
| SEC-52 | Low | `jobs_status_guard` lets a CITY_MANAGER move a DONE job to PAID on a deposit alone (invoice PART_PAID) | run | db | follow-up, no gate |
| SEC-53 | Info | CI does not run `verify.ts`. The "2 failures" are pre-existing flaky EXPLAIN checks, and the PR adds one more flaky EXPLAIN check | run | devops, db | follow-up |

## Findings

### [LOW] SEC-51: Direct CARD and settled-refund writes by the app role (CWE-284, CWE-345, OWASP A01:2025, A08:2025)

- **Location:** `migration.sql:315-331` (`payments_insert_guard`), `:236-310` (`payments_guard`), `:335-367` (`refunds_guard`). The RLS policies `payments_insert/update` and `refunds_insert/update` from `20261207001000` use `app_is_admin()`, which includes SYSTEM.
- **Path:** an ADMIN or SYSTEM context (raw SQL today; later a bug or mass assignment in a payment or refund route, or any `runAsSystem` code) → `INSERT/UPDATE payments` or `INSERT refunds` → the guards accept it.
- **Proven (each case rolled back):**
  1. **Planted link.** As ADMIN I inserted a PENDING CARD payment on a SENT invoice. It had `amountMinor` 100, `providerRef` `cs_test_foreign`, `providerUrl` `https://checkout.stripe.com/c/pay/cs_test_foreign`, an expiry 30 days out, and `createdById` set to a CITY_MANAGER, with that manager's idempotency key. When the manager then called `app_open_card_payment` with a new key, the answer was **REUSE**, with the planted URL and amount. With the planted key the answer was **REPLAY**. This bypasses three things:
     - the attach function's session, URL and 24 h 5 min expiry checks (the guard only checks the URL prefix);
     - the rule that the amount comes from the invoice;
     - the SEC-43 binding to the caller (`createdById` is not tied to `app_user_id()`).

     A customer would be sent to pay a session on someone else's Stripe account.
  2. **Silent credit, and a lost payment.** While a real link was open, an ADMIN inserted a `CARD SUCCEEDED` row with a made-up `pi_` id (T7c), or flipped the open PENDING payment to SUCCEEDED (T7d). The invoice and the job were set to PAID in the same transaction, and the deferred checks passed. The `SYSTEM` context did the same (T7e). The manual-payment refusal does not apply, because it only covers `method <> 'CARD'`.

     After T7c, the customer's real `checkout.session.completed` gets `PAYMENT_SUCCEEDED` from `decidePaymentEvent`, because the card payment is still PENDING and `begin` does not return the invoice status. `apply` then refuses it with `invoice is not open for payment` (42501). The API answers 500, Stripe retries for days, and the real money is never recorded and never flagged.
  3. **Forged refund.** An ADMIN can insert a `SUCCEEDED` REFUND with a made-up `re_` id and `succeededAt`. Only the paid-sum deferred check stopped my probe, and an ADMIN can update `invoices.paidMinor` in the same transaction. That records money going out that never went out, and reopens the invoice.
- **Impact:** only ADMIN (the top tenant role) or a SYSTEM worker. No other company or city is reachable, and a CITY_MANAGER is refused by RLS (T7f, and the refund insert). The harm is to the integrity of the money rules: the DB is meant to own them ("the DB now owns the money rules", db handoff). The definer functions enforce them, but a direct write skips them.
- **Fix (one follow-up migration).** The definer functions run as the owner, so `current_user` inside them is the owner. The guard can tell them apart from the app role, the same way `payment_anomalies_guard` already does at `:213`:
  ```sql
  -- payments_insert_guard (INSERT)
  IF current_user IN ('dispatchly_app', 'dispatchly_api') THEN
    IF NEW."method" = 'CARD' OR NEW."providerRef" IS NOT NULL OR NEW."providerIntentRef" IS NOT NULL OR NEW."providerUrl" IS NOT NULL THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';   -- card payments only through app_open_card_payment
    END IF;
    IF NEW."createdById" IS DISTINCT FROM public.app_user_id() THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';   -- a payment is created as the signed-in user
    END IF;
  END IF;
  -- payments_guard (UPDATE): the app role never changes a CARD row (the webhook, attach, close and sweep run as the owner)
  IF current_user IN ('dispatchly_app', 'dispatchly_api') AND OLD."method" = 'CARD' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- refunds_guard (INSERT): people only open PENDING REFUNDs, as themselves, with no provider reference; settlement comes from the webhook
  IF current_user IN ('dispatchly_app', 'dispatchly_api')
     AND (NEW."status" <> 'PENDING' OR NEW."kind" <> 'REFUND' OR NEW."providerRef" IS NOT NULL OR NEW."createdById" IS DISTINCT FROM public.app_user_id()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  ```
  Keep the refund UPDATE that the API needs: storing the `re_` id by compare-and-set on a PENDING row (`docs/PAYMENTS.md` §14 API item 7). The 4a backfill and the seed run as the owner, so they are unaffected. Add verify cases for 1 to 3 above. Also check whether a CASH or BANK payment by a manager should be bound to `createdById = app_user_id()` too. That is the D1 path.

### [LOW] SEC-52: A job can be moved to PAID on a deposit alone (CWE-840, OWASP A06:2025)

- **Location:** `jobs_status_guard`, `20261214000300_job_state_machine/migration.sql:97-105` (unchanged by this PR; the db report names it as residual (b)).
- **Proven:** as CITY_MANAGER of the city, `UPDATE jobs SET status = 'PAID'` on the DONE job of a PART_PAID invoice (30 % deposit) succeeded (T10). The guard only asks for some SUCCEEDED payment on an invoice of the job.
- **Impact:** no money moves. The invoice still shows what is owed. But the job is now final, so it cannot be reopened, and crew can no longer add photos to it. It also disagrees with rule 3. The API never moves a job to PAID (`job-state.ts:14`, `PAID: []`), so only raw SQL or a future API bug reaches this.
- **Fix:** in the PAID branch, require `i."status" = 'PAID'`, not `p."status" = 'SUCCEEDED'`. `pay_recompute_invoice` already moves the job only after the invoice is PAID, so the definer path is unaffected. A follow-up is fine and there is no merge gate.

### [INFO] SEC-53: verify.ts is not in CI, and its EXPLAIN checks are flaky (residual (c))

This is not a vulnerability, but it means the "proven in verify" claims are not re-proven on every PR.

- **CI:** `.github/workflows/ci.yml` runs `db:migrate:deploy`, the runtime-role check, `test:integration` and `race-check.ts` (`:221`). It does **not** run `verify.ts`.
- **Pre-existing, or caused by this PR?** Pre-existing. Same container, fresh seed each time:

  | Run | main (179 checks) | PR (220 checks) |
  |---|---|---|
  | fresh 1 | 179/0 | 219/1: **new** 4b EXPLAIN "the open card of an invoice" |
  | reseed 1 | 178/1: crew site lookup EXPLAIN | 218/2: time off EXPLAIN + crew site lookup EXPLAIN |
  | reseed 2 | 178/1: crew site lookup | 219/1: crew site lookup |
  | reseed 3 | 178/1: crew site lookup | 219/1: crew site lookup |

  - The crew site lookup and time off failures happen on main's migrations too. They depend on planner statistics, not on this PR.
  - A second `verify.ts` run without a reseed also fails "JOB-000001..N counter matches", on main as well.
  - An explicit `ANALYZE` made more EXPLAIN checks fail, not fewer.
  - The PR does add one flaky check of its own. `verify.ts:4651` expects `payments_one_open_card|payments_invoiceId`, but the planner sometimes picks `payments_open_card_idx` with a filter on `invoiceId`. That is still an index scan and still correct.
- **Fix:**
  - db: assert "no Seq Scan on <table>" instead of naming an index, or add `payments_open_card_idx` to that regex.
  - devops: once verify is stable, run it in the db job on its own database after `seed`, like the race check.

## The 12 DB checklist items, checked against the SQL

| # | Item | Result | Where / how |
|---|---|---|---|
| 1 | SECURITY DEFINER, `search_path = public, pg_temp`, no PUBLIC, app role only, qualified calls, "not allowed" wording | holds | `pg_proc`: all 9 functions `prosecdef = t`, `proconfig = {search_path=public, pg_temp}`, `proacl = {dispatchly=X, dispatchly_app=X}`. The 8 `pay_*` helpers have no grant (calling `pay_recompute_invoice` as the app role gives `permission denied`). Every `app_*` call in the bodies is `public.`-qualified. The `dispatchly_api` login without `SET ROLE` is refused (NOINHERIT). |
| 2 | begin/apply refuse a user context, no SYSTEM widening | holds | ADMIN → `not allowed`. SYSTEM → `not allowed`. Only `app.city_ids` set → `not allowed` (the gate also checks `app.city_ids`, which is stricter than the checklist). |
| 3 | facts validated, `ON CONFLICT DO NOTHING`, facts, locks and txid stored, no GUC | holds | `:454-509`, `:537-539`. Exact key sets per kind, the type fits the kind, the id shapes, integer amounts, `createdAt` format. Deviation, accepted: a committed row with `processedAt IS NULL` (a defect: begin committed without apply) is deleted and re-inserted, so a retry is never swallowed. Concurrent deliveries still serialise on the primary key (race 4a). |
| 4 | lookups pinned | holds | Payment by `providerRef` or `providerIntentRef` plus `method = 'CARD' AND kind = 'PAYMENT'`, invoice locked and then payment `FOR UPDATE`, snapshot read after the lock. Refund: `paymentId` = the locked payment, kind from the prefix, `FOR UPDATE`. Hint: same payment, REFUND, PENDING, no ref, same amount. Run: a `re_` of another payment → `refund: null`. |
| 5 | apply uses the same txid, re-checks facts, invoice and job from the locked payment, never DRAFT/VOID, never un-PAID | holds | Run, all refused: begin committed then apply in a new transaction; a hand-set `dispatchly.payment_event`; amount 1 vs 974 400; USD; another intent; the same session under a new event id; a refund over the limit; a USD refund. The real event applied with invoice → PAID and job → PAID. A duplicate delivery → `duplicate`. |
| 6 | no app writes to `webhook_events`; anomalies: no INSERT, ADMIN-only resolve once, no DELETE | holds | INSERT, UPDATE and DELETE as no-context and as SYSTEM → `permission denied`. Anomalies: INSERT and DELETE → `permission denied`; a change to `amountMinor` → `permission denied` (column grant); a CITY_MANAGER or SYSTEM resolve → `UPDATE 0`; an ADMIN resolve as someone else → refused; an ADMIN resolve with `resolvedAt = 2000-01-01` → server time; a second resolve and an un-resolve → `UPDATE 0`. |
| 7 | global unique Stripe ids, prefix CHECKs, `reference`, amount/currency frozen once a session is attached | holds | `:84-121`. An ADMIN amount change on an attached PENDING payment → `amount, currency and session are frozen`. |
| 8 | one open card per invoice, manual refused while open, merged with void and VOID-attach | holds | A CASH payment while a link is open → refused. VOID while a link is open → refused. Race 3a-3d and 4c pass. The CARD case is SEC-51. |
| 9 | named-target check before the key; key bound to `(company, creator)`; attach checks | holds for the functions | Run: a CITY_MANAGER of city B with A's key on A's invoice → `not allowed`. Same caller, other invoice → `idempotency key reused`. Same caller, other hash → `reused`. ADMIN with the manager's key on another invoice → its own CREATE. A fake company → `not allowed`. STAFF → `not allowed`. A city B manager closing A's payment → `not allowed`. Direct table writes bypass the attach checks: SEC-51. |
| 10 | no-context sweeper, no ids | holds | `app_sweep_card_payments(now() + 10 days)`: `p_now` is clamped to `now()`. `app_fail_unresolved_refund` takes a refund id by design (SEC-50) and only fails a 24 h old reference-less PENDING REFUND; an unknown id → `false`. |
| 11 | no payload or personal data; enum parity | holds | The anomaly columns are ids, kind, amount, times and an ADMIN note. `webhook_events` keeps the normalised facts only (ids, amounts, currency, status, time). Enum parity is a verify check, and it passes. |
| 12 | verify and race prove it as `dispatchly_api` | holds, with SEC-53 | All the cases listed are present and pass. `race-check.ts` scenes 1-4 OK (4a one apply, 4b refund vs refund, 4c/4d link creates, 4e re-open vs late completion with no double credit). The EXPLAIN check is flaky (SEC-53). |

## Other attacks tried, all refused

- **search_path hijack:** as the app role I created `pg_temp.payments` and `pg_temp.webhook_events` and ran `SET search_path = pg_temp, public`, then called `begin`. It read and wrote `public` (0 rows in `public.webhook_events` for that event after rollback; `unknown_target` from the real table). The function's own `search_path` wins, and `pg_temp` is last. The app role has no CREATE on `public`.
- **EXECUTE rights for PUBLIC:** none on any new function or helper (`proacl` above).
- **Cross-company:** an ADMIN with a made-up company id → `not allowed`, and 0 anomaly rows visible.
- **Anomaly visibility:** two rows, one in city A and one in city B. ADMIN 2, SYSTEM 2, A's manager 1 (city A only), B's manager 1 (city B only), STAFF 0, SUBCONTRACTOR 0, no context 0, other company 0.
- **Direct refund over the limit:** refused by `refunds_guard` under the payment lock. Concurrent refunds: race 4b.
- **Unique-violation catch:** limited to the three named constraints (`:720`). A violation on `payment_anomalies (eventId, kind)` still raises.

## Answers on the db's residuals

- **(a) ADMIN can write a CARD SUCCEEDED payment directly:** confirmed, and wider than stated (SEC-51: planted links, forged creator, lost real payment, forged refund). **Follow-up, but a hard gate:** it must merge before the 4b API PR. It does not need to block PR #105, which is expand-only and adds no write route. If db can add it to this PR before merge, that is better still. The fix is about 15 lines in three guards.
- **(b) `jobs_status_guard` only requires a SUCCEEDED payment:** confirmed (SEC-52). **Follow-up, no gate.** No money moves and the API never sets PAID.
- **(c) verify.ts 218/2:** pre-existing planner flakes, also on main. The PR adds one new flaky EXPLAIN check. CI does not run verify.ts (SEC-53).

## Notes (not findings)

- The handoff and the report say keys are `[A-Za-z0-9_-]`, but the CHECK and the function accept `[A-Za-z0-9_:.-]` (`:98`, `:743`). The API's validator should match the SQL, or the docs should be corrected.
- For refunds there is no definer function, so the API does the idempotency replay itself. It must compare `paymentId` and `requestHash`, not only `(companyId, createdById, key)`. This goes to the 4b API review.
- `REFUND_SETTLE` for a CHARGEBACK does not compare the event amount with the stored chargeback amount (`:691`). The stored amount comes from a verified `DISPUTE_OPENED`, so nothing extra is credited or debited. Noted for completeness.
- Forged-but-signed-looking facts from a no-context caller with SQL access can still credit an invoice. That is by design (SEC-45): the HMAC check in the API is the boundary, and the DB makes a wrong decision fail loudly.
