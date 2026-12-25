# Payments design (Phase 4b)

**Owner:** role-backend. **Status:** design, 2026-12-19. Amended the same day after the security review (`roles/security/reports/2026-12-19-phase4b-payments-design-review.md`, SEC-43 to SEC-48).

The contract and the pure rules are in `packages/shared/src/payments.ts`, with unit tests in `payments.test.ts`. Nothing new below exists yet: no endpoint, table or column. Each item is marked **(4b API)** for the backend PR that follows or **(db)** for role-db. Section 14 holds the acceptance checklists both PRs must satisfy.

**Inputs:** SPEC 4.8 and rules 3 and 8; `docs/PHASES.md` Phase 4; the 4a security review, section 4; the db report `roles/db/reports/2026-12-18-phase4a-invoices.md`; the 4b design review above.

**Hard rules:**
- **Test mode only.** Keys must be test keys (`sk_test_` or `rk_test_` prefix, plus a `whsec_` webhook secret), or the API refuses to boot. An event with `livemode: true` is never applied.
- **Money is integer centavos, PHP only, timestamps in UTC.**
- **No card data.** We never store or log card data, a customer email or the event payload. We keep only Stripe object ids (`cs_`, `pi_`, `re_`, `dp_`), the event id and type, and the normalized facts in section 4.
- **The amount comes from the server.** A card payment's amount is the invoice's amount due, read under a lock. It never comes from the client or from event metadata. The database checks it again when the money is credited (SEC-44).
- **Rule 8.** The same event delivered twice changes nothing, and an event about an older state is a no-op.
- **Rule 3.** A job is PAID only when a matching payment exists.

---

## 1. The flows at a glance

```
Manager: "Get pay link"  ──POST /invoices/:id/payment-link──►  API ──(lock invoice, PENDING payment, amount = amount due)──► DB
                                                                 └──► Stripe: create Checkout Session (Idempotency-Key = payment id)
Customer pays on Stripe ──► Stripe ──POST /webhooks/stripe (signed)──► API: limit ─► raw body ─► verify ─► normalize ─► one DB transaction:
                                                                         begin (webhook_events + facts + lock) ─► decide ─► apply (re-checked)
Admin: cash / bank      ──POST /invoices/:id/payments (Idempotency-Key)──► API ─► DB (payment SUCCEEDED, invoice paid, job PAID?)
Admin: refund           ──POST /payments/:id/refunds  (Idempotency-Key)──► API ─► DB (refund PENDING) ─► Stripe refund ─► webhook settles it
Manager/Admin           ──GET /reconciliation?from&to──► API: load invoices + payments + refunds + anomalies (4 queries) ─► reconcile()
```

## 2. The webhook: exact processing algorithm (4b API)

The route is `POST /webhooks/stripe`. It is public (no JWT, an explicit `@Public()`), has no CORS, and is not in the OpenAPI "try it" list. It runs without a tenant transaction: public routes have no context (`tenant-transaction.interceptor.ts`).

1. **The front door, in the right order (SEC-47).** In `configureApp`, mount these two on exactly `POST /webhooks/stripe`, **before** `useBodyParser("json", …)` at `apps/api/src/setup-app.ts:22`:
   1. **The shared rate limiter**, keyed on `req.ip` (which honours `TRUST_PROXY`, SEC-15), at 600 per minute. That is far above Stripe's bursts. If the limiter is unreachable, answer 503 and Stripe retries; nothing has been read or written. The limiter comes first so an unauthenticated client cannot make us buffer 256 KB per request.
   2. **`express.raw({ type: "application/json", limit: "256kb" })`.** Once it has run, body-parser treats the request as parsed, so the global 32 KB JSON parser skips it and `req.body` stays the untouched `Buffer`.

   We do **not** set `rawBody: true` globally; that would keep a second copy of every body. `jsonOnly` already allows `application/json; charset=utf-8`. A body over 256 KB gets 413. A missing body, or a body that is not a Buffer (the parser order is wrong), gets 400 `webhook_signature_invalid`, and an HTTP test catches that (section 14, API item 12).
2. **Config gate.** When payments are on, the API refuses to boot unless `stripeConfigProblems(STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)` is empty and `PAYMENT_RETURN_URL` passes its boot check (section 11). When both keys are empty, payments are off and the route answers 503 `payments_unavailable`.
3. **Signature.**
   - First, `parseStripeSignatureHeader` and `checkSignatureTimestamp`. They are pure and never allow a tolerance of 0. A malformed header, a timestamp more than 300 s old, or a timestamp in the future is refused before any crypto runs.
   - Then `stripe.webhooks.constructEvent(rawBuffer, req.header("stripe-signature"), STRIPE_WEBHOOK_SECRET, tolerance)`, with the **same** tolerance and the **raw Buffer**. Never pass a string re-serialized from parsed JSON.
   - Any failure answers **400 `webhook_signature_invalid`** with no detail. The log gets only `{ reason: "signature" | "timestamp" | "header" }`.
4. **Parse.** `JSON.parse` the verified buffer, then run `normalizeStripeEvent(json)`. Unknown fields are **dropped**: customer details, card brand and last4, addresses, and all metadata except our refund hint.
   - `livemode`: **200**. Nothing is written; an error-level log records `stripe_livemode_event`. This check runs before any database call. A `whsec_` secret carries no mode, so this is the real test-mode guard.
   - `unhandled_type` and `not_ours`: **200**. Nothing is written.
   - `malformed`: **400 `webhook_event_unsupported`**. The event is signed but lacks the fields we need, which means the API version drifted. The Stripe dashboard shows the failures.
5. **One DB transaction** (READ COMMITTED, `DB_TX_TIMEOUT_MS`), with **no user context**, through the two database functions in section 4:
   1. `app_payment_event_begin(provider, eventId, type, p_event = normalized facts)` **inserts the `webhook_events` row first**, with the facts on it.
      - If the row already exists, it returns `duplicate`; commit and answer **200**.
      - Otherwise it finds the target by provider reference and locks it. It records the locked ids and `txid_current()` on the same row. The company and city come from the stored payment, never from metadata.
      - If nothing is found, it returns `unknown_target`; answer **200**.
   2. The API runs **`decidePaymentEvent(event, target)`** (section 5).
   3. `app_payment_event_apply(eventId, decision)` reads the facts and locks back from the `webhook_events` row and **re-checks the decision against them**, refusing anything that does not match. Then it applies the change, recomputes, writes the anomaly and sets `processedAt`.
   4. COMMIT, then answer **200 `{ "received": true }`**.
6. **A unique violation inside `apply`** (two payments with the same `providerIntentRef`, or a refund `providerRef` already taken) is **not** a 503, because Stripe would retry it for 3 days. The service catches 23505 from `apply`. In a fresh transaction (the first one is aborted), it re-runs `begin`/`apply` with the decision rewritten to `NOOP` + a DUPLICATE anomaly, and answers 200.
7. **A 42501 from `apply`** means the decision disagrees with the stored facts, which is a bug in our code. It rolls back, is logged with the event id and the check that failed, and answers **500**. Stripe retries, the bug gets fixed, and nothing is silently applied.
8. **After commit,** enqueue the follow-ups on BullMQ, keyed by `eventId`: the "payment received" message and a reconciliation refresh. Never inline. If the enqueue fails, the sweeper retries it.
9. **No Stripe API call inside the transaction.** The webhook needs none.

### 2.1 What we answer, so Stripe retries correctly

| Situation | Status | Stripe does | Written |
|---|---|---|---|
| Applied, no-op, duplicate, unknown target, unhandled, not ours, livemode | **200** | stops | webhook_events (except for unhandled, not ours and livemode) |
| Business mismatch: wrong amount, late success, a dispute we cannot store, a unique violation in apply | **200** | stops | webhook_events, plus payment FAILED and/or a `payment_anomalies` row |
| Rate limited | **429** | retries | nothing |
| Missing, malformed or old signature; body not a Buffer | **400** `webhook_signature_invalid` | retries for 3 days, then alerts | nothing |
| Signed but not parseable for a handled type | **400** `webhook_event_unsupported` | retries; the dashboard shows it | nothing |
| Body over 256 KB | **413** | retries | nothing |
| Payments not configured, or limiter unreachable | **503** | retries | nothing |
| DB down, lock or statement timeout, serialization failure | **503** | retries with backoff | nothing; the rollback also removes the webhook_events row |
| `apply` refused the decision (42501, a code defect) | **500** | retries | nothing; logged with the event id and the failed check |

We never answer 4xx for a business mismatch: that gets the endpoint disabled. Mismatches go to `payment_anomalies` and the reconciliation view.

### 2.2 Out-of-order delivery and retries
- Stripe does not guarantee order. Every retry carries a new signature and timestamp, so the 300 s tolerance never blocks a genuine retry.
- `decidePaymentEvent` judges the **stored state**, not the arrival order. An older event about a state already passed is a `stale_event` no-op. A refund that arrives as succeeded before its pending event is settled, and the later pending event is stale. A dispute closed before its "created" event arrives is recorded in its final state.
- `checkout.session.completed` is the only event that credits a card payment. `payment_intent.succeeded` is a cross-check, `payment_intent.payment_failed` is a single failed attempt, `charge.refunded` is information only, and the `refund.*` events are authoritative for refunds.

## 3. Response codes (`Phase4ProblemCode` + `Phase4bProblemCode`)

| Code | Status | Where |
|---|---|---|
| `webhook_signature_invalid` | 400 | webhook (4a list) |
| `webhook_event_unsupported` | 400 | webhook (new) |
| `payments_unavailable` | 503 | pay link, refund and webhook when Stripe is not configured or not reachable (4a list) |
| `idempotency_key_required` | 428 | pay link, manual payment or refund without `Idempotency-Key` (new) |
| `idempotency_key_reused` | 422 | same key, different request: another route, target, body or caller (new; SEC-43) |
| `invoice_not_payable` | 409 | pay link or manual payment on DRAFT, VOID, PAID or nothing due (4a list) |
| `invoice_has_pending_payment` | 409 | manual payment while a card link is open; a new link while one is about to expire (4a list) |
| `payment_exceeds_balance` | 422 | manual payment above the amount due (4a list) |
| `received_at_in_future` | 422 | manual payment (new) |
| `received_at_too_old` | 422 | manual payment: more than 366 days ago |
| `refund_exceeds_payment` | 422 | refund above `refundableMinor` (4a list) |
| `payment_not_refundable` | 409 | refund of a payment that is not SUCCEEDED (4a list) |
| `payment_state_conflict` | 409 | cancelling a link Stripe already completed; a guard refusal (4a list) |

## 4. Database: definer functions that check the facts themselves (no SYSTEM in request code)

The webhook has no user. Under RLS, payments are writable only by ADMIN or SYSTEM, and `webhook_events` only by SYSTEM. Three options were considered:
- **(A)** A definer lookup, then `runAsSystem`. That is SYSTEM elevation from request code (what SEC-41 removed).
- **(B)** The whole state machine in plpgsql. It would duplicate the TypeScript rules and drift from them.
- **(C, chosen and confirmed by security)** Two definer functions around the pure TypeScript decision. The API never holds SYSTEM. The database owns tenancy, locking and idempotency, and it **re-checks every decision against event facts it stored itself** (SEC-44). "Credit only on a matching event" therefore holds even if the TypeScript drifts.

**The gate (SEC-45).** Both payment-event functions refuse (42501) when `app_role()`, `app_company_id()` or `app_user_id()` is set. This is a **correctness gate, not a security boundary**. It stops a user's request transaction, or a `runAsSystem` worker, from ever calling them. It does not protect against our own code, because any public route also runs without context. The real boundary is the HMAC check in the API, code review of who calls `begin`, and `apply` refusing any decision the stored facts do not support. **No gate is ever widened to SYSTEM.**

### (db) `app_payment_event_begin(p_provider text, p_event_id text, p_event_type text, p_event jsonb) RETURNS jsonb`

SECURITY DEFINER, `search_path = public, pg_temp`.
1. Refuse (42501) if any user context is set.
2. **Validate the shapes.** Provider must be `'stripe'`. `p_event` is the `PaymentProviderEvent` from `normalizeStripeEvent`, without `occurredAt` and with `createdAt` added (the event's `created`, in UTC). Each field is checked:
   - `kind` is one of the 9 kinds;
   - every id has its prefix pattern (section 9.3);
   - `amountMinor` is an integer from 0 to 2^31−1;
   - `currency` is 3 upper-case letters;
   - `status` is in `RefundStatus`, `outcome` in (LOST, WON), `reason` in (expired, async_failed).

   A bad shape gets 22023, which the API answers with 500.
3. `INSERT INTO webhook_events(provider, eventId, type, facts = p_event, receivedAt) … ON CONFLICT DO NOTHING`. On conflict, return `{"result":"duplicate"}`.
4. **Find the payment (SEC-46)**, across companies, with `FOR UPDATE`, and read the snapshot only **after** the lock:
   - checkout events: `WHERE providerRef = sessionId AND method = 'CARD' AND kind = 'PAYMENT'`;
   - intent, refund and dispute events: `WHERE providerIntentRef = intentId AND method = 'CARD' AND kind = 'PAYMENT'`.
5. **Find the refund (SEC-46)**, with `FOR UPDATE`. It must have `paymentId = <locked payment>`, and its kind must match the ref prefix: REFUND for `re_`/`pyr_`, CHARGEBACK for `dp_`/`du_`. Look it up by `providerRef` first. Failing that, use the hint, which only matches a refund that is kind REFUND, PENDING, `providerRef IS NULL`, `amountMinor` equal to the event amount, on the same payment.
6. Record on the `webhook_events` row: `lockedPaymentId`, `lockedRefundId`, `lockedTxid = txid_current()`, `companyId`, `cityId`. **No GUC.**
7. Return one of:
   - `{"result":"found", "companyId", "cityId", "paymentId", "payment":{status, amountMinor, refundedMinor, currency, providerIntentRef}, "refunds":[{id, kind, status, amountMinor}], "refund":{…}|null}`
   - `{"result":"unknown_target"}`, after setting `processedAt`.

### (db) `app_payment_event_apply(p_event_id text, p_decision jsonb) RETURNS jsonb`

SECURITY DEFINER.
1. Refuse (42501) if any user context is set.
2. Load `webhook_events WHERE provider = 'stripe' AND eventId = p_event_id AND processedAt IS NULL AND lockedTxid = txid_current()`. If no row matches, refuse (42501). Session settings are ignored.
3. Act **only** on `lockedPaymentId` and `lockedRefundId`. The decision carries no ids.
4. **Re-check the decision against the stored facts (`f`) and the locked rows (SEC-44).** Any disagreement is 42501.

| Decision | Accepted only when |
|---|---|
| `NOOP` | always. The anomaly kind must be a `ReconciliationMismatchKind`, and its amount null or equal to `f.amountMinor`. |
| `PAYMENT_SUCCEEDED {intentId, paidAt}` | `f.kind = CHECKOUT_PAID`; the payment is PENDING, CARD and PAYMENT; `f.amountMinor = payment.amountMinor`; `f.currency = 'PHP' = payment.currency`; `decision.intentId = f.intentId`; `paidAt = f.createdAt`. |
| `PAYMENT_FAILED {failureCode, intentId}` | The payment is PENDING and CARD, and one of: (a) `f.kind = CHECKOUT_FAILED`, `failureCode = f.reason`, intentId null; (b) `f.kind = CHECKOUT_PAID`, `failureCode = amount_mismatch` and `f.amountMinor <> payment.amountMinor`, `intentId = f.intentId`; (c) `f.kind = CHECKOUT_PAID`, `failureCode = currency_mismatch` and `f.currency <> 'PHP'`, `intentId = f.intentId`. |
| `REFUND_INSERT {kind, status, amountMinor, providerRef, settledAt}` | No refund is locked; the payment is SUCCEEDED; `amountMinor = f.amountMinor` and 1 ≤ amount ≤ amount − refunded − pending. Kind REFUND: `f.kind = REFUND`, `providerRef = f.refundRef` (`re_`/`pyr_`), `status = f.status`. Kind CHARGEBACK: `providerRef = f.disputeRef` (`dp_`/`du_`), and status is PENDING for DISPUTE_OPENED SUCCEEDED for DISPUTE_CLOSED with LOST, or FAILED for DISPUTE_CLOSED with WON. |
| `REFUND_SETTLE {status, providerRef, settledAt}` | The locked refund is PENDING. REFUND: `status = f.status` (not PENDING), `providerRef = f.refundRef`, `f.amountMinor` = the stored amount. CHARGEBACK: `f.kind = DISPUTE_CLOSED`, LOST → SUCCEEDED and WON → FAILED, `providerRef = f.disputeRef`. |

5. **Apply, then recompute:**
   - `payments.refundedMinor` = the sum of SUCCEEDED refunds; the status becomes REFUNDED when that reaches the amount.
   - The invoice `paidMinor`, using the same sum as `app_carry_deposits`. The invoice status follows `invoiceStatusAfterPayments`, but never moves a DRAFT or VOID invoice.
   - **Job DONE → PAID** when the invoice became PAID (rule 3). The invoice and the job are found **from the locked payment**, never from the decision. A PAID job is never moved back (D3).
6. Insert the anomaly, if any, with company, city, invoice and payment taken from the locked rows. Set `processedAt`.
7. Return `{"result":"applied", "invoiceId", "invoiceStatus", "jobStatus"}`.

**`webhook_events` becomes function-only (SEC-44):** `REVOKE INSERT, UPDATE ON "webhook_events" FROM dispatchly_app`. Only the definer functions write it, so no code path can insert a fake "processed" row and swallow a real event. New columns:
- `facts jsonb`: the normalized facts only, never the payload;
- `companyId`, `cityId`, `lockedPaymentId`, `lockedRefundId` (all nullable);
- `lockedTxid bigint`.

**Why this is safe.** Through these functions the API cannot:
- touch any row other than the one the event's own reference points at;
- credit a payment unless the stored event is a paid checkout at exactly the stored amount, in PHP;
- refund more than is left, or with a ref, kind or status the event did not carry;
- act inside a user's tenant.

A wrong decision fails loudly (42501, then 500) instead of being applied. The HMAC check stays in the API, because the database never sees the webhook secret.

### (db) Functions for people (SEC-43: idempotency bound to the route, the target and the caller)

Every function below follows the same order:
1. **Who and where come first.** The function checks, on the target the caller **named** (the invoice or payment id): `app_role()` is in the allowed set, `app_company_id()` is the target's company, and `app_city_ok(target.cityId)` holds. A failure is refused with 42501 "not allowed", the same wording as `app_carry_deposits`, so "not yours" and "does not exist" look the same.
2. **Then the key lookup,** filtered by `companyId = app_company_id()`, `createdById = app_user_id()` and `idempotencyKey = p_key`. A key from another user or another city looks like "no such key" and is never returned.
3. **A found row is returned only if** its `requestHash` equals `p_request_hash` **and** its target equals the named target (the same `invoiceId`, or the same `paymentId` for refunds). Otherwise the function refuses with 22023 `idempotency key reused`, which maps to 422 `idempotency_key_reused`.
4. **Uniqueness** is `(companyId, createdById, idempotencyKey)` on both payments and refunds.

**The request hash (4b API)** is `sha256("<METHOD> <route template>\n<path id>\n<canonical JSON of the parsed body>")`. The canonical JSON is the Zod-parsed body with keys sorted recursively and no whitespace. For example:
- `"POST /invoices/{id}/payment-link\n<invoiceId>\n{}"`
- `"POST /invoices/{id}/payments\n<invoiceId>\n{...}"`
- `"POST /payments/{id}/refunds\n<paymentId>\n{...}"`

So the route and the target are in the hash even when the body is `{}`, as it always is for pay links. The caller is stored as `createdById`, a new column on payments.

- **`app_open_card_payment(p_invoice uuid, p_idempotency_key text, p_request_hash text) RETURNS jsonb`.** Callers: ADMIN, or a CITY_MANAGER of the invoice's city.
  - Locks the invoice. It must be SENT or PART_PAID with an amount due above 0; otherwise 23514 `invoice <id> is not payable`.
  - Then, following `paymentLinkPlan`, it does one of three things:
    - closes a clock-expired open link as FAILED `expired`;
    - reuses an open link;
    - inserts `payments(kind PAYMENT, method CARD, status PENDING, amountMinor = total − paid, createdById = app_user_id())`.
  - **The amount is computed here**, from the locked invoice.
- **`app_attach_checkout_session(p_payment uuid, p_session_id text, p_url text, p_expires_at timestamptz)`.** Same callers and the same who-and-where check, on the payment.
  - The payment must be PENDING, CARD, and have `providerRef IS NULL`.
  - `p_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'`.
  - `p_url LIKE 'https://checkout.stripe.com/%'`, at most 2048 characters.
  - `now() < p_expires_at <= now() + interval '24 hours 5 minutes'`.
- **`app_close_card_payment(p_payment uuid, p_failure_code text)`.** Same callers. Moves a PENDING CARD payment to FAILED with `provider_error`, `cancelled` or `expired`.
- **`app_sweep_card_payments(p_now timestamptz) RETURNS integer` (SEC-45).** For the sweeper; callable **only with no context**. It closes PENDING CARD payments that have `providerRef IS NULL` and are older than 5 minutes, as FAILED `provider_error`. It takes no payment ids and returns the count.
- **`app_record_manual_payment(p_invoice uuid, p_amount int, p_method text, p_received_at timestamptz, p_reference text, p_idempotency_key text, p_request_hash text)`, only if the owner says yes to D1.** It follows the same order of checks, caps the amount at the amount due and writes an audit row. If the owner says no, ADMIN writes under the existing RLS, with the same hash and key rules.

## 5. The state machine (`decidePaymentEvent`)

It is total and deterministic, it never throws, and it only proposes moves the guards allow; `apply` re-checks each proposal (section 4). In the table, P is the stored payment and R is the stored refund or chargeback found for the event. "Flag X" means a `payment_anomalies` row of kind X.

| Event (normalized) | Stored state | Decision |
|---|---|---|
| CHECKOUT_PAID (session completed and paid, or async succeeded) | no P | NOOP unknown_target |
| | P PENDING, amount = P.amount, currency PHP | **PAYMENT_SUCCEEDED** (intent id, paidAt = event time) |
| | P PENDING, other amount | **PAYMENT_FAILED** amount_mismatch + flag AMOUNT_MISMATCH (never credited) |
| | P PENDING, not PHP | **PAYMENT_FAILED** currency_mismatch + flag CURRENCY_MISMATCH |
| | P SUCCEEDED/REFUNDED, same intent | NOOP already_applied |
| | P SUCCEEDED/REFUNDED, other intent | NOOP + flag DUPLICATE |
| | P FAILED (expired, cancelled, rejected) | NOOP + flag ORPHAN_PAYMENT (money taken: refund it at Stripe) |
| CHECKOUT_UNPAID (completed, payment pending) | any | NOOP awaiting_async |
| CHECKOUT_FAILED (expired, async failed) | P PENDING | **PAYMENT_FAILED** expired / async_failed |
| | P FAILED / other | NOOP already_applied / stale_event |
| INTENT_SUCCEEDED | no P, or P PENDING | NOOP unknown_target (the session event credits) |
| | P SUCCEEDED/REFUNDED, amounts agree | NOOP already_applied (otherwise flag the mismatch) |
| INTENT_FAILED | any | NOOP attempt_failed |
| CHARGE_REFUNDED | any | NOOP informational |
| REFUND (created, updated, failed) | R PENDING, event SUCCEEDED/FAILED | **REFUND_SETTLE** |
| | R settled with the same status, or event PENDING | NOOP already_applied / stale_event |
| | R SUCCEEDED and event FAILED (or the reverse) | NOOP + flag REFUND_UNMATCHED |
| | R amount differs from the event | NOOP + flag AMOUNT_MISMATCH |
| | no R (a dashboard refund), P SUCCEEDED, amount within refundable | **REFUND_INSERT** REFUND in the event's status |
| | no R, beyond refundable or P not SUCCEEDED | NOOP + flag REFUND_UNMATCHED |
| DISPUTE_OPENED | no R, P SUCCEEDED, within refundable | **REFUND_INSERT** CHARGEBACK PENDING (counts as pending; money unchanged) |
| | R exists | NOOP already_applied |
| | P not SUCCEEDED, or beyond refundable | NOOP + flag CHARGEBACK |
| DISPUTE_CLOSED lost / won | R PENDING | **REFUND_SETTLE** SUCCEEDED (money out) / FAILED (kept) |
| | no R, lost | **REFUND_INSERT** CHARGEBACK SUCCEEDED |
| | no R, won, P SUCCEEDED, amount fits | **REFUND_INSERT** CHARGEBACK FAILED (no money moves; a late "created" finds it closed) |
| | no R, won, otherwise | NOOP informational |

Any refund or dispute event that is not in PHP: NOOP + flag CURRENCY_MISMATCH. QA turns this table into database parity tests. The fixtures in `payments.test.ts` are shaped like Stripe test-mode events.

## 6. The pay link (4b API)

`POST /invoices/:id/payment-link` takes the body `{}` (strict) and requires an `Idempotency-Key`. Allowed: `PAYMENT_LINK_ROLES` (ADMIN, and a CITY_MANAGER of the invoice's city). It returns `PaymentLink`.

1. **Transaction 1:** `app_open_card_payment(invoice, key, hash)`, with the hash built as in section 4. It returns REUSE (with the stored URL and expiry) or a new PENDING payment. Write an **audit row**, `payment_link.created` or `payment_link.reused` (SEC-48). Commit.
2. **Create the session at Stripe, outside any transaction.** Call `stripe.checkout.sessions.create` with:

   ```
   {
     mode: "payment",
     allowed_payment_method_types: ["card"],
     line_items: [{ quantity: 1, price_data: { currency: "php", unit_amount: payment.amountMinor, product_data: { name: "Invoice INV-000123" } } }],
     client_reference_id: payment.id,
     metadata: { dispatchly_payment_id: payment.id },
     expires_at: now + PAYMENT_LINK_TTL_MINUTES,
     success_url: PAYMENT_RETURN_URL + "/thanks",
     cancel_url: PAYMENT_RETURN_URL + "/cancelled"
   }
   ```

   with the options `{ idempotencyKey: "checkout:" + payment.id }`.
   - **Deliberately off:** `allow_promotion_codes`, `automatic_tax`, `adjustable_quantity` and `customer_email` are not set, and `adaptive_pricing` is `{ enabled: false }`. Nothing may change the amount, the currency or who the payer is.
   - Card only, so there are no asynchronous methods. Their events are still handled. The Stripe SDK (v23) removed `payment_method_types`; `allowed_payment_method_types` is a filter on the methods enabled in the Stripe dashboard, so cards must be enabled there.
   - The product name carries only the invoice number. No customer data is sent.
   - The metadata is for people reading the Stripe dashboard. It is never read back to find or credit a payment.
3. **Transaction 2:** `app_attach_checkout_session(payment, cs_id, url, expires_at)`.
   - If Stripe explicitly refuses: `app_close_card_payment(payment, 'provider_error')`, an audit row, and 503 `payments_unavailable`.
   - If Stripe times out: leave the payment PENDING with no ref. A retry with the same `Idempotency-Key` reaches the same Stripe session through `checkout:<paymentId>`. Without a retry, the sweeper closes it.
4. **Cancel:** `POST /payments/:id/cancel-link`, with the same roles and city check. It calls `stripe.checkout.sessions.expire` outside a transaction, then `app_close_card_payment(payment, 'cancelled')`, and writes an audit row, `payment_link.cancelled`. If Stripe says the session is already complete, it answers 409 `payment_state_conflict`; the webhook credits that payment.
5. **The sweeper (SEC-45)** is a BullMQ repeatable job, `payments:sweep-links`: every 15 minutes, `tz: UTC`, `attempts: 3`, exponential backoff. It **never uses `runAsSystem`.** It works in plain no-context transactions:
   - `app_sweep_card_payments(now())` closes links that were never attached.
   - For a link past `expiresAt` + the grace period with no final event, it retrieves the session at Stripe, outside a transaction.
     - **Expired:** `begin`/`apply` with the real `checkout.session.expired` event.
     - **Complete and paid:** fetch the real `checkout.session.completed` event with `stripe.events.list`. Keep it only if `livemode` is false and `data.object.id` equals the swept session id. Feed it through **the same `PaymentEventService`** as the webhook (section 2, step 5). `webhook_events` dedupes it.
6. **One open card payment per invoice,** enforced by the database (section 9). While a link is open, the API and the database guard both refuse a manual payment (`invoice_has_pending_payment`), and voiding the invoice is refused (4a).

**The return pages.** `PAYMENT_RETURN_URL` points at a **public "thank you" page** in the web app; the payer is not a Dispatchly user. The page shows no invoice data and never treats `?session_id=` as proof of payment. Only the webhook credits.

## 7. Manual payments and refunds (4b API)

**Manual payment:** `POST /invoices/:id/payments`, body `RecordCashPaymentInput`, with an `Idempotency-Key`. Allowed: `MANUAL_PAYMENT_ROLES` (ADMIN by default, D1). All in one transaction:
1. Check the role and the city on the invoice.
2. Check the key under the SEC-43 rules: company, `createdById`, target; a different hash or a different invoice gets 422.
3. Lock the invoice `FOR UPDATE` and run `checkManualPayment`.
4. Insert a SUCCEEDED payment with `paidAt = receivedAt` and `createdById`. The bank or receipt number goes in the **new `payments.reference` column, never in `providerRef`** (SEC-46). `providerRef` holds Stripe `cs_` ids only, and a CHECK enforces it.
5. Recompute the invoice. If it is now PAID, the job moves to PAID.
6. Write the **audit row** `payment.recorded`.

**Refund:** `POST /payments/:id/refunds`, body `RefundInput`, with an `Idempotency-Key`. Allowed: `REFUND_ROLES` (ADMIN).
1. **Transaction 1.**
   - Check the role and the city on the payment, then the key (SEC-43; the target is the payment id).
   - Lock the payment `FOR UPDATE` and run `checkRefundRequest`, which counts pending refunds and open disputes.
   - Insert the refund PENDING, with `idempotencyKey`, `requestHash` and `createdById`, and write the audit row `refund.requested`.
   - A cash or bank payment's refund is settled SUCCEEDED right here, because the money goes back by hand.
   - Commit.
2. **For a card payment,** call `stripe.refunds.create({ payment_intent, amount, metadata: { dispatchly_refund_id } }, { idempotencyKey: "refund:" + refund.id })`, **outside** the transaction.
3. **Store the returned `re_` id by compare-and-set:** `UPDATE refunds SET providerRef = $re WHERE id = $id AND status = 'PENDING' AND (providerRef IS NULL OR providerRef = $re)`. Zero rows means the webhook already attached it, which is fine.
4. **Two different outcomes.**
   - **Explicit refusal** by Stripe (HTTP 4xx `StripeInvalidRequestError` or a card error): mark the refund FAILED, write the audit row `refund.refused` with only the Stripe error `type` and `code`, and answer 503 `payments_unavailable`.
   - **Timeout, network error or 5xx:** the outcome is unknown. **Leave the refund PENDING** and answer 202 with the refund. The webhook settles it, or a retry with the same key reaches the same Stripe refund through `refund:<id>`.
5. **The `refund.*` webhook settles it.** If it arrives before step 3, `begin` finds the refund through the hint, which is pinned to the same locked payment, PENDING, no ref yet and the same amount (section 4). So a refund is never inserted twice.

**Idempotency storage:** see section 4. Same key, same caller, same route, same target and same body: you get the first result and status back. Anything else with that key gets 422 `idempotency_key_reused`.

## 8. Reconciliation (4b API)

`GET /reconciliation?from&to[&cityId&state&kind&page&pageSize]` returns a `ReconciliationReport`.
- **Who sees what:** ADMIN sees all cities. A CITY_MANAGER sees their own cities, enforced in the guard and in RLS whatever `cityId` says. A foreign city answers the same as "not found".
- **Loading** takes four or five queries regardless of size (no N+1): the invoices issued in the range, their payments and refunds, the unresolved `payment_anomalies`, and the job statuses. The range is at most 366 days. More than 5 000 invoices in one range answers 422.
- **Computing:** `reconcile(invoice, payments, refunds, { now, anomalies })` builds each row. `summarizeReconciliation` runs over **all** filtered rows, then the rows are paged. A row is MATCHED (settled, no flag), OPEN (still owed, no flag) or MISMATCH (any flag). Demo story step 7 ends with `state = MATCHED`.
- **Resolving an anomaly:** `POST /reconciliation/anomalies/:id/resolve { note }` (ADMIN) sets `resolvedAt`, `resolvedById` and `note`, and writes the **audit row** `anomaly.resolved` (SEC-48). Nothing is ever deleted.
- **Not in 4b:** comparing with Stripe balance transactions and payouts (D6).

## 9. What role-db must provide (summary; details in the handoff and section 14)

1. **`payments`:**
   - Stripe columns: `providerIntentRef`, `providerUrl`, `providerExpiresAt`.
   - `failureCode`.
   - `reference`, for manual entries (SEC-46).
   - `createdById` (FK to users; null for the system).
   - `idempotencyKey` and `requestHash`, unique on `(companyId, createdById, idempotencyKey)` (SEC-43).
   - `amountMinor` and `currency` frozen once `providerRef` is set, even while PENDING (SEC-46).
2. **`refunds`:** `idempotencyKey` and `requestHash`, unique on `(companyId, createdById, idempotencyKey)`.
3. **Prefix CHECKs (SEC-46):**
   - `payments.providerRef IS NULL OR (method = 'CARD' AND providerRef ~ '^cs_[A-Za-z0-9_]{1,250}$')`
   - `payments.providerIntentRef ~ '^pi_[A-Za-z0-9_]{1,250}$'`
   - `refunds.providerRef ~ '^(re|pyr|dp|du)_[A-Za-z0-9_]{1,250}$'`, with the kind matching the prefix.
4. **Global partial unique indexes** on `payments.providerRef`, `payments.providerIntentRef` and `refunds.providerRef`.
5. **One open card payment per invoice:** `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD'`. The guard also refuses a non-CARD SUCCEEDED payment on an invoice that has one.
6. **`webhook_events`:** new columns `facts`, `companyId`, `cityId`, `lockedPaymentId`, `lockedRefundId` and `lockedTxid`, plus `REVOKE INSERT, UPDATE … FROM dispatchly_app` (SEC-44).
7. **New table `payment_anomalies`,** with a new enum.
8. **Functions:** `app_payment_event_begin`, `app_payment_event_apply`, `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment` and `app_sweep_card_payments`, plus `app_record_manual_payment` if D1 is yes.
9. **Reconciliation indexes.**
10. **Before 4b ships:**
    - the void-with-pending refusal in `invoices_guard` (`handoffs/2026-12-19-backend-to-db-void-pending-payment.md`);
    - no payment attached to a VOID invoice.

## 10. Local development and CI without real Stripe

- **Unit tests (CI today):** fixture events built in code, with no network, no keys and no secrets. Every key-shaped value in the tests is assembled at run time, so nothing in the tree looks like a credential to a secret scanner.
- **API tests (4b API):**
  - `apps/api/test/support/fake-stripe.ts` signs a fixture body with a throwaway secret made inside the test (the `whsec_` prefix plus random bytes). It uses the documented scheme `t=<unix>,v1=hex(HMAC_SHA256(secret, t + "." + body))`.
  - The Stripe client sits behind a `PaymentProvider` injection token. CI uses `FakePaymentProvider`: no network, deterministic `cs_test_…` ids, and it records each call so tests can assert the idempotency keys and Checkout parameters. It can be told to refuse or to time out, so both refund outcomes are tested.
  - CI holds **no** Stripe secret.
- **Manual end-to-end (owner, optional):**
  1. Put your own test keys in `apps/api/.env`, which is never committed.
  2. Run `stripe listen --forward-to localhost:3000/webhooks/stripe` and use the webhook secret it prints.
  3. Pay with the card 4242 4242 4242 4242.
- **Mock/demo mode (web):** unchanged.

## 11. Environment variables (4b API; `.env.example` holds placeholders only)

| Name | Example | Rule |
|---|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_<redacted>` | Already listed. Test key only, refused at boot otherwise, never logged. Recommended: a restricted test key (`rk_test_` prefix) limited to Checkout Sessions write, Refunds write and Events read. |
| `STRIPE_WEBHOOK_SECRET` | `whsec_<redacted>` | Already listed. One per environment and endpoint. |
| `STRIPE_WEBHOOK_TOLERANCE_SECONDS` | `300` | Optional. 1 to 600, default 300. |
| `PAYMENT_RETURN_URL` | `https://app.example.test/pay` | New. **Checked at boot.** It must be an absolute `https` URL (`http` only for `localhost` or `127.0.0.1`), with no userinfo, query or fragment. It is **never** built from `Host`, `Origin` or the request. It is the base of the public "thank you" and "cancelled" pages. |

**When payments run.** Payments are **off** when both Stripe keys are empty: the routes answer 503 `payments_unavailable` and the API still boots. The API refuses to boot if only one key is set, if a key looks live, or if payments are on and `PAYMENT_RETURN_URL` is bad.

## 12. Logging, audit and personal data

- **Webhook logs** carry `eventId`, `type`, the decision's `action` and `reason`, the anomaly kind, our own ids, and the name of any refused check. They **never** carry:
  - the body, or `err.body` (body-parser attaches the raw body to parse errors; the global exception filter must not log it);
  - the `stripe-signature` header;
  - `StripeError.raw` (it carries the request params);
  - the customer email, or the card brand and last4.
- **Pay link logs** carry our payment id and the Stripe session id, **never the Checkout URL**. Stripe errors are logged as `type`, `code` and the request id only.
- **Audit rows (SEC-48)** are written in the same transaction as the change. Each carries the actor (null for the system), the action, the ids, the amount, and the `eventId` when a webhook wrote it. They never carry card data. The actions are:
  - `payment_link.created`, `payment_link.reused`, `payment_link.cancelled`
  - `payment.recorded`
  - `refund.requested`, `refund.refused`
  - `anomaly.resolved`

  Changes driven by webhooks are already traced by `webhook_events` and `payment_anomalies`.
- **Erasure:** details a payer types into Stripe Checkout (email, card) are held by Stripe, and deleting them is Stripe's job. Our records keep only Stripe ids. The privacy and erasure docs should say so.

## 13. Open owner decisions

| # | Decision | Default until decided |
|---|---|---|
| D1 | May a CITY_MANAGER record cash or bank payments for their own cities? | No, ADMIN only. If yes, it goes only through `app_record_manual_payment`, with the SEC-43 binding and an audit row; RLS is never widened. |
| D2 | Chargebacks: count the money as gone when the dispute is **opened** (Stripe withdraws it then) or when it is **lost**? | When lost. An open dispute is PENDING, blocks further refunds, and is flagged CHARGEBACK. |
| D3 | Should a full refund or a lost chargeback move a PAID job back to DONE? | No. The job stays PAID and reconciliation flags MISSING_PAYMENT. |
| D4 | Partial card payments by link? | No. A link is for the whole amount due; part payments are manual. |
| D5 | Overpayment by manual entry, kept as a credit? | Refused (`payment_exceeds_balance`). |
| D6 | Reconcile against Stripe balance transactions and payouts too? | Not in 4b. |
| D7 | Surcharges, card fees passed on, tips? | None. Promotion codes, automatic tax, adaptive pricing and adjustable quantity are off. |
| D8 | Card deposits at quote acceptance? | Not in 4b. |

## 14. Acceptance checklists (security gate, from the 4b design review)

### DB (4b migration, role-db)
1. Every new function is `SECURITY DEFINER` with `SET search_path = public, pg_temp`, `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO dispatchly_app` only. Calls to anything that is not built in are schema-qualified. Refusals use the "not allowed" wording from `app_carry_deposits`.
2. `app_payment_event_begin` and `app_payment_event_apply` refuse (42501) when `app_role()`, `app_company_id()` or `app_user_id()` is set. No gate is widened to SYSTEM.
3. `begin` takes the normalized facts and validates their shapes. It inserts into `webhook_events` with `ON CONFLICT DO NOTHING`, and stores the facts, the locked ids and `txid_current()` on that row. No GUC.
4. Lookups:
   - **Payment:** by `providerRef` or `providerIntentRef`, plus `method = 'CARD' AND kind = 'PAYMENT'`, `FOR UPDATE`; the snapshot is read after the lock.
   - **Refund:** `paymentId` = the locked payment, kind matched to the prefix, `FOR UPDATE`.
   - **Hint:** same payment, REFUND, PENDING, `providerRef IS NULL`, same amount.
5. `apply` reads the event row (same txid, `processedAt IS NULL`) and re-checks each decision against the stored facts, using the table in section 4. The invoice and the job come from the locked payment. A DRAFT or VOID invoice is never moved, and a PAID job is never moved back.
6. `REVOKE INSERT, UPDATE ON webhook_events FROM dispatchly_app`. `payment_anomalies` has no INSERT policy, an ADMIN-only resolve that can happen once, and no DELETE.
7. Columns and constraints:
   - global partial unique indexes on `payments.providerRef`, `payments.providerIntentRef` and `refunds.providerRef`;
   - the prefix CHECKs;
   - `payments.reference` for manual entries;
   - `amountMinor` and `currency` frozen once `providerRef` is set.
8. `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD'`. The guard refuses a manual SUCCEEDED payment while that row exists. The void-with-pending refusal and the no-attach-to-VOID rule are merged.
9. `app_open_card_payment`, `app_attach_checkout_session` and `app_close_card_payment` check the company, the role and `app_city_ok` on the **named** target **before** any key lookup. Idempotency is bound to the target and the caller, unique on `(companyId, createdById, idempotencyKey)`. The attach function applies the session id, URL and expiry checks from section 4.
10. `app_sweep_card_payments(now)`, callable with no context, takes no ids.
11. `payment_anomalies` and the new `webhook_events` columns hold no payload and no personal data. A new enum `ReconciliationMismatchKind` matches `packages/shared` value for value, with parity checked in verify.
12. `verify.ts` and the race check prove each of these on Postgres as `dispatchly_api`:
    - a user context calling begin or apply gets 42501;
    - apply without begin, or with a hand-set `dispatchly.payment_event`, gets 42501;
    - `PAYMENT_SUCCEEDED` is refused for an event whose amount differs;
    - a refund ref on another payment is not found;
    - a cross-city or other-user idempotency key is refused and returns no row;
    - a direct INSERT into `webhook_events` gets permission denied;
    - two concurrent identical events give one apply;
    - EXPLAIN shows index scans for the global lookups.

### API (4b API PR, role-backend)
1. On exactly `POST /webhooks/stripe`: the limiter, then `express.raw` (256 KB), both mounted before `setup-app.ts:22`. The route is `@Public()`, with no CORS and no tenant transaction.
2. `parseStripeSignatureHeader` and `checkSignatureTimestamp` run first, then `constructEvent(rawBuffer, header, secret, tolerance)` with the same tolerance. Every failure answers 400 `webhook_signature_invalid` and logs only the reason.
3. `livemode` is refused before any DB call. `normalizeStripeEvent` runs on the verified buffer only.
4. One no-context transaction: begin, then `decidePaymentEvent`, then apply. No Stripe call inside it. A 23505 inside apply gives NOOP + a DUPLICATE anomaly and 200. A 42501 gives 500 and is logged.
5. The idempotency hash covers the method, the route template, the path id and the canonical body. A replay needs the same caller. A missing key answers 428; a mismatch answers 422 `idempotency_key_reused`.
6. The Checkout Session:
   - `mode: "payment"`, card only, `php`;
   - the amount from the stored payment only;
   - `client_reference_id`, and `idempotencyKey: "checkout:" + paymentId`;
   - no promotion codes, `adaptive_pricing: { enabled: false }`, no automatic tax, no adjustable quantity, no `customer_email`;
   - URLs only from the boot-validated `PAYMENT_RETURN_URL`.
7. Refunds: lock the payment `FOR UPDATE` and run `checkRefundRequest`. Call Stripe with `idempotencyKey: "refund:" + refundId`. Store the `re_` id by compare-and-set. A timeout or unknown outcome leaves the refund PENDING (202); only an explicit refusal marks it FAILED.
8. The sweeper never uses `runAsSystem` for payment work. It uses `app_sweep_card_payments` and the shared `PaymentEventService`. Events from `events.list` get the `livemode` check, and only events whose object id is the swept session are kept.
9. Roles:
   - pay link: `PAYMENT_LINK_ROLES` plus the city check;
   - cash: `MANUAL_PAYMENT_ROLES`;
   - refund: `REFUND_ROLES`;
   - reconciliation and `GET /payments`: ADMIN and CITY_MANAGER, city-scoped whatever `cityId` says (a foreign city looks like "not found").
10. Logging never carries the body, `err.body`, the signature header, `StripeError.raw` or the Checkout URL. Stripe errors are logged as `type`, `code` and the request id only.
11. Audit rows for every action in section 12, in the same transaction.
12. HTTP tests:
    - a signed event accepted; a replay; a tampered body; a wrong secret; a timestamp ±301 s off; v0 only; a duplicated header; livemode;
    - a 40 KB body accepted; 257 KB answers 413; concurrent duplicates give one apply;
    - a cross-city or other-user idempotency key answers 422 or 404, never another invoice's link;
    - a unique violation in apply answers 200 with an anomaly;
    - a refund that times out stays PENDING; a refused refund is FAILED.
