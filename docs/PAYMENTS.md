# Payments design (Phase 4b)

**Owner:** role-backend. **Status:** design, 2026-12-19. The contract and the pure rules are in `packages/shared/src/payments.ts` (unit tests in `payments.test.ts`). No endpoint, table or column exists yet for anything new below. Each one is marked **(4b API)** for the backend PR that follows, or **(db)** for role-db.

**Inputs:** SPEC 4.8 and rules 3 and 8; `docs/PHASES.md` Phase 4; security review `roles/security/reports/2026-12-18-phase4a-invoice-api-review.md` section 4; db report `roles/db/reports/2026-12-18-phase4a-invoices.md`.

**Hard rules**
- **Test mode only.** Keys must be `sk_test_`/`rk_test_` and `whsec_`, and the API refuses to boot otherwise. An event with `livemode: true` is never applied.
- **Money:** integer centavos, PHP only, UTC timestamps.
- **No card data.** We never store or log card data, customer email or the event payload. We keep only Stripe object ids (`cs_`, `pi_`, `re_`, `dp_`) and the event id and type.
- **The amount comes from the server.** A card payment's amount is the invoice's amount due, read under a lock. It never comes from the client or from event metadata.
- **Replays change nothing (rule 8).** The same event delivered twice changes nothing, and an event about an older state is a no-op.
- **A job is PAID only with a matching payment (rule 3).**

---

## 1. The flows at a glance

```
Manager: "Get pay link"  ──POST /invoices/:id/payment-link──►  API ──(lock invoice, PENDING payment, amount = amount due)──► DB
                                                                 └──► Stripe: create Checkout Session (Idempotency-Key = payment id)
Customer pays on Stripe ──► Stripe ──POST /webhooks/stripe (signed)──► API: verify raw body ─► normalize ─► one DB transaction:
                                                                         webhook_events insert ─► lock payment ─► decide ─► apply
Admin: cash / bank      ──POST /invoices/:id/payments (Idempotency-Key)──► API ─► DB (payment SUCCEEDED, invoice paid, job PAID?)
Admin: refund           ──POST /payments/:id/refunds  (Idempotency-Key)──► API ─► DB (refund PENDING) ─► Stripe refund ─► webhook settles it
Manager/Admin           ──GET /reconciliation?from&to──► API: load invoices + payments + refunds + anomalies (4 queries) ─► reconcile()
```

## 2. The webhook: exact processing algorithm (4b API)

Route: `POST /webhooks/stripe`. It is public (no JWT) and excluded from the global auth guard by an explicit `@Public()`. It has no CORS and is not in the OpenAPI "try it" list. The steps:

1. **Raw body, route-scoped.** In `configureApp`, before Nest's JSON parser, mount `express.raw({ type: "application/json", limit: "256kb" })` on exactly `POST /webhooks/stripe`. body-parser marks the request as parsed, so the global JSON parser (32 KB) skips it, and `req.body` is the untouched `Buffer`. We do **not** turn on `rawBody: true` globally, because that would keep a second copy of every request body. `jsonOnly` already allows `application/json; charset=utf-8`, which is what Stripe sends. A body over 256 KB gets 413 before any work is done. A missing or non-Buffer body gets 400 `webhook_signature_invalid`.
2. **Config gate.** If `stripeConfigProblems(STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET)` is not empty, the API refuses to boot when payments are enabled. If payments are disabled (keys empty), the route answers 503 `payments_unavailable` and Stripe retries later.
3. **Rate limit.** Use the shared limiter, keyed by IP, at 600 per minute. That is far above Stripe's bursts and still caps a flood. If the limiter cannot be reached the route fails closed with 503, which Stripe retries. That is safe because nothing has been written.
4. **Signature.** Call `stripe.webhooks.constructEvent(rawBuffer, req.header("stripe-signature"), STRIPE_WEBHOOK_SECRET, STRIPE_SIGNATURE_TOLERANCE_SECONDS)`. Stripe's SDK HMAC-SHA256s `t + "." + body` and compares every `v1` in constant time. Before that call we run `parseStripeSignatureHeader` and `checkSignatureTimestamp` ourselves (pure, unit-tested). This gives two things: we never pass tolerance 0, which turns the check off, and a header that is malformed, too old (more than 300 s) or too far in the future is refused before any crypto runs. Any failure gets **400 `webhook_signature_invalid`** with no detail. The log records only `{ reason: "signature" | "timestamp" | "header" }`, never the header or the body.
5. **Parse.** Run `JSON.parse` on the verified buffer, then `normalizeStripeEvent(json)`. The parser is a plain `z.object`, so unknown fields (customer details, card brand and last4, addresses, metadata other than our refund hint) are **dropped**. The results:
   - `livemode`: **200**, nothing written, logged at error level as `stripe_livemode_event` (a misconfigured dashboard). It is never applied.
   - `unhandled_type` and `not_ours`: **200**, nothing written.
   - `malformed`: **400 `webhook_event_unsupported`**. The event is signed but lacks the fields we need, which means the API version drifted. Stripe's dashboard shows the failures, so the owner notices. A retry will not fix it, but it harms nothing.
6. **One DB transaction** (READ COMMITTED, `DB_TX_TIMEOUT_MS`), through the two database functions in section 4. The order is:
   1. `app_payment_event_begin(...)` **inserts `webhook_events(provider='stripe', eventId, type)` first**, using `ON CONFLICT DO NOTHING`. If no row was inserted, this is a **duplicate delivery**: return `duplicate`, then commit and answer **200**.
   2. In the same call, it finds the target **by provider reference**: `payments.providerRef = cs_…` for checkout events, `payments.providerIntentRef = pi_…` for intent, refund and dispute events. It locks the payment `FOR UPDATE`, and locks the refund or chargeback by `refunds.providerRef` (or by the verified hint, see section 7). **The company and city come from that stored row**, never from event metadata. If nothing is found, it marks the event processed and returns `unknown_target`, and we answer 200.
   3. The API runs **`decidePaymentEvent(event, target)`**, the pure state machine in section 5.
   4. `app_payment_event_apply(eventId, decision)` applies the decision to the rows locked in step 2 and nothing else. In order: the payment or refund change, `payments.refundedMinor` and status, the invoice's `paidMinor` and status (same formulas as `computeInvoiceTotals` and `invoiceStatusAfterPayments`), the job DONE to PAID (rule 3, `jobStatusAfterInvoice`), any `payment_anomalies` row, and `webhook_events.processedAt = now()`.
   5. COMMIT, then answer **200 `{ "received": true }`**.
7. **After commit**, enqueue follow-ups on BullMQ: the "payment received" message and a reconciliation refresh. They are keyed by `eventId`, so a duplicate enqueue is a no-op, and they are never inline. If the enqueue fails, the payment is still recorded. The sweeper (section 6) re-sends any message that is missing.
8. **No Stripe API call inside the transaction.** The handler needs none: the signed event carries everything. Where a lookup at Stripe is needed (the sweeper), it happens before the transaction opens, so the transaction stays short.

### 2.1 What we answer, so Stripe retries correctly

| Situation | Status | Stripe does | Written |
|---|---|---|---|
| Applied, no-op, duplicate, unknown target, unhandled type, not ours, livemode | **200** | stops | webhook_events (except unhandled, not ours, livemode) |
| Business mismatch (wrong amount, late success, dispute we cannot store) | **200** | stops | webhook_events + payment FAILED and/or `payment_anomalies` row |
| Missing, malformed or old signature | **400** `webhook_signature_invalid` | retries for 3 days, then alerts | nothing |
| Signed but unparseable for a handled type | **400** `webhook_event_unsupported` | retries, shows in the dashboard | nothing |
| Body over 256 KB | **413** | retries | nothing |
| Payments not configured | **503** `payments_unavailable` | retries | nothing |
| DB down, lock or statement timeout, serialization failure, limiter down | **503** (500 for an unexpected bug) | retries with backoff | nothing: the rollback also removes the webhook_events row, so the retry is processed fresh |

We never answer 4xx for a business mismatch. A retry cannot fix one, and repeated failures make Stripe disable the endpoint. The mismatch goes into `payment_anomalies` and the reconciliation view instead.

### 2.2 Out-of-order delivery and retries
- Stripe does not guarantee order, and every retry gets a new signature and timestamp, so the 300 s tolerance never blocks a genuine retry.
- `decidePaymentEvent` is written against the **stored state**, not the event order. An older event about a state we have already passed is a `stale_event` no-op. A `refund.updated` (succeeded) before `refund.created` (pending) settles the refund, and the later pending event is stale. A `charge.dispute.closed` before `charge.dispute.created` records the final state, and the late created event is a replay. The unit test "ends in the same place whatever order" checks this.
- `checkout.session.completed` is the **only** event that credits a card payment. `payment_intent.succeeded` is a cross-check: it can arrive before the session event, when we do not yet know the intent id, so it is a no-op there. `payment_intent.payment_failed` is one failed card attempt, and the customer can retry on the same link. `charge.refunded` is a cumulative snapshot and is informational only. The `refund.*` events carry the refund id and are authoritative.

## 3. Response codes (`Phase4ProblemCode` + `Phase4bProblemCode`)

| Code | Status | Where |
|---|---|---|
| `webhook_signature_invalid` | 400 | webhook (4a list) |
| `webhook_event_unsupported` | 400 | webhook (new) |
| `payments_unavailable` | 503 | pay link, refund, webhook when Stripe is not configured or not reachable (4a list) |
| `idempotency_key_required` | 428 | pay link, manual payment, refund without `Idempotency-Key` (new) |
| `idempotency_key_reused` | 422 | same key, different body (new) |
| `invoice_not_payable` | 409 | pay link or manual payment on DRAFT, VOID, PAID or nothing due (4a list) |
| `invoice_has_pending_payment` | 409 | manual payment while a card link is open; new link while one is about to expire (4a list) |
| `payment_exceeds_balance` | 422 | manual payment above the amount due (4a list) |
| `received_at_in_future` | 422 | manual payment (new) |
| `refund_exceeds_payment` | 422 | refund above `refundableMinor` (4a list) |
| `payment_not_refundable` | 409 | refund of a payment that is not SUCCEEDED (4a list) |
| `payment_state_conflict` | 409 | cancelling a link Stripe already completed; a guard refusal (4a list) |

## 4. Database: why two definer functions, and no SYSTEM elevation in request code

The webhook has no user. Under RLS, `webhook_events` is SYSTEM only and payments are writable by ADMIN or SYSTEM only. The handler has three options:

- **(A)** A narrow definer lookup that returns the company id, then `runAsSystem(companyId)` from the controller. Security's note 4 allows this, but it is SYSTEM elevation from request code (SEC-41 spirit), with every SYSTEM right inside the webhook transaction.
- **(B)** One definer function that does everything, including the state machine in plpgsql. This duplicates the pure TypeScript rules in SQL, and they would drift.
- **(C, chosen)** Two definer functions around the pure TypeScript decision. The API never holds SYSTEM. The database owns tenancy, locking, idempotency and the legal moves. TypeScript owns the decision, which is unit-tested and shared with QA.

**(db) `app_payment_event_begin(p_provider text, p_event_id text, p_event_type text, p_target_kind text, p_target_ref text, p_refund_ref text, p_refund_hint uuid) RETURNS jsonb`**, SECURITY DEFINER, `search_path = public, pg_temp`:
- Refuses with 42501 unless the caller has **no** user context (`app_role() IS NULL AND app_company_id() IS NULL`). A user's transaction can never call it.
- Shape checks: provider `'stripe'`; `p_target_kind` in (`session`, `intent`); refs match `^(cs|pi|re|pyr|dp|du)_[A-Za-z0-9_]{1,250}$`.
- `INSERT INTO webhook_events … ON CONFLICT DO NOTHING`. If it was a conflict, return `{"result":"duplicate"}`.
- Looks up the payment by `providerRef` (session) or `providerIntentRef` (intent), **across companies**. This needs the global uniqueness in section 9. It locks the payment `FOR UPDATE`. It finds the refund by `(companyId, providerRef = p_refund_ref)`. If there is none and `p_refund_hint` is set, it uses the refund `id = p_refund_hint` **only if** that refund is on the same payment, PENDING, has `providerRef IS NULL`, and its amount equals the event amount. It locks that refund too.
- Records the event id and the locked ids in a transaction-local setting (`set_config('dispatchly.payment_event', …, true)`).
- Returns `{"result":"found", "companyId", "cityId", "paymentId", "payment":{status, amountMinor, refundedMinor, currency, providerIntentRef}, "refunds":[{id, kind, status, amountMinor}], "refund":{…}|null}`, or `{"result":"unknown_target"}` (and sets `processedAt`).

**(db) `app_payment_event_apply(p_event_id text, p_decision jsonb) RETURNS jsonb`**, SECURITY DEFINER:
- Refuses with 42501 unless `dispatchly.payment_event` names this event, which means `begin` ran in **this** transaction, and `processedAt` is still null. It acts only on the payment and refund that `begin` locked. It accepts no other id.
- `NOOP`: sets `processedAt`. Inserts the anomaly if one is given.
- `PAYMENT_SUCCEEDED {intentId, paidAt}`: PENDING to SUCCEEDED, sets `providerIntentRef` and `paidAt`. **It takes no amount:** the stored amount (the invoice's amount due at link time) is what counts.
- `PAYMENT_FAILED {failureCode, intentId}`: PENDING to FAILED.
- `REFUND_INSERT {kind, status, amountMinor, providerRef, settledAt}`: only on a SUCCEEDED payment, and only if `amountMinor` is at most amount minus refunded minus pending. It checks this itself and does not trust the API. `createdById` is null, meaning the system made it.
- `REFUND_SETTLE {status, providerRef, settledAt}`: the locked refund, PENDING to SUCCEEDED or FAILED. It stores `providerRef` if it was null.
- Then it recomputes: `payments.refundedMinor = Σ SUCCEEDED refunds`, and status REFUNDED when that reaches the full amount. Invoice `paidMinor` uses the same sum `app_carry_deposits` uses, and the status follows the `invoiceStatusAfterPayments` rule for SENT and PART_PAID invoices (a DRAFT or VOID invoice is never moved). **Job DONE to PAID** happens when the invoice became PAID (rule 3). A PAID job is never moved back (owner decision D3).
- The existing guards and CHECKs still fire, as a backstop.
- Returns `{"result":"applied", "invoiceId", "invoiceStatus", "jobStatus"}` for the follow-up queue.

**Why this is safe:** the API cannot use these two functions to write any row other than the one the event's own provider reference points at. It cannot credit an amount, because none is accepted. It cannot refund above what is left. It cannot act on a user's tenant, because the functions refuse any user context. The HMAC check stays in the API, because the database never sees the webhook secret.

**Other definer functions (db), so managers never need SYSTEM:**
- `app_open_card_payment(p_invoice uuid, p_idempotency_key text, p_request_hash text) RETURNS jsonb`: ADMIN, or a CITY_MANAGER of the invoice's city. It locks the invoice. It applies `paymentLinkPlan`'s rules: closes a clock-expired open link as FAILED `expired`, reuses an open link, or inserts `payments(kind PAYMENT, method CARD, status PENDING, amountMinor = total − paid)`. **The amount is computed here, from the locked invoice.** Same key and same hash returns the earlier row. Same key with a different hash gets 22023, which maps to `idempotency_key_reused`.
- `app_attach_checkout_session(p_payment uuid, p_session_id text, p_url text, p_expires_at timestamptz)`: PENDING only, and only while `providerRef IS NULL`. Same callers.
- `app_close_card_payment(p_payment uuid, p_failure_code text)`: PENDING to FAILED with `provider_error`, `cancelled` or `expired`. Same callers.
- If the owner allows manager cash entry (D1): `app_record_manual_payment(p_invoice uuid, p_amount int, p_method text, p_received_at timestamptz, p_reference text, p_idempotency_key text, p_request_hash text)`. Otherwise ADMIN keeps writing under the existing RLS.

## 5. The state machine (`decidePaymentEvent`)

It is total, deterministic and never throws, and it only proposes moves the guards allow. P is the stored payment and R is the stored refund or chargeback found for the event. "flag X" means a `payment_anomalies` row of kind X.

| Event (normalized) | Stored state | Decision |
|---|---|---|
| CHECKOUT_PAID (session completed, paid; or async succeeded) | no P | NOOP unknown_target |
| | P PENDING, amount = P.amount, currency PHP | **PAYMENT_SUCCEEDED** (intent id, paidAt = event time) |
| | P PENDING, other amount | **PAYMENT_FAILED** amount_mismatch + flag AMOUNT_MISMATCH (never credited) |
| | P PENDING, not PHP | **PAYMENT_FAILED** currency_mismatch + flag CURRENCY_MISMATCH |
| | P SUCCEEDED/REFUNDED, same intent | NOOP already_applied |
| | P SUCCEEDED/REFUNDED, other intent | NOOP + flag DUPLICATE |
| | P FAILED (expired, cancelled, rejected) | NOOP + flag ORPHAN_PAYMENT (money taken: refund it at Stripe) |
| CHECKOUT_UNPAID (completed, payment pending) | any | NOOP awaiting_async |
| CHECKOUT_FAILED (expired, async failed) | P PENDING | **PAYMENT_FAILED** expired or async_failed |
| | P FAILED / other | NOOP already_applied / stale_event |
| INTENT_SUCCEEDED | no P, or P PENDING | NOOP unknown_target (the session event credits) |
| | P SUCCEEDED/REFUNDED, amounts agree | NOOP already_applied (else flag the mismatch) |
| INTENT_FAILED | any | NOOP attempt_failed |
| CHARGE_REFUNDED | any | NOOP informational |
| REFUND (created/updated/failed) | R PENDING, event SUCCEEDED/FAILED | **REFUND_SETTLE** |
| | R settled, same status, or event PENDING | NOOP already_applied / stale_event |
| | R SUCCEEDED, event FAILED (or the reverse) | NOOP + flag REFUND_UNMATCHED |
| | R amount differs from event | NOOP + flag AMOUNT_MISMATCH |
| | no R (dashboard refund), P SUCCEEDED, amount within refundable | **REFUND_INSERT** REFUND in the event's status |
| | no R, beyond refundable or P not SUCCEEDED | NOOP + flag REFUND_UNMATCHED |
| DISPUTE_OPENED | no R, P SUCCEEDED, within refundable | **REFUND_INSERT** CHARGEBACK PENDING (counts as pending, money unchanged) |
| | R exists | NOOP already_applied |
| | P not SUCCEEDED or beyond refundable | NOOP + flag CHARGEBACK |
| DISPUTE_CLOSED lost / won | R PENDING | **REFUND_SETTLE** SUCCEEDED (money out) / FAILED (kept) |
| | no R, lost | **REFUND_INSERT** CHARGEBACK SUCCEEDED |
| | no R, won | NOOP informational |

Any refund or dispute event that is not in PHP gets NOOP + flag CURRENCY_MISMATCH.

QA can turn the table into database parity tests. The fixture events in `payments.test.ts` are shaped like Stripe test-mode events.

## 6. The pay link (4b API)

`POST /invoices/:id/payment-link`. Body `{}` (strict). An `Idempotency-Key` header is required. Allowed roles are `PAYMENT_LINK_ROLES` (ADMIN, and CITY_MANAGER of the invoice's city). It returns `PaymentLink`.

1. Transaction 1: `app_open_card_payment(invoice, key, hash)` returns REUSE (with the stored URL and expiry) or a new PENDING payment. Commit.
2. Outside any transaction: `stripe.checkout.sessions.create({ mode: "payment", payment_method_types: ["card"], line_items: [{ quantity: 1, price_data: { currency: "php", unit_amount: payment.amountMinor, product_data: { name: "Invoice INV-000123" } } }], client_reference_id: payment.id, metadata: { dispatchly_payment_id: payment.id }, expires_at: now + PAYMENT_LINK_TTL_MINUTES, success_url, cancel_url }, { idempotencyKey: "checkout:" + payment.id })`.
   - It uses **card only**, so there are no asynchronous methods. The async events are still handled for completeness.
   - The product name carries only the invoice number. No customer name or email is sent; Stripe asks the payer for their own.
   - Metadata is for people reading the Stripe dashboard only. It is **never** read back to find or credit a payment.
3. Transaction 2: `app_attach_checkout_session(payment, cs_id, url, expires_at)`. If Stripe fails, call `app_close_card_payment(payment, 'provider_error')` and answer 503 `payments_unavailable`.
4. A crash between steps 1 and 3 leaves a PENDING payment with no reference. The **sweeper** handles it. It is a BullMQ repeatable job, `payments:sweep-links`, run every 15 minutes, with `attempts: 3`, exponential backoff and `tz: UTC`. It:
   - closes PENDING card payments that have no `providerRef` and are older than the grace period (`provider_error`);
   - for links past `expiresAt` + grace with no final event, retrieves the session at Stripe (outside a transaction). If the session is expired, it closes the payment. If it is complete and paid, it fetches the real `checkout.session.completed` event with `stripe.events.list` and feeds it through the same pipeline (section 2, step 6). That event came from the authenticated API, so it needs no signature, and `webhook_events` still dedupes it.
5. One open card payment per invoice. This is enforced by the database (section 9). While a link is open, manual payments get `invoice_has_pending_payment`, and so does void (4a). This is what stops a cash payment and a card payment from both covering the same balance.

## 7. Manual payments and refunds (4b API)

- **Manual** `POST /invoices/:id/payments`. The body is `RecordCashPaymentInput` (the 4a `RecordPaymentInput`), with an `Idempotency-Key`. Allowed roles are `MANUAL_PAYMENT_ROLES` (ADMIN only by default, D1). The API locks the invoice `FOR UPDATE` and runs `checkManualPayment`. It inserts a SUCCEEDED payment with `paidAt = receivedAt`, recomputes the invoice, and moves the job to PAID if the invoice is now PAID. All of that happens in one transaction.
- **Refund** `POST /payments/:id/refunds`. The body is `RefundInput`, with an `Idempotency-Key`. Allowed roles are `REFUND_ROLES` (ADMIN).
  1. Transaction 1: lock the payment `FOR UPDATE` and run `checkRefundRequest`, which counts pending refunds and open disputes. Insert the refund as PENDING with `idempotencyKey`, then commit. A cash payment's refund is settled right here instead: SUCCEEDED, and the money goes back by hand.
  2. For a card payment, call `stripe.refunds.create({ payment_intent, amount, metadata: { dispatchly_refund_id } }, { idempotencyKey: "refund:" + refund.id })` **outside** the transaction.
  3. Store the returned `re_` id in a short transaction. If Stripe refuses, mark the refund FAILED and answer 503.
  4. The `refund.*` webhook settles it. If the webhook arrives before step 3, `begin` finds the refund by the **verified hint**: same payment, PENDING, no reference yet, same amount. So it is never inserted twice.
- **Idempotency storage:** the key and a SHA-256 of the canonical body are stored on the row it created (`payments` or `refunds`), unique per company. A retry with the same key and body answers with the first result and status. A retry with the same key and a different body gets 422 `idempotency_key_reused`.

## 8. Reconciliation (4b API)

`GET /reconciliation?from&to[&cityId&state&kind&page&pageSize]` returns `ReconciliationReport`. ADMIN sees all cities; a CITY_MANAGER sees their own cities only (city scope enforced in the guard and in RLS).
- **Loading:** invoices issued in the range, then the payments and refunds of those invoices, unresolved `payment_anomalies`, and job statuses. That is four or five queries regardless of size, so no N+1. The range is at most 366 days, and the server refuses (422) more than 5 000 invoices in one range.
- `reconcile(invoice, payments, refunds, { now, anomalies })` produces each row. `summarizeReconciliation` produces the summary over **all** filtered rows, then the rows are paged. Both are pure and never throw: bad data becomes a flag.
- **Mismatch kinds:** AMOUNT_MISMATCH, MISSING_PAYMENT, ORPHAN_PAYMENT, DUPLICATE, CURRENCY_MISMATCH, REFUND_UNMATCHED, CHARGEBACK, OVERPAID, STATUS_MISMATCH, STALE_PENDING. Their meanings are in `payments.ts`.
- **State:** MATCHED (settled, no flag), OPEN (still owed, no flag) or MISMATCH (any flag).
- **Demo story step 7** ("paid through Stripe test mode; reconciliation shows it matched") is the row `state = MATCHED`. It is covered in the unit tests.
- **Resolving an anomaly:** `POST /reconciliation/anomalies/:id/resolve { note }` (ADMIN) sets `resolvedAt`, `resolvedById` and `note`. The anomaly is never deleted.
- **Not in 4b:** comparing with Stripe's own balance transactions or payouts (owner decision D6).

## 9. What role-db must provide (summary; details in the handoff)

1. `payments`:
   - `providerIntentRef text NULL` (`pi_`). Set once, while PENDING, frozen after. Unique per company.
   - `providerUrl text NULL` and `providerExpiresAt timestamptz NULL`, for reusing a link.
   - `failureCode text NULL` (CHECK in the `PaymentFailureCode` set; set only with FAILED).
   - `idempotencyKey text NULL` and `requestHash text NULL`, unique `(companyId, idempotencyKey)`.
2. **Global** uniqueness for a provider lookup without a company: `UNIQUE (providerRef) WHERE providerRef IS NOT NULL` and `UNIQUE (providerIntentRef) WHERE … IS NOT NULL` on payments, and `UNIQUE (providerRef)` on refunds. Stripe ids are globally unique, so this only makes the cross-company lookup unambiguous.
3. One open card payment per invoice: `UNIQUE (invoiceId) WHERE status = 'PENDING' AND method = 'CARD'`.
4. `refunds`: `idempotencyKey` and `requestHash`, unique `(companyId, idempotencyKey)`.
5. New table `payment_anomalies`:
   - Columns: `id`, `companyId`, `cityId`, `invoiceId NULL`, `paymentId NULL`, `refundId NULL`, `kind` (enum = `ReconciliationMismatchKind`), `eventId`, `amountMinor NULL`, `detectedAt`, `resolvedAt NULL`, `resolvedById NULL`, `note NULL`.
   - Unique `(eventId, kind)`.
   - RLS: SELECT for ADMIN all cities and CITY_MANAGER own cities; INSERT only through the definer function; UPDATE of the resolve fields for ADMIN only. No DELETE.
6. Functions: `app_payment_event_begin`, `app_payment_event_apply`, `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment`, and optionally `app_record_manual_payment`.
7. Indexes for reconciliation: `invoices (companyId, cityId, issuedAt)` where status is not DRAFT; `payments (invoiceId)` (already present as `(invoiceId, status)`); `refunds (paymentId)` (present); `payment_anomalies (companyId, resolvedAt, invoiceId)`.
8. **Before 4b ships:** the pending refusal in invoices_guard from `handoffs/2026-12-19-backend-to-db-void-pending-payment.md`, not merged yet. Also refuse attaching a payment to a VOID invoice.

## 10. Local development and CI without real Stripe

- **Unit tests (CI today):** the fixture events in `packages/shared/src/payments.test.ts` are built in code, with no network, keys or secrets.
- **API tests (4b API):**
  - `apps/api/test/support/fake-stripe.ts` will sign a fixture body with a throwaway secret made in the test (`"whsec_" + randomBytes`), using the documented scheme `t=<unix>,v1=hex(HMAC_SHA256(secret, t + "." + body))`.
  - The tests post the signed body to the webhook. The cases are: accepted, replay (200 and nothing changes), tampered body, wrong secret, timestamp 301 s old or in the future, v0-only header, and livemode.
  - The Stripe client sits behind a `PaymentProvider` injection token. CI uses `FakePaymentProvider`: no network, deterministic `cs_test_…` ids, and recorded calls so idempotency keys can be asserted.
  - CI holds **no** Stripe secret at all.
- **Manual end-to-end (owner, optional):**
  1. Put the owner's own test keys in `apps/api/.env` (never committed).
  2. Run `stripe listen --forward-to localhost:3000/webhooks/stripe` and paste the printed `whsec_` into `STRIPE_WEBHOOK_SECRET`.
  3. Pay with the card `4242 4242 4242 4242` on the hosted page.
  4. To trigger events: `stripe trigger checkout.session.completed` (unknown target, gets 200 and does nothing) and `stripe trigger charge.dispute.created`.
- **Mock/demo mode (web):** unchanged. The web mock keeps its own fake pay flow (the project is a showcase).

## 11. Environment variables (4b API; placeholders only in `.env.example`)

| Name | Example | Rule |
|---|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_…` | already listed. Test key only, refused at boot otherwise; never logged |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` | already listed. Per environment: each preview has its own endpoint and secret |
| `STRIPE_WEBHOOK_TOLERANCE_SECONDS` | `300` | optional, 1..600, default 300 |
| `PAYMENT_RETURN_URL` | `https://app.example.test/invoices` | new. Where Checkout returns (`success_url`/`cancel_url`); https except on localhost |

Payments are **off** when both keys are empty: the routes answer 503 `payments_unavailable`, and the API still boots. If only one key is set, or a key is live-shaped, the API refuses to boot.

## 12. Logging and personal data
- **Webhook:** log `eventId`, `type`, decision `action`/`reason`, anomaly kind, and our own ids. Never log the body, the signature header, amounts tied to a person, the customer's email, or the card brand or last4.
- **Pay link:** log our payment id and the Stripe session id. Never log the URL (it is a payment page link).
- **Errors from Stripe:** log `type`, `code` and the request id only (the SDK error carries the request params).

## 13. Open owner decisions

| # | Decision | Default until decided |
|---|---|---|
| D1 | May a CITY_MANAGER record cash or bank payments for their own cities? | No: ADMIN only (as in 4a) |
| D2 | Chargebacks: count the money as gone when the dispute is **opened** (Stripe withdraws it then) or when it is **lost**? | When lost. An open dispute is PENDING, blocks further refunds, and is flagged CHARGEBACK |
| D3 | Should a full refund or a lost chargeback move a PAID job back to DONE? | No. The job stays PAID and reconciliation flags MISSING_PAYMENT |
| D4 | Partial card payments (pay part of the amount due by link)? | No. A link is for the whole amount due; part payments are manual |
| D5 | Overpayment by manual entry (record more than due, keep a credit)? | Refused (`payment_exceeds_balance`) |
| D6 | Reconcile against Stripe balance transactions and payouts as well? | Not in 4b (internal records and webhook anomalies only) |
| D7 | Surcharges, card fees passed to the customer, tips | None. The amount is the invoice's amount due, exactly |
| D8 | Deposits by card at quote acceptance (kind DEPOSIT through Stripe) | Not in 4b. Deposits stay as 4a seeds and manual entries |
