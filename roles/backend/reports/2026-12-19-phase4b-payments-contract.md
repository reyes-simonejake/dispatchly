# Backend report: Phase 4b payments: contract, pure logic and design
**Role:** role-backend. **Date:** 2026-12-19. **Branch:** `backend/phase4b-payments-contract` (based on main at c0c4c68, which has #89, #91, #92, #96 and #98).

**Scope:** contract, pure rules and design only. This PR adds no endpoint, no migration and no new env value. The design is in `docs/PAYMENTS.md`.

## Contract changes (`packages/shared`, all additive, no existing shape changed)
New module `src/payments.ts`, exported from the index:
- **Inputs and responses.** `CreatePaymentLinkInput` is a strict empty object: the client can never send an amount. Also `PaymentLink` (https URL, PHP, `reused`), `RecordCashPaymentInput` (= 4a `RecordPaymentInput`), `RefundInput` (= 4a `CreateRefundInput`), the `IdempotencyKey` header schema, `PaymentFailureCode`, `PaymentListItem` and `PaymentListQuery`.
- **Reconciliation.** `ReconciliationMismatchKind` covers AMOUNT_MISMATCH, MISSING_PAYMENT, ORPHAN_PAYMENT, DUPLICATE, CURRENCY_MISMATCH, REFUND_UNMATCHED, CHARGEBACK, OVERPAID, STATUS_MISMATCH and STALE_PENDING. Also `ReconciliationState` (MATCHED, OPEN, MISMATCH), `ReconciliationMismatch`, `ReconciliationRow`, `ReconciliationSummary`, `ReconciliationQuery` (at most 366 days, ordered) and `ReconciliationReport`.
- **Webhook envelope.** `StripeEventEnvelope` plus the session, intent, charge, refund and dispute objects. They read only the fields we use; unknown fields such as customer email and card details are dropped. `STRIPE_HANDLED_EVENT_TYPES` lists the 12 handled types.
- **Roles.** `PAYMENT_LINK_ROLES` (ADMIN, CITY_MANAGER), `MANUAL_PAYMENT_ROLES` (ADMIN), `REFUND_ROLES` (ADMIN) and `RECONCILIATION_ROLES` (ADMIN, CITY_MANAGER).
- **Constants.** Signature tolerance is 300 s, with a maximum of 600 s. Link lifetime is 24 h; an open link is reused while 10 minutes or more are left, and the expiry grace is 5 minutes. A payment counts as stale pending after 26 h.
- **Problem codes.** New `Phase4bProblemCode`: `idempotency_key_required` (428), `idempotency_key_reused` (422), `received_at_in_future` (422) and `webhook_event_unsupported` (400). The 4b codes already in `Phase4ProblemCode` are reused.

## Pure functions (all unit-tested)
- `normalizeStripeEvent(json)`: turns a verified event into a typed `PaymentProviderEvent`, or one of livemode, unhandled_type, not_ours or malformed. It never throws.
- `decidePaymentEvent(event, storedTarget)`: the webhook state machine. It is total, deterministic and replay-safe. It proposes only moves the database guards allow: PENDING to SUCCEEDED or FAILED, refund PENDING to settled, and inserts only on a SUCCEEDED payment, never above what is refundable. Older or unknown states are no-ops, and money out of line raises an anomaly.
- `parseStripeSignatureHeader`: ignores v0, refuses a duplicate `t`, caps the header at 4 KiB.
- `checkSignatureTimestamp`: checks both directions and refuses a tolerance of 0.
- `stripeConfigProblems`: accepts test keys only and never echoes a value.
- `verifyProviderAmount`: exact amount, PHP only.
- `paymentLinkPlan`: computes the amount from the server-side invoice only.
- `checkManualPayment`, `refundableMinor` (counts pending refunds and open disputes) and `checkRefundRequest`.
- `jobStatusAfterInvoice`: rule 3.
- `reconcile(invoice, payments, refunds, {now, anomalies})`: never throws; mismatches come out sorted deterministically.
- `summarizeReconciliation`.

## Design (`docs/PAYMENTS.md`)
- **Webhook algorithm.** The raw body comes from a route-scoped `express.raw` (256 KB), not from a global `rawBody`. Then a config gate, a rate limit, our own header and timestamp checks, and `constructEvent`.
- **One transaction.** The webhook_events insert comes first, and a duplicate gets 200. The payment is found by provider reference, so the company and city come from the stored row. Then the pure decision, then the apply step, and the job moves to PAID when the invoice is PAID.
- **Status table.** It says which outcomes get 2xx, 4xx or 5xx so that Stripe retries correctly. Business mismatches always get 200 plus an anomaly.
- **No SYSTEM in request code.** The webhook uses two SECURITY DEFINER functions around the TypeScript decision (option C). Both refuse any user context, accept no amount, and act only on the rows they locked themselves. Managers get definer functions for the pay link too.
- **Pay link, manual payments, refunds.** The pay-link flow keeps the Stripe call outside the transaction and uses the payment id as the idempotency key. A sweeper is a BullMQ repeatable job. Manual payments and refunds take an Idempotency-Key and lock their rows.
- **Reconciliation** loads its data in 4 or 5 queries, with no N+1.
- **Local and CI without Stripe.** A fake signer and a FakePaymentProvider, so CI holds no secrets. The Stripe CLI is optional for the owner.
- **Env vars.** `STRIPE_WEBHOOK_TOLERANCE_SECONDS` and `PAYMENT_RETURN_URL` are new names for the 4b API PR. Logging rules and owner decisions D1 to D8 are also in the doc.

## Schema changes needed from db
`handoffs/2026-12-19-backend-to-db-phase4b-payments.md`:
- **Columns.** payments gets `providerIntentRef`, `providerUrl`, `providerExpiresAt`, `failureCode`, `idempotencyKey` and `requestHash`; refunds gets the idempotency columns.
- **Uniqueness.** Global unique on provider refs, plus one open card link per invoice.
- **New table** `payment_anomalies`, with a new enum.
- **Functions.** `app_payment_event_begin`, `app_payment_event_apply`, `app_open_card_payment`, `app_attach_checkout_session` and `app_close_card_payment`.
- **Reconciliation index**, and the still-open void-pending guard.

## Endpoints added or changed
None in this PR. Planned for the 4b API PR, with full detail in the doc:
- `POST /invoices/:id/payment-link`
- `POST /invoices/:id/payments`
- `POST /payments/:id/refunds`
- `GET /payments`
- `GET /reconciliation`
- `POST /reconciliation/anomalies/:id/resolve`
- `POST /webhooks/stripe`

## Verified (local, this worktree)
- `pnpm test`: shared **234** passed (was 165; +69 in `payments.test.ts`), api 551 passed, web 65 passed.
- `pnpm typecheck`: clean.
- `pnpm lint`: 0 errors.
- No integration suite was run: no API or database code changed.
- Context7 checked the following against current docs: the Stripe signature scheme (t and v1, v0 ignored, multiple v1 during secret rolling, default tolerance 300 s, tolerance 0 disables the check); `generateTestHeaderString` for tests; the dispute and refund event types and refund statuses; and NestJS raw body handling.

## Handoffs
- db: `handoffs/2026-12-19-backend-to-db-phase4b-payments.md`
- security: `handoffs/2026-12-19-backend-to-security-phase4b-payments.md`
- qa: `handoffs/2026-12-19-backend-to-qa-phase4b-payments.md`
- devops: `handoffs/2026-12-19-backend-to-devops-phase4b-payments.md`
- frontend: `handoffs/2026-12-19-backend-to-frontend-phase4b-payments.md`

## Open owner decisions (doc section 13)
| # | Question | Default until decided |
|---|---|---|
| D1 | Cash recording by a CITY_MANAGER | ADMIN only |
| D2 | When a chargeback counts as money gone | When the dispute is lost; open disputes are flagged |
| D3 | Does a refunded PAID job go back to DONE | No; reconciliation flags it |
| D4 | Partial card links | No |
| D5 | Manual overpayment | Refused |
| D6 | Reconcile against Stripe payouts | Not in 4b |
| D7 | Surcharges and tips | None |
| D8 | Card deposits at quote acceptance | Not in 4b |

## Risks
- **The design depends on db accepting option C.** If db or security prefer option A, the webhook service changes, but the pure functions do not.
- **Stripe's minimum charge for PHP is not checked here.** A tiny amount due may be refused by Stripe and surface as 503 `payments_unavailable`. To be checked in the API PR.
- **Asynchronous payment methods are out of scope.** The link is card only. Their events are handled, but they are not exercised end to end.
