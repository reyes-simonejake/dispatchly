# security: Phase 4b payments design review (PR #99)

**Status:** done
**Skills used (in order):** `security-review` (diff `origin/main...origin/backend/phase4b-payments-contract`), `owasp-security` (A01, A04, A05, A06, A08, A09, A10; ASVS V2, V8, V16), `typescript-react-reviewer` (nothing to review: the PR has no web code)
**MCPs used:** none (no library behaviour is relied on below that was not either run or already in the repo)
**Files changed:** this report, `handoffs/2026-12-19-security-to-backend-phase4b.md`, `handoffs/2026-12-19-security-to-db-phase4b.md`, `handoffs/2026-12-19-security-to-qa-phase4b.md`. No application code, tests, migrations or config.
**Scope:** PR #99 at `origin/backend/phase4b-payments-contract` (`docs/PAYMENTS.md`, `packages/shared/src/payments.ts`, `payments.test.ts`, `problem-codes.ts`, the backend report and the five handoffs), read against `origin/main` at `c0c4c68` (4a migration `20261218000100`, `20261218000200_carry_deposits_definer`, `setup-app.ts`, `json-only.ts`, `tenant-transaction.interceptor.ts`) and my 4a review section 4.
**Contract changes:** none
**Needs from other roles:** backend: amend `docs/PAYMENTS.md` §4 and §7 and the db handoff (SEC-43, SEC-44) before merge. db: build the 4b migration to the checklist below. qa: regression tests listed in the qa handoff.

## How findings were verified

- **Run:** the PR's own suite, `vitest run src/payments.test.ts` in a detached worktree of the PR branch: 69 of 69 passed.
- **Run:** a scratch probe test (deleted afterwards, not committed):
  - Header parser: a repeated `Stripe-Signature` header (Node joins it as `t=1,v1=…, t=2,v1=…`) is refused; v0-only is refused; v0 next to v1 keeps only the v1; upper-case hex v1 is ignored; `t=-1`, `t=1e3` and a header over 4 KiB are refused; tolerance 0, NaN and 601 throw; 301 s old is `too_old`, 301 s ahead is `too_new`, 300 s ahead is `ok`.
  - Boot gate: `sk_live_…` and a trailing newline are refused; `rk_test_…` + `whsec_…` pass.
  - `normalizeStripeEvent`: a non-UUID `dispatchly_refund_id` (`x' OR 1=1`) becomes `refundHint: null`; `livemode: true` is classified before anything else; a missing `livemode` is `malformed`.
  - **Property fuzz of `decidePaymentEvent`, 300 000 random (event, stored payment, stored refund) triples, all nine event kinds, integer amounts:** 0 violations. `PAYMENT_SUCCEEDED` appeared 349 times and only for CHECKOUT_PAID + stored PENDING + equal amount + PHP on both sides. `REFUND_INSERT` appeared 1 285 times and was always on a SUCCEEDED payment, with no stored refund, PHP, `1 <= amount <= refundableMinor`. `REFUND_SETTLE` only moved a PENDING refund (and for refund events only at the same amount). `PAYMENT_FAILED` only hit a PENDING payment. Nothing threw.
  - The same fuzz with a non-integer amount (1.5) does produce a `REFUND_INSERT` of 1.5. This is **not reachable**: `normalizeStripeEvent` only emits integers (`minor = z.number().int()`), and the column is `INTEGER`. Recorded as information only.
- **Reading:** everything else, marked "reading". No container was started: the design has no SQL yet, so there was nothing to probe in Postgres.

**Exposure:** nothing is built or deployed. Every finding is about the design the 4b API and DB PRs will implement.

## Verdict: MERGE AFTER FIXES (design text only)

No Critical or High. The pure rules are correct: the fuzz found no path that credits money without a verified, matching event, and no path that marks a job PAID except through a PAID invoice. Option C is the right shape. Two Medium findings change what role-db will build. They must be written into `docs/PAYMENTS.md` (§4, §7) and the db handoff **before** this PR merges, so the migration is not built on the weaker version. No change to `payments.ts` is required.

| ID | Sev | One line | Proof | Owner |
|---|---|---|---|---|
| SEC-43 | Medium | Idempotency replay is keyed on `(companyId, key)` plus a hash of the body only. The pay-link body is always `{}`, so a reused key returns **another invoice's** payment and link, across cities, from a SECURITY DEFINER function that bypasses RLS | reading | backend (design), db |
| SEC-44 | Medium | The database never sees the event's amount, currency, intent or status. `app_payment_event_apply` trusts the TypeScript decision for the one move that credits money, and binds `begin` to `apply` through a custom setting any session can write | reading (fuzz shows the TS is right today) | backend (design), db |
| SEC-45 | Low | "No user context" is a correctness gate, not a security boundary, and it contradicts the sweeper design (workers run as SYSTEM, so they would be refused) | reading | backend, db |
| SEC-46 | Low | Provider lookups are not pinned tightly enough: the refund is found per company, not per locked payment; the payment lookup does not filter method; nothing says where a manual payment's bank `reference` is stored | reading | db, backend |
| SEC-47 | Low | Webhook front door: the 600/min limiter runs after the 256 KB raw read, and the raw parser must be mounted before `setup-app.ts:22` or every event fails closed | reading | backend |
| SEC-48 | Low | No audit-log rows are specified for pay-link create and cancel, manual payment, refund and anomaly resolve | reading | backend |

---

## Findings

### [MEDIUM] SEC-43: Idempotency replay is not bound to the target or the caller (CWE-639, OWASP A01:2025 Broken Access Control, A06:2025 Insecure Design)

**Location:** `docs/PAYMENTS.md` §4 (`app_open_card_payment`: "Same key and same hash returns the earlier row"), §7 ("the key and a SHA-256 of the canonical body are stored on the row it created … unique per company. A retry with the same key and body answers with the first result"), `handoffs/2026-12-19-backend-to-db-phase4b-payments.md` §1, §2, §5.3. `packages/shared/src/payments.ts:85` (`CreatePaymentLinkInput = z.strictObject({})`).

**Path:** `POST /invoices/:B/payment-link` with `Idempotency-Key: K` → `app_open_card_payment(B, K, sha256("{}"))` (SECURITY DEFINER, so RLS does not filter) → finds the row with `(companyId, idempotencyKey) = (company, K)` created earlier for invoice A → hash matches, because every pay-link body is `{}` → returns payment A: its invoice id, amount and Stripe Checkout URL.

**Impact:**
- **Cross-city read.** A CITY_MANAGER of city Y who sends a key first used by someone in city X gets city X's invoice id, amount and live pay link. The same holds for refunds (`POST /payments/:id/refunds`: the body `{amountMinor, reason}` does not contain the payment id) and manual payments (the body does not contain the invoice id). The precondition is knowing another user's key. Keys are client-chosen, 8+ characters, and not required to be random, so this is Medium, not High.
- **Integrity, no attacker needed.** A frontend bug that reuses a key (a retry wrapper that keeps the key across two invoices, a key derived from a counter) answers "here is your link" with **another invoice's** link. The customer then pays the wrong invoice, and the webhook credits it correctly to that other invoice. For refunds, the admin is told "refund created" for a payment that was not refunded.

**Fix (design, then db and API):**
1. The request hash covers the method, the route template, the path ids and the canonical body: `sha256("POST /invoices/{id}/payment-link\n" + invoiceId + "\n" + canonicalJson(body))`. The same pattern applies to `/invoices/{id}/payments` and `/payments/{id}/refunds`.
2. The stored row also keeps `createdById`. The function returns the earlier row only if the key, the hash, the target id **and** the caller's user id all match. If the key matches but anything else differs, it refuses with 22023 → 422 `idempotency_key_reused`.
3. In every definer function, the caller, company and city check on the **target the caller named** runs **before** the idempotency lookup. The lookup itself is filtered by `companyId = app_company_id()` and, for a CITY_MANAGER, `app_city_ok(row.cityId)`. A key from another city must look exactly like "no such key". It must never return the row.
4. Scope the uniqueness to `(companyId, createdById, idempotencyKey)`, so one user's key can never collide with another's.

**Confidence:** Likely (design text is explicit; no code yet).

### [MEDIUM] SEC-44: The DB does not enforce "credit only on a matching event"; begin→apply binding is forgeable (CWE-345, CWE-602, OWASP A08:2025 Software or Data Integrity Failures, A06:2025)

**Location:** `docs/PAYMENTS.md` §4 (signature of `app_payment_event_begin`: no amount, currency, intent or status parameter; `apply` "takes no amount"; "Records the event id and the locked ids in a transaction-local setting (`set_config('dispatchly.payment_event', …, true)`)"; `apply` "refuses … unless `dispatchly.payment_event` names this event"). Db handoff §5.1 and §5.2. 4a migration `20261218000100_invoices_payments_refunds/migration.sql:512-519` (webhook_events: INSERT/UPDATE granted to `dispatchly_app`, RLS `app_role() = 'SYSTEM'`).

**Path:** a verified event → the API normalizes it → `begin(target_ref)` returns the stored state → **TypeScript** decides → `apply(eventId, decision)`. The database gets the decision but never the event facts. So:
- `PAYMENT_SUCCEEDED` is accepted for any locked PENDING payment. The database cannot check that the event was a paid checkout, at the stored amount, in PHP. "Takes no amount" stops crediting a **different** amount. It does not stop crediting the stored amount for an event that paid less, or did not pay at all.
- `REFUND_INSERT` and `REFUND_SETTLE` carry `providerRef`, `status` and `kind` from the caller. The database caps the amount, but it cannot check that the ref, the status or the kind are the event's own.
- `dispatchly.payment_event` is a custom placeholder setting. Postgres lets **any** role run `set_config('dispatchly.payment_event', '<anything>', true)`. If `apply` reads the event id and the locked ids from it, the claim "acts only on rows begin locked" holds only while every caller is honest.

**Impact:** today none, because the fuzz shows `decidePaymentEvent` only emits `PAYMENT_SUCCEEDED` on a verified match. The risk is drift: a refactor of the state machine, a second caller (the sweeper builds its event from `events.list` with a different code path), or a mis-normalized field would credit money and move a job to PAID with no database backstop. This is the one rule (SPEC rule 3, the 4a note 3) that the design says the database "owns", and it is the one rule the database cannot check. Severity is Medium, not High, because the HMAC check in the API is still the boundary, and no attacker-reachable path exists without a code bug.

**Fix (keep option C, make it hold):**
1. `begin` takes the **normalized event facts** as one `jsonb` argument: `{kind, sessionId?, intentId?, amountMinor?, currency?, refundRef?, disputeRef?, status?, outcome?}`. It validates their shape. It stores them, together with the locked payment and refund ids and `txid_current()`, on the `webhook_events` row it just inserted (new columns), not in a GUC.
2. `apply` reads the event from that row: same `eventId`, `processedAt IS NULL`, `lockedTxid = txid_current()`. It ignores any setting. It re-checks the decision against the stored facts and the locked rows:
   - `PAYMENT_SUCCEEDED`: the event kind is CHECKOUT_PAID, the locked payment is PENDING, method CARD, kind PAYMENT, `event.amountMinor = payment.amountMinor`, `event.currency = 'PHP' = payment.currency`, and `decision.intentId = event.intentId`.
   - `PAYMENT_FAILED`: a checkout kind, and the payment is PENDING. The failure code is consistent with the event (`amount_mismatch` only when the amounts really differ, `expired` or `async_failed` only for CHECKOUT_FAILED).
   - `REFUND_INSERT`: `providerRef = event.refundRef` with kind REFUND (`re_`/`pyr_`), or `= event.disputeRef` with kind CHARGEBACK (`dp_`/`du_`). `amountMinor = event.amountMinor`, the status matches the event, and the amount is within refundable (already planned).
   - `REFUND_SETTLE`: the locked refund is PENDING. The new status equals the event's status, or the outcome LOST → SUCCEEDED and WON → FAILED. For refund events the amount equals the stored refund.
   - If anything disagrees, raise 42501. The API maps it to a logged 500, so the bug is found, not silently applied.
3. `REVOKE INSERT, UPDATE ON "webhook_events" FROM dispatchly_app`. With option C only the two definer functions write it. Today any code that sets `app.role = 'SYSTEM'` can insert a fake "processed" row and swallow a real event.
4. `apply` also refuses when a user context is set, exactly like `begin`.

**Confidence:** Confirmed as a design gap (reading). Not exploitable without a code defect.

### [LOW] SEC-45: "No user context" is a correctness gate, and the sweeper cannot pass it (CWE-285, OWASP A01:2025)

**Location:** `docs/PAYMENTS.md` §4 (begin refuses unless `app_role() IS NULL AND app_company_id() IS NULL`), §6 step 4 (the sweeper "feeds it through the same pipeline" and closes stale links), handoff question 1. `tenant-transaction.interceptor.ts:14-15`: public routes run without a transaction and without a context.

**Answer to question 1:** the gate is strong enough for what it does. It stops a user's request transaction from ever calling the functions, which is the realistic mistake. It is **not** a security boundary, and it does not need to be one:
- Every public route (login, quote acceptance, booking, the webhook) runs with no context, so any of them could call the functions.
- Any SQL execution as `dispatchly_api` can run `set_config('app.role', …)` itself. That is already true of RLS as a whole. The real boundary is the HMAC check on the raw body in the API, plus code review of who calls `begin`. SEC-44 makes a wrong call fail loudly instead of applying.

**The gap:** the sweeper is a BullMQ worker. Workers use `runAsSystem` today, which sets `app.role = 'SYSTEM'`, so `begin` would refuse it. `app_close_card_payment` is specified for "ADMIN or CITY_MANAGER", so SYSTEM is refused there too. The likely "fix" under time pressure is to widen the gate to SYSTEM. That re-opens the elevation SEC-41 just closed.

**Fix:**
- Write down in §6 that the sweeper calls `begin`/`apply` in a plain transaction with no context, through the same `PaymentEventService` as the webhook. It must not use `runAsSystem`.
- Add one definer function, `app_sweep_card_payments(p_now timestamptz)`, callable with no context. It closes PENDING CARD payments with no `providerRef` older than the grace period, and nothing else. It takes no payment ids.
- Optional hardening (not required for 4b): a separate `NOLOGIN` role `dispatchly_payments` holds EXECUTE on the payment-event functions. The API grants it only to the connection used by the webhook and sweeper module.

### [LOW] SEC-46: Provider lookups are not pinned to the locked payment, the method or the id shape (CWE-639, OWASP A01:2025)

**Location:** `docs/PAYMENTS.md` §4 ("finds the refund by `(companyId, providerRef = p_refund_ref)`"), §9.2. The 4a schema has one `payments.providerRef` column and no column for a manual payment's bank `reference` (`RecordPaymentInput.reference`, `invoice.ts:356`).

**Impact:**
- A signed refund or dispute event whose `payment_intent` is payment A and whose refund id belongs to a refund on payment B of the same company would settle refund B, while the totals are recomputed on A. Stripe never sends that; only a forged event could. That needs the webhook secret, hence Low.
- If 4b stores the manual payment's free-text `reference` in `providerRef` (the only text column there is), a cash payment can be matched by the **global** card lookup. Two tenants' typed references also collide on the new global unique index, and the error then tells one tenant that the value exists in another tenant (an existence oracle).

**Fix:**
- `begin`: the refund found by ref or by hint must satisfy `refund.paymentId = locked payment.id`. Its kind must be REFUND for `re_`/`pyr_` and CHARGEBACK for `dp_`/`du_`.
- The payment lookup is `WHERE providerRef = $1 AND method = 'CARD' AND kind = 'PAYMENT'` (and the same for `providerIntentRef`).
- New column `payments.reference text NULL` for manual entries. Add a CHECK: `providerRef IS NULL OR (method = 'CARD' AND providerRef ~ '^cs_[A-Za-z0-9_]{1,250}$')`, plus the matching `pi_` CHECK on `providerIntentRef` and `^(re|pyr|dp|du)_` on `refunds.providerRef`.
- Freeze `amountMinor` and `currency` on a PENDING CARD payment once `providerRef` is set. Stripe's session amount is fixed at that point, and `payments_guard` only freezes once the payment leaves PENDING.

### [LOW] SEC-47: Webhook front door order (CWE-770, OWASP A06:2025)

**Location:** `docs/PAYMENTS.md` §2 steps 1 to 3. `apps/api/src/setup-app.ts:22` (`useBodyParser("json", { limit: "32kb" })` mounts the JSON parser immediately, before anything else in `configureApp`).

**Impact:**
- The doc reads 256 KB (step 1) before the per-IP limiter (step 3). An unauthenticated client can make the API buffer 256 KB per request at whatever rate the network allows, before it is limited.
- If `express.raw` is mounted after line 22, the JSON parser consumes the body first. `req.body` is then not a Buffer, and every genuine event gets 400. That fails closed, but Stripe disables the endpoint after days of failures.

**Fix:**
- Mount, in this order, in `configureApp` **before line 22**, on exactly `POST /webhooks/stripe`: the limiter (keyed on `req.ip`, which already honours `TRUST_PROXY`, SEC-15), then `express.raw({ type: "application/json", limit: "256kb" })`.
- Add an HTTP test that a 40 KB signed event is accepted, which proves the 32 KB JSON parser did not run first.

### [LOW] SEC-48: No audit rows specified for payment writes (CWE-778, OWASP A09:2025, ASVS 16.3.3)

**Location:** `docs/PAYMENTS.md` §6, §7, §8 (resolve). SPEC requires an audit log on sensitive writes.

**Fix:** write an `audit_log` row, in the same transaction, for:
- pay link created, reused and cancelled
- manual payment recorded
- refund requested, and its Stripe refusal
- anomaly resolved

Each row carries the actor, the ids and the amount, with no card data. Webhook-driven changes are already traced by `webhook_events` + `payment_anomalies`; add `eventId` to any audit row a webhook writes.

---

## Answers to the handoff questions

1. **Option C vs A:** C is sound, and better than A. Keep it with SEC-44 (the DB re-checks the decision against event facts it stores itself, and there is no GUC binding) and SEC-45 (the sweeper path, no SYSTEM). What the two functions must check is in the db checklist below. "No user context" is enough as a gate; it is not the boundary (SEC-45).
2. **Refund hint:** cannot be steered across payments or tenants. It is only a UUID (non-UUIDs are dropped, run), and it is only used for a refund on the **same locked payment** that is PENDING, has no ref yet, and has the same amount.
   - **Worst case with a genuine event.** Someone with Stripe dashboard access creates a refund with `dispatchly_refund_id` set by hand, for the same amount as one of our pending refunds. Their refund then binds to our pending row. Our own `re_` later arrives with no match and is inserted as a "dashboard" refund. The money totals stay right, because both refunds are real, and only the ref mapping is swapped.
   - **Requirements.** The API's "store the returned `re_`" step must be a compare-and-set (`WHERE providerRef IS NULL OR providerRef = $re`). A Stripe timeout must leave the refund PENDING, not FAILED: "Stripe refused" and "outcome unknown" are different cases.
3. **Response codes:** no useful oracle. An unauthenticated caller only ever sees 400 (signature), 413, 429 or 503 `payments_unavailable`. That reveals only whether payments are configured, which is acceptable. Everything after the signature is visible only to Stripe. 200 for business mismatches is right, because a 4xx would get the endpoint disabled. One addition: map a unique violation on `providerIntentRef` or `refunds.providerRef` inside `apply` to a NOOP + DUPLICATE anomaly and a 200. A 503 there would retry for 3 days.
4. **Header parsing:** correct (all run, see above). Keep the pre-check, and still pass the **same** tolerance to `constructEvent` with the raw Buffer. Never pass a string that was re-serialized from parsed JSON.
5. **Global provider-id uniqueness:** no tenant-isolation problem, provided SEC-46 is followed: method-filtered lookups, prefix CHECKs, and no manual references in `providerRef`. The company and city always come from the stored row, and the anomaly rows inherit them. One Stripe account serving all companies is fine, because ids, not metadata, route events.
6. **Logging and the Checkout payload:** the plan is right.
   - Also make sure the global exception filter never logs `err.body`; body-parser attaches the raw body to JSON parse errors.
   - Make sure it never logs `StripeError.raw`, which carries the request params, and never logs `req.headers['stripe-signature']`.
   - The invoice number as the product name is fine. Do not send `customer_email`.
7. **Boot gate:** correct (run). Note that a `whsec_` secret carries no mode, so the `livemode` refusal is the real test-mode guard; keep it before any database work (it is). Recommend an `rk_test_` restricted key limited to Checkout Sessions write, Refunds write and Events read.

**D1 (manager cash):** keep ADMIN only for 4b. If the owner says yes, it goes through `app_record_manual_payment` with the city check, the SEC-43 binding, the cap at amount due and an audit row. No RLS widening.
**D2 (chargeback timing):** the default is safe. An open dispute counts as pending, which blocks further refunds, and it is flagged.

**PAYMENT_RETURN_URL:** no SSRF. The server never fetches it; Stripe redirects the payer's browser. It is trusted config, so validate it at boot:
- an absolute `https` URL (http only for localhost), with no userinfo and no fragment;
- never derived from `Host`, `Origin` or the request.

The payer is not a Dispatchly user, so point it at a public "thank you" page that shows no invoice data and never treats `?session_id=` as proof of payment.

**Payroll and finance visibility:** nothing in 4b reaches STAFF or SUBCONTRACTOR. All four role lists exclude them, and the 4c self-billing types are strict.

## Checked with no finding

- **State machine (rule 3 and rule 8):** fuzzed, see above. Replays are NOOPs. Out-of-order refund and dispute events end in the same state (PR test plus fuzz). CHECKOUT_PAID on a FAILED or closed payment is never credited (ORPHAN_PAYMENT). `jobStatusAfterInvoice` only moves DONE → PAID on a PAID invoice.
- **Amount source:** `CreatePaymentLinkInput` is a strict empty object. `paymentLinkPlan` computes the amount from the locked invoice, and the metadata is never read back, except for the UUID refund hint above.
- **Duplicate and concurrent deliveries:** `INSERT … ON CONFLICT DO NOTHING` on the `(provider, eventId)` primary key under READ COMMITTED. The second transaction blocks on the key, then sees the conflict; if the first rolls back, the second applies. Correct.
- **Replay window:** 300 s tolerance, future timestamps refused, the event id dedupes inside the window.
- **Secrets:** no secret in the diff. CI holds none. `stripeConfigProblems` never echoes values.
- **Access control (design):**
  - pay link: ADMIN + CITY_MANAGER of the invoice's city
  - cash: ADMIN
  - refund: ADMIN
  - reconciliation: ADMIN + CITY_MANAGER, city-scoped in the guard and in RLS on invoices, payments, refunds and anomalies
  - no STAFF or SUBCONTRACTOR role in any list
- **Reconciliation:** pure, never throws, and reads only rows loaded under the caller's RLS. A summary built over RLS-filtered rows cannot leak another city's totals.
- **Client bundle:** no web code in this PR.

## Checklist the 4b DB and API PRs must satisfy (security gate)

**DB (`role-db`)**
1. Every new function: `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO dispatchly_app` only. Schema-qualify any call to a function that is not built in.
2. `app_payment_event_begin` and `app_payment_event_apply` refuse (42501) when `app_role()`, `app_company_id()` or `app_user_id()` is set.
3. `begin` takes the normalized event facts (SEC-44), validates their shapes, inserts `webhook_events` `ON CONFLICT DO NOTHING`, and stores the facts, the locked ids and `txid_current()` on that row.
4. Payment lookup: `providerRef`/`providerIntentRef` + `method = 'CARD'` + `kind = 'PAYMENT'`, `FOR UPDATE`. The snapshot is read **after** the lock. Refund lookup: `paymentId = locked payment`, kind matched to the ref prefix, `FOR UPDATE`. Hint: same payment, kind REFUND, PENDING, `providerRef IS NULL`, `amountMinor = event amount`.
5. `apply` reads the event from the `webhook_events` row (same txid, `processedAt IS NULL`), never from a GUC. It re-checks every decision against the stored facts (SEC-44 item 2). Invoice and job are derived from the locked payment, never from the decision. It never moves DRAFT or VOID invoices, or PAID jobs back.
6. `REVOKE INSERT, UPDATE ON webhook_events FROM dispatchly_app`. `payment_anomalies` has no INSERT policy, ADMIN-only resolve, and no DELETE.
7. Global partial unique indexes on `payments.providerRef`, `payments.providerIntentRef` and `refunds.providerRef`. Prefix CHECKs. `payments.reference` for manual entries. `amountMinor`/`currency` frozen once `providerRef` is set (SEC-46).
8. `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD'`. The guard refuses a manual SUCCEEDED payment while that row exists (not only the API check). The void-with-pending refusal and the no-attach-to-VOID rule are merged.
9. `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment`: company + role + `app_city_ok` on the **named** target **before** any idempotency lookup. Idempotency bound to target + caller (SEC-43). `app_attach_checkout_session` checks `p_session_id ~ '^cs_(test_)?[A-Za-z0-9_]+$'`, that `p_url` starts with `https://checkout.stripe.com/`, and that `p_expires_at` is in the future and at most 24 h ahead.
10. `app_sweep_card_payments(now)` for the sweeper, callable with no context (SEC-45).
11. verify.ts covers:
    - a user context calling begin/apply → 42501
    - apply without begin, and with a hand-set GUC → 42501
    - a `PAYMENT_SUCCEEDED` decision for a mismatched-amount event → refused
    - a refund on another payment → not found
    - a cross-city idempotency key → refused
    - EXPLAIN on the global lookups uses the index

**API (`role-backend`)**
1. Limiter, then `express.raw` (256 KB), on exactly `POST /webhooks/stripe`, mounted before `setup-app.ts:22`. `@Public()`, no CORS, no tenant transaction (SEC-47).
2. `parseStripeSignatureHeader` + `checkSignatureTimestamp`, then `stripe.webhooks.constructEvent(rawBuffer, header, secret, tolerance)` with the same tolerance. Every failure → 400 `webhook_signature_invalid`. Log only the reason.
3. `livemode` refused before any DB call. `normalizeStripeEvent` on the verified buffer only.
4. One transaction: begin → `decidePaymentEvent` → apply. No Stripe call inside it. Unique violations inside apply → NOOP + anomaly, 200.
5. The idempotency hash covers method, route, path ids and the canonical body. Replay requires the same caller. Missing key → 428 (SEC-43).
6. Checkout Session:
    - `mode: "payment"`, `payment_method_types: ["card"]`, `currency` `php`, the amount from the stored payment only, `client_reference_id`, `idempotencyKey: "checkout:" + paymentId`
    - **no** `allow_promotion_codes`, `adaptive_pricing: { enabled: false }`, no `automatic_tax`, no `adjustable_quantity`, no `customer_email`
    - `success_url` and `cancel_url` from validated `PAYMENT_RETURN_URL` only
7. Refunds: payment `FOR UPDATE` + `checkRefundRequest`. Stripe call with `idempotencyKey: "refund:" + refundId`. The `re_` is stored by compare-and-set. A timeout or unknown outcome leaves the refund PENDING; only an explicit Stripe refusal marks it FAILED.
8. Sweeper: no `runAsSystem` for payment events (SEC-45). It still applies the `livemode` check to events from `events.list`, and keeps only events whose object id equals the session being swept.
9. Roles: pay link `PAYMENT_LINK_ROLES` + city. Cash `MANUAL_PAYMENT_ROLES`. Refund `REFUND_ROLES`. Reconciliation and `GET /payments`: ADMIN + CITY_MANAGER, city-scoped whatever `cityId` says (403 or empty for a foreign city, the same as "not found").
10. Logging:
    - never the body, the signature header, `StripeError.raw`, `err.body` or the Checkout URL
    - Stripe errors: `type`, `code` and the request id only
11. Audit rows (SEC-48).
12. HTTP tests:
    - signed accepted; replay; tampered; wrong secret; ±301 s; v0-only; duplicated header; livemode; 40 KB body accepted; 257 KB → 413
    - concurrent duplicate → exactly one apply
    - the cross-city idempotency key → 422 or 404, never another invoice's link

## Risks / open questions

- SEC-44 makes `begin` take more parameters and adds columns to `webhook_events`. This changes the db handoff, which is why the verdict asks for the design text to be fixed before merge rather than after.
- Data held at Stripe (payer email, card details) is outside our erasure path. The GDPR export and delete docs should say that payer details entered at Stripe Checkout are Stripe's to delete, and our records keep only ids.

---

## Addendum: re-check of the amended design (PR #99 at `cfa2599`)

**Re-read:**
- `docs/PAYMENTS.md` §2, §4, §6, §7, §9, §11, §12, §14
- the rewritten `handoffs/2026-12-19-backend-to-db-phase4b-payments.md`
- QA cases 17 to 25 in `handoffs/2026-12-19-backend-to-qa-phase4b-payments.md`
- the fixture change in `packages/shared/src/payments.test.ts`

**Run:**
- `vitest run src/payments.test.ts` at `cfa2599`: 69 of 69 passed.
- A grep for `sk_|rk_|whsec_` followed by 6+ alphanumerics in the test file found no key-shaped literals. The keys are built at run time from `"x".repeat(24)`, still match the boot regex, and the trailing-newline case is now covered.
- `payments.ts` is unchanged.

### Verdict: MERGE

Every finding is closed in the design text. The amendments introduce two new Lows and one note (below). None blocks the design merge; they must land in the 4b DB and API PRs.

### Each finding against the new text

| ID | Closed? | Where |
|---|---|---|
| SEC-43 | **Yes** | §4 "Functions for people" and db handoff §1, §3, §6.3. See below. |
| SEC-44 | **Yes** | §4, the db handoff and §14. See below. |
| SEC-45 | **Yes** | §4 "The gate" states it is a correctness gate, not a boundary, and is never widened to SYSTEM. §6.5: the sweeper never uses `runAsSystem`, calls the no-context `app_sweep_card_payments(now)`, and filters `events.list` on `livemode` and the session id. |
| SEC-46 | **Yes** | §4 steps 4 and 5. §7 manual step 4. §9.1, §9.3. Db handoff §1 and §2. Refund prefix and kind CHECKs are in. |
| SEC-47 | **Yes** | §2 step 1: the limiter, then `express.raw`, both before `setup-app.ts:22`. A 40 KB event test is in §14 API item 12 and QA case 21. |
| SEC-48 | **Yes** | §12 lists audit actions written in the same transaction, with no card data. The webhook writes carry `eventId`. QA case 22. |

**SEC-43 details:**
- The who-and-where check on the named target runs before the key lookup.
- The key lookup is filtered by company, `createdById = app_user_id()` and the key.
- A row is returned only when the hash and the target are equal. Otherwise 22023, then 422.
- The hash is `sha256("<METHOD> <route template>\n<path id>\n<canonical JSON>")`, so the pay-link `{}` body is now bound to the invoice.
- Uniqueness is `(companyId, createdById, idempotencyKey)` on payments and refunds.
- Manual payments under RLS (D1 = no) follow the same rules (§7 step 2).
- QA case 17 covers same user on two invoices, another user in the same city, another city, and refunds.

**SEC-44 details:**
- `begin(p_provider, p_event_id, p_event_type, p_event jsonb)` validates the shapes and stores `facts`, `lockedPaymentId`, `lockedRefundId`, `companyId`, `cityId` and `lockedTxid = txid_current()` on the `webhook_events` row. There is no GUC.
- `apply` loads the row by `eventId`, `processedAt IS NULL` and `lockedTxid = txid_current()`, ignores settings, acts only on the locked ids, and re-checks every decision against the §4 table.
- `PAYMENT_SUCCEEDED` requires CHECKOUT_PAID, PENDING/CARD/PAYMENT, an equal amount, PHP on both sides, the same intent, and `paidAt = f.createdAt`.
- `REVOKE INSERT, UPDATE ON webhook_events FROM dispatchly_app`. A guard makes the new columns and `processedAt` set-once and `facts` immutable.
- A refused decision is 42501, then 500, never silently applied.
- Verify asks include a hand-set `dispatchly.payment_event` and a direct INSERT being refused.

### New findings from the amendments

**[LOW] SEC-49: `apply` does not re-check currency or the settle time on refund decisions.**
- **Location:** `docs/PAYMENTS.md` §4, the `REFUND_INSERT` and `REFUND_SETTLE` rows.
- **Problem:** `PAYMENT_SUCCEEDED` checks `f.currency = 'PHP'`, but the two refund rows do not. If the TypeScript drifted, a refund or dispute reported in another currency could be booked as PHP centavos and reduce `paidMinor`. That is money out, not a false credit. Also, `settledAt` is not pinned to `f.createdAt`.
- **Fix:** add `f.currency = 'PHP'` to both rows. For `REFUND_INSERT`, add `settledAt = f.createdAt` when the status is SUCCEEDED, otherwise null. For `REFUND_SETTLE`, add `settledAt = f.createdAt`.
- **Owner:** db (in the migration) and backend (one line in §4).
- **Proof:** reading.

**[LOW] SEC-50: Retries after an unknown outcome can call Stripe again too late, and a refund can stay PENDING forever.**
- **Location:** `docs/PAYMENTS.md` §7 refund step 4 ("a retry with the same key reaches the same Stripe refund through `refund:<id>`") and §6 step 3 (the same for `checkout:<paymentId>`).
- **Problem 1, duplicate refund:** Stripe keeps idempotency keys for about 24 hours. A retry after that, on a refund still PENDING with no `re_`, makes a second real refund at Stripe. Its webhook is then inserted as a "dashboard" refund, or flagged REFUND_UNMATCHED. The customer is refunded twice.
- **Problem 2, stuck refund:** if the timed-out request never reached Stripe, the refund stays PENDING with no ref forever. It is counted in `refundableMinor`, so it blocks further refunds, and nothing resolves or flags it.
- **Problem 3, pay link:** a pay-link retry whose payment the sweeper has already closed must not create a session for a FAILED payment.
- **Fix:**
  - Re-call Stripe on a retry only while the refund (or payment) is PENDING with no ref and was created less than 23 hours ago.
  - Otherwise, and in the sweeper for PENDING refunds with no ref older than 1 hour, look the refund up at Stripe with `stripe.refunds.list({ payment_intent })`, matching `metadata.dispatchly_refund_id`. Feed a found refund's event through `begin`/`apply`. Mark the refund FAILED only when Stripe has none after 24 hours.
  - Flag a PENDING refund older than 24 hours in reconciliation, for example as REFUND_UNMATCHED.
  - On a pay-link replay, call Stripe only if the returned payment is PENDING with no `providerRef`.
- **Owner:** backend. QA: add to case 24.
- **Proof:** reading.

**[INFO] The 23505 catch (§2 step 6) must be narrow.** Retry as NOOP + DUPLICATE only for the named constraints: the global unique on `payments.providerIntentRef` and on `refunds.providerRef`. Any other 23505 (for example `payment_anomalies (eventId, kind)`) stays a logged 500. A NOOP decision is always accepted by `apply`, so a broad catch could quietly mark a real event processed. That would not credit money, but a payment would stay PENDING until STALE_PENDING flags it.

**Db handoff note:** §4 says "Extend `webhook_events_guard`". If no such trigger exists on main, create it.

### Handoffs
SEC-49 and SEC-50 are added to `handoffs/2026-12-19-security-to-backend-phase4b.md` and `handoffs/2026-12-19-security-to-db-phase4b.md` (see the "Re-check addendum" sections), for the 4b API and DB PRs.
