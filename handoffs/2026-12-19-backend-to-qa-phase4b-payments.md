# backend -> qa: Phase 4b payments: replay, idempotency and tamper cases
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4b-payments-contract`. Pure rules land now (unit tests in `packages/shared/src/payments.test.ts`, 69 cases); endpoints land in the 4b API PR. **Read:** `docs/PAYMENTS.md` (§2.1 status table, §5 state machine, §10 how to test without Stripe).

## Now (unit level, already covered; review and extend)
- `decidePaymentEvent`: every event x stored state (24 events x 53 stored states) is answered, only legal moves, deterministic; replaying any event on the state it produced is a NOOP; refund events in either order end in the same place.
- `normalizeStripeEvent`: drops customer email/name/phone and metadata; livemode, unhandled, not ours, malformed.
- `parseStripeSignatureHeader` / `checkSignatureTimestamp`: v0-only, duplicate t, 300 vs 301 s, future, tolerance 0 refused.
- `reconcile`: one case per mismatch kind, MATCHED for the demo story, never throws on garbage.

## For the 4b API PR (integration, no network, no secrets: fake signer + FakePaymentProvider)
Webhook:
1. Same signed event posted twice -> both 200, one change, one webhook_events row (SPEC rule 8, Phase 4 exit checklist).
2. Same event id, re-signed with a new timestamp (Stripe retry) -> 200 no change.
3. Two concurrent posts of the same event -> exactly one applies.
4. Body changed by one byte after signing -> 400 `webhook_signature_invalid`, nothing written.
5. Wrong secret; missing header; `v0` only; timestamp 301 s old; timestamp 301 s ahead -> 400.
6. `livemode: true` correctly signed -> 200, nothing written.
7. Amount tampering: session `amount_total` != stored payment -> payment FAILED `amount_mismatch`, invoice unchanged, anomaly AMOUNT_MISMATCH; currency `usd` -> CURRENCY_MISMATCH.
8. Metadata tampering: `metadata.invoiceId` / `amountMinor` pointing at another invoice or company -> ignored (lookup is by session id only).
9. Out of order: expired after completed; refund succeeded before created; dispute closed before created.
10. Unknown session id -> 200, nothing but webhook_events.
11. Body > 256 KB -> 413. DB down -> 503 and the event is processed on retry.
12. Logs: no body, signature, email or URL in any log line (capture the logger).
Money routes:
13. Pay link: body `{ "amountMinor": 1 }` -> 400; two calls with the same Idempotency-Key -> same link; no key -> 428; same key other body -> 422; STAFF/SUBCONTRACTOR 403; other city's manager 404; DRAFT/VOID/PAID -> 409 `invoice_not_payable`.
14. Manual payment while a link is open -> 409 `invoice_has_pending_payment`; above balance -> 422; future `receivedAt` -> 422; CITY_MANAGER -> 403 (until D1).
15. Refund twice with the same key -> one refund; above refundable (counting a pending one) -> 422; on a PENDING payment -> 409.
16. Job turns PAID only when the invoice is PAID (rule 3); a part payment leaves it DONE.
E2E (demo story step 7): pay link -> fake checkout completed webhook -> invoice PAID, job PAID, reconciliation row MATCHED.
