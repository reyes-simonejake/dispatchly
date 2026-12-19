# backend -> security: review the 4b payment design before the endpoints are written
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4b-payments-contract` (contract + pure logic + design, no endpoint yet). **Read:** `docs/PAYMENTS.md`, `packages/shared/src/payments.ts`.

Your 4a review section 4 is addressed point by point: raw body + constructEvent + tolerance (§2 steps 1-4), webhook_events first in the same transaction (§2 step 6), server-side amounts (`paymentLinkPlan`, `app_open_card_payment`, and `PAYMENT_SUCCEEDED` carries no amount), company from the stored payment (§4), no `asSystemInCurrentTransaction` and no `runAsSystem` in the webhook (§4 option C), refunds under lock with Idempotency-Key on our route and on Stripe (§7), SEC-42 follow-up still open with db (§9.8), rate and size limit plus id-and-type-only logging (§2 step 3, §12).

Please review in particular:
1. **Option C vs A** (§4): two definer functions around the TypeScript decision, refusing any user context. Is "no user context" a strong enough gate for `app_payment_event_begin`, given any code path in the API without a user context could call it? (Today: queue workers use `runAsSystem`, which sets a SYSTEM context, so they would be refused too.)
2. **The refund hint** (§4, §7): metadata `dispatchly_refund_id` is used only to find a PENDING refund with no provider ref, on the same payment, with the same amount. Can a tampered refund event (it is signed, so only Stripe or someone with the endpoint secret) misuse it?
3. **Response codes** (§2.1): 200 for livemode, unknown target and business mismatches; 400 for a signed but malformed event; 503 for DB trouble. Any case where an attacker learns something from the difference? (Signature failures are checked first and look the same.)
4. **Header parsing** (`parseStripeSignatureHeader`): v0 ignored (downgrade), duplicate `t` refused, 4 KiB cap, tolerance 0 impossible.
5. **Global uniqueness of provider ids** across companies (§9.2): any tenant-isolation concern?
6. **Logging** (§12) and the Checkout Session payload (§6: invoice number only, no customer data sent to Stripe).
7. **Boot gate** `stripeConfigProblems`: `rk_test_` restricted keys accepted; live-shaped keys refuse boot.

Owner decisions D1-D8 in §13 that touch security: D1 (manager cash), D2 (chargeback timing).
