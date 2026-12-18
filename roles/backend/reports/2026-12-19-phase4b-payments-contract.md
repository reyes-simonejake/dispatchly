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

## Amendment after the security review (same day)

**Review:** `roles/security/reports/2026-12-19-phase4b-payments-design-review.md` (PR #101). The verdict was MERGE AFTER FIXES, with no Critical or High findings.

I merged origin/main into this branch (normal merge, no force-push). The `payments.ts` contract is unchanged, so no response shape changed.

### Design changes
These are design text in `docs/PAYMENTS.md` and `handoffs/2026-12-19-backend-to-db-phase4b-payments.md`.

- **SEC-43 (Medium): idempotency replay is now bound to the route, the target and the caller.**
  - The request hash covers the method, the route template, the path id and the canonical body.
  - Each row stores `createdById`.
  - The company, role and city checks on the named target run **before** the key lookup.
  - The lookup is filtered by company and caller.
  - A replay is returned only when the hash and the target both match; otherwise it is 422.
  - Keys are unique per `(companyId, createdById, idempotencyKey)` on payments and refunds.
  - This applies to pay links, manual payments and refunds.
- **SEC-44 (Medium): the database now checks the event facts itself.**
  - `begin` takes the normalized event facts. It stores them on the `webhook_events` row, together with the locked ids and `txid_current()`. The GUC is gone.
  - `apply` reads that row (same txid, not yet processed) and re-checks every decision against the stored facts. The full table is in §4.
    - Example: `PAYMENT_SUCCEEDED` is accepted only for CHECKOUT_PAID, with a PENDING card payment, the same amount, PHP, and the same intent.
    - Any disagreement raises 42501, which becomes 500, which gets logged.
  - INSERT and UPDATE on `webhook_events` are revoked from `dispatchly_app`.
  - "Why this is safe" is rewritten.
- **SEC-45 (Low): the sweeper never runs as SYSTEM.**
  - "No user context" is now documented as a correctness gate, not a security boundary.
  - The sweeper runs in no-context transactions through the shared `PaymentEventService`.
  - A new function, `app_sweep_card_payments(now)`, needs no ids.
  - The sweeper keeps only `events.list` results that match the session and are not livemode.
- **SEC-46 (Low): lookups are pinned.**
  - The refund lookup is pinned to the locked payment, and the kind must match the ref prefix.
  - The payment lookup filters `method = 'CARD' AND kind = 'PAYMENT'`.
  - A new `payments.reference` column holds manual bank references. They never go into `providerRef`.
  - New prefix CHECKs.
  - Amount and currency are frozen once `providerRef` is set.
- **SEC-47 (Low): the front door order is fixed.** The rate limiter, then `express.raw`, are mounted on the one route before `setup-app.ts:22`. A 40 KB event test is added to the checklist.
- **SEC-48 (Low): audit rows are specified** for pay link created, reused and cancelled; manual payment; refund requested and refused; and anomaly resolved.

### Also from the review answers
- A unique violation inside `apply` becomes NOOP plus a DUPLICATE anomaly, and returns 200.
- Never log `err.body`, `StripeError.raw` or the signature header.
- `PAYMENT_RETURN_URL` is validated at boot: https only (http allowed for localhost), no userinfo, query or fragment, and never built from the request. It points at a public thank-you page.
- The refund `re_` id is stored with a compare-and-set.
- A Stripe timeout leaves the refund PENDING and returns 202. Only an explicit refusal sets FAILED.
- Checkout is created without promotion codes, adaptive pricing, automatic tax, adjustable quantity or `customer_email`.
- The design doc has a new §14 with the 12-item DB and 12-item API acceptance checklists. The QA handoff gains cases 17 to 25.

### Secret scan (CI gitleaks, rule `stripe-access-token`)
- **Problem:** the `stripeConfigProblems` tests contained literal key-shaped fixtures.
- **Fix:** they are now built at run time, with `[prefix, mode, "x".repeat(24)].join("_")`. I also added a test that a trailing newline is refused.
- **Other files:** I checked the docs, handoffs and this report for key-shaped examples. They now use only bare prefixes or `<redacted>` placeholders.
- **`.gitleaksignore`:** not touched.
- **Scan results** (`docker run zricethezav/gitleaks:latest detect --no-git`):
  - Whole worktree: no leaks found.
  - `packages/shared/src`, `docs` and `handoffs` scanned on their own, so the root `.gitleaksignore` does not apply: no leaks found in each.
  - Control: the previous `payments.test.ts` (from HEAD before this fix) scanned alone shows **3 leaks**, so the scanner does catch the old fixtures.
- **History:** the old literals remain in an earlier commit on this branch. History was not rewritten; the coordinator will squash-merge.

### Verified after the amendment
- `pnpm test`: shared 234 passed, api 551 passed, web 74 passed (74 after merging main).
- `pnpm typecheck`: clean.
- `pnpm lint`: 0 errors. The warnings are in files this PR does not touch.
