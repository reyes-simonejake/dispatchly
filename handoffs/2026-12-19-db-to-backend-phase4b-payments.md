# db -> backend
**Task:** Build the 4b payments API on the functions in migration `20261219000200_payments_phase4b`.
**Why:** The DB now owns the money rules; the API is the caller. Report: `roles/db/reports/2026-12-19-phase4b-payments.md`.

## Rules for every call
- Call as `dispatchly_app` (the API's `SET LOCAL ROLE`). User functions need a session context (role, company, user, cities). Webhook and sweeper functions need NO context at all (no `app.role`, `app.company_id`, `app.user_id`): open a separate no-context transaction for them, otherwise 42501 `not allowed`.
- Never write `webhook_events` (INSERT/UPDATE/DELETE are revoked).
- Never write `payments."providerRef"` with anything that is not a `cs_` Checkout Session id on a CARD payment; use `reference` for manual payments. The CHECKs refuse it.
- Idempotency: hash = sha256 hex (64, lower case) of method + route + path id + canonical body. Key 8..255 of `[A-Za-z0-9_-]`.

## Functions
| Function | Returns |
|---|---|
| `app_open_card_payment(p_invoice uuid, p_idempotency_key text, p_request_hash text) jsonb` | `{action: CREATE\|REUSE\|REPLAY, closedPaymentId, payment}` (`payment` has id, status, amountMinor, currency, invoiceId, providerRef, providerUrl, providerExpiresAt, cityId, ...). CREATE: call Stripe with the payment id as idempotency key, then attach. REUSE and REPLAY: return the stored `providerUrl`. An expired link is closed and a new one created in the same call (`closedPaymentId`). |
| `app_attach_checkout_session(p_payment uuid, p_session_id text, p_url text, p_expires_at timestamptz) jsonb` | `{attached, payment}`; same attach again gives `attached: false`. Session must be `cs_...`, url `https://checkout.stripe.com/...`, expiry in the future and at most 24 h 5 min. |
| `app_close_card_payment(p_payment uuid, p_failure_code text) jsonb` | `{closed, payment}`; codes `provider_error`, `cancelled`, `expired`. Use `provider_error` when the Stripe call fails. |
| `app_payment_event_begin(p_provider text, p_event_id text, p_event_type text, p_event jsonb) jsonb` | `{"result":"duplicate"}`, `{"result":"unknown_target"}` or `{"result":"found", companyId, cityId, paymentId, payment:{status, amountMinor, refundedMinor, currency, providerIntentRef}, refunds:[{id,kind,status,amountMinor}], refund:{kind,status,amountMinor}\|null}` |
| `app_payment_event_apply(p_event_id text, p_decision jsonb) jsonb` | `{result:"applied", action, paymentId, refundId, invoiceId, invoiceStatus, jobStatus}` |
| `app_sweep_card_payments(p_now timestamptz) integer` | closes PENDING card payments with no session after 5 min (`provider_error`); returns the count |
| `app_refunds_unresolved(p_now timestamptz, p_limit integer default 50)` | rows `refundId, paymentIntent, amountMinor, createdAt, ageMinutes, recallable` |
| `app_flag_stale_refunds(p_now timestamptz) integer` | flags PENDING REFUNDs > 24 h (`REFUND_UNMATCHED`, eventId `sweep:refund:<id>`) |
| `app_fail_unresolved_refund(p_refund uuid, p_now timestamptz) boolean` | FAILED for a >= 24 h reference-less PENDING REFUND |

`p_event` (begin) is the normalized event, exact key set per kind, createdAt `YYYY-MM-DDTHH:MM:SS(.mmm)Z`, `p_event_id` `evt_...`, no extra keys (22023). It is the shared `PaymentProviderEvent` with `occurredAt` renamed `createdAt` as an ISO string; REFUND may add `refundHint` (our refund uuid from metadata). The event type must fit the kind (`checkout.session.completed` for CHECKOUT_PAID/UNPAID, `.expired` / `.async_payment_failed` for CHECKOUT_FAILED with the matching `reason`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `refund.updated`, `charge.dispute.created`, `charge.dispute.closed`).

`p_decision` (apply) is the shared `decidePaymentEvent` output with Dates as ISO strings. Keys per action: NOOP `{action, reason, anomaly}`; PAYMENT_SUCCEEDED `{action, intentId, paidAt, anomaly}`; PAYMENT_FAILED `{action, failureCode, intentId, anomaly}`; REFUND_INSERT `{action, kind, status, amountMinor, providerRef, settledAt, anomaly}`; REFUND_SETTLE `{action, status, providerRef, settledAt, anomaly}`. `anomaly` is null or `{kind, amountMinor}`. Webhook flow: one transaction: begin, decide from what begin returned, apply. Answer Stripe 200 for `duplicate`, `unknown_target` and any `applied`. A unique violation on a global Stripe id already comes back as `applied` + NOOP with a DUPLICATE anomaly.

## Errors to map (SQLSTATE + message)
| SQLSTATE | Message contains | Answer |
|---|---|---|
| 42501 | `not allowed` | 404 for the named invoice/payment (one answer for wrong role, city, company or unknown id); for webhook functions a bug (500) |
| 42501 | `decision refused: <check>` or `was not begun in this transaction` | 500, alert: the TypeScript decision and the DB disagree |
| 22023 | `idempotency key reused` | 422 |
| 22023 | `invalid ...` (key, hash, session, url, expiry, facts) | 422 (user input) or 500 (webhook facts) |
| 23514 | `invoice <id> is not payable` | 409 |
| 23514 | `invoice <id> has a pending payment` | 409 `invoice_has_pending_payment` (also for a manual payment while a link is open) |
| 23514 | `payment <id> is not ...` / `is settled` / `its amount, currency and session are frozen` | 409 `payment_state_conflict` |
| 23514 | `refund of N exceeds the M left to refund on payment` | 409/422 `refund_exceeds_payment` |
| 23505 | `payments_provider_ref_global_key` on attach | retry the create path with a new payment (never reuse a session) |

## What the API must do
1. Pay link: call `app_open_card_payment`; on CREATE call Stripe Checkout (amount from `payment.amountMinor`, never from the client), then `app_attach_checkout_session`; on a Stripe failure call `app_close_card_payment(..., 'provider_error')`.
2. Webhook route: verify the signature, normalize, then run begin, decide, apply in one no-context transaction. No payload or card data is stored.
3. Refunds: insert the PENDING refund as ADMIN (refunds_guard enforces the limit and locks the payment), send it to Stripe with our refund id as the idempotency key, and let `refund.updated` settle it. Set `idempotencyKey` and `requestHash` and `createdById` on the row.
4. Sweeper (queue job, no context): `app_sweep_card_payments(now())`; `app_refunds_unresolved` then re-call Stripe only for `recallable` rows; `app_flag_stale_refunds`; `app_fail_unresolved_refund` for the rest after 24 h.
5. Manual payments: plain INSERT with `reference` (not `providerRef`).
6. Reconciliation page: read `payment_anomalies` under RLS; an ADMIN resolves with `resolvedAt`, `resolvedById` = self, `note` (3..500 characters, no control characters).
