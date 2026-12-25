# DB report: Phase 4b guards follow-up (SEC-51, SEC-52, SEC-53) (2026-12-19)

**Role:** role-db. **Branch:** `db/phase4b-guards-followup`. **From:** `roles/security/reports/2026-12-19-phase4b-payments-db-review.md`, `handoffs/2026-12-19-security-to-db-phase4b-followup.md`.
**Skills used:** `supabase-postgres-best-practices`, `owasp-security`. **MCPs:** none (throwaway local Postgres 16 only).

## Migration `20261219000300_payments_direct_write_guards`
One file, expand only, function bodies only (no table, column, index, policy or trigger change). DOWN block inside (the previous bodies, copied from the migrations that defined them). Verified both ways on the throwaway database: DOWN makes the new verify checks fail (7 of them), re-applying makes them pass. No applied migration was edited.

### SEC-51: direct card money writes by the app role
Inside a SECURITY DEFINER function `current_user` is the owner, so the guards tell the app role apart (`current_user IN ('dispatchly_app','dispatchly_api')`, the same test `payment_anomalies_guard` uses). A refused write is 42501 `not allowed`.

| Guard | Refused for the app role | Still allowed |
|---|---|---|
| `payments_insert_guard` | any `method = 'CARD'` row; any `providerRef`, `providerIntentRef`, `providerUrl`, `providerExpiresAt`; `createdById` other than `app_user_id()` | a CASH or BANK_TRANSFER payment created as the signed-in user (SYSTEM: creator NULL); the VOID and open-link checks of #95/#100/4b still run after |
| `payments_guard` | any UPDATE of a row whose old or new `method` is CARD | updates of CASH/BANK payments (refund sums, status), as before |
| `refunds_guard` INSERT | status other than PENDING, kind other than REFUND, a `providerRef`, a `succeededAt`, `createdById` other than `app_user_id()` | a PENDING REFUND as oneself (card or manual) |
| `refunds_guard` UPDATE | any change to a CHARGEBACK; a `re_` id set twice or on a non-PENDING row; FAILED on a refund that already has a `re_` id; SUCCEEDED on a refund of a CARD payment (or with a provider id); a settled time without the SUCCEEDED move | storing the `re_` id once on a PENDING refund (compare-and-set); FAILED on a PENDING refund with no `re_` id (Stripe refused it); SUCCEEDED on a refund of a CASH or BANK payment (money goes back by hand) |

The webhook, attach, close, sweep, carry and recompute functions, the 4a backfill and the seed all run as the owner and are unaffected. The deposit carry (`app_carry_deposits`) is a definer function, so carrying a CARD deposit still works through it and no longer through a raw UPDATE.

Decision D1 (ADMIN only for cash and bank): the manual path stays under RLS for ADMIN and now also needs `createdById = app_user_id()`; no `app_record_manual_payment` function was added (the report from security only asked for the binding). If the owner later says yes for CITY_MANAGER, that goes through a definer function, never a wider policy.

Side effect worth knowing: a BEFORE trigger runs before the RLS check on the new row, so STAFF or CITY_MANAGER inserting a CARD payment, or a payment with a wrong creator, now gets `not allowed` (the API maps it to 404 `not_found`) instead of an RLS refusal (403). Still a refusal; both are 42501.

### SEC-52: PAID job needs a PAID invoice
`jobs_status_guard` (still SECURITY DEFINER): a move to PAID needs an invoice of the job with `status = 'PAID'`, not any SUCCEEDED payment. `pay_recompute_invoice` sets the invoice PAID before it moves the job, in the same transaction, so the webhook path is unchanged (checked: the real `checkout.session.completed` moves invoice and job to PAID).

### SEC-53: flaky EXPLAIN checks in `verify.ts`
Three flaky classes, one honest rule: an EXPLAIN check asserts "an index answers this" (`Index Scan`, `Index Only Scan` or `Bitmap Index Scan`) and "no Seq Scan", never which of several equally good indexes the planner picks (`ANY_INDEX` in `verify.ts`). Changed: the open card of an invoice (4b), time off by person, the crew site lookup (was also pinning `jobs_address_live_idx`), and open quotes by expiry (flaked on a run without reseed). The rest of those checks already ran with `enable_seqscan = off` and keep their named indexes where only one index can serve.
Not changed: a second `verify.ts` run without a reseed still fails the JOB counter check (and sometimes one more plan check). That is existing behaviour; the README now says to run verify on a freshly seeded database.

## verify.ts: 226 checks (was 220), 0 failed
New checks reproduce each of security's runs, as `SET LOCAL ROLE dispatchly_app` (what the `dispatchly_api` login becomes) with ADMIN and SYSTEM contexts:
1. planted link (made-up session, URL, expiry, another user's key, bare CARD PENDING, a manual payment with a provider ref, wrong or missing creator): refused; the manager's `app_open_card_payment` then returns CREATE (it was REUSE/REPLAY), and attach still works.
2. lost real payment (CARD SUCCEEDED insert, flipping the open PENDING payment to SUCCEEDED or FAILED, a manual payment while the link is open): refused, nothing moves; the real `checkout.session.completed` through begin, the shared decision and apply credits the invoice and job to PAID.
3. forged refund (SUCCEEDED, SUCCEEDED with `re_`, PENDING with `re_`, chargeback, other creator): refused; PENDING as oneself works; card refund settle/fail-after-accept/second `re_` refused; the `re_` compare-and-set works; the webhook settles it.
4. what still works: BANK payment as oneself, manual refund opened and settled and failed, chargebacks untouched.
5. PAID on a deposit (PART_PAID invoice), by ADMIN and CITY_MANAGER: refused; allowed once the invoice is PAID.
6. `current_user` is `dispatchly_app` under the API's SET ROLE.
Existing checks were adjusted only where they inserted a payment or refund as the app role without a creator or with the default CARD method (they now bind `createdById` and use a manual method so they still prove the RLS policy, not the new guard).
Result: 226/0 on five fresh seeds in a row.

## race-check.ts: green (8 OK) three runs in a row
Scene 3 (void vs attach) wrote a CARD payment and raw-UPDATEd a deposit as the app role, which is the exact write SEC-51 removes. It now inserts a BANK payment as the signed-in user and carries deposits with `app_carry_deposits` (two quotes, because the function carries every deposit of one quote and one invoice may hold one open card). Scene 4b inserts its PENDING refund with `createdById`. The races proved are the same.

## API integration suites (as `dispatchly_api`, `API_DATABASE_URL`, throwaway DB, no Redis)
`pnpm test:integration`: 333 pass, 4 fail. All 4 write a CARD payment or a deposit as the app role, which is now refused by design. I applied the fixes below locally to prove them (337 pass, 0 fail) and reverted, because `apps/**` is not mine. Backend or QA applies them:
- `security-rls.int.test.ts` "STAFF cannot insert ... a payment": add `method: "CASH", createdById: ids.staffA`.
- same file, "CITY_MANAGER ... cannot record a payment": add `method: "CASH", createdById: ids.mgrA` (still 403 from RLS).
- same file, "ADMIN can record a payment": use `method: "CASH", createdById: ids.admin` (a CARD row is the webhook's, not ADMIN's).
- `invoices.int.test.ts` "a FAILED deposit is never carried": the direct ADMIN UPDATE of a CARD deposit is now refused earlier, as `not allowed`, so expect `{ status: 404, code: "not_found" }` (it was 409 `payment_state_conflict`).

## For others
- backend: `handoffs/2026-12-19-db-to-backend-phase4b-guards.md`. devops: `handoffs/2026-12-19-db-to-devops-verify-in-ci.md`.
- security: re-check SEC-51/52 closed; nothing else changed.

Throwaway Postgres (port 54951) and Redis (54952) containers were removed.
