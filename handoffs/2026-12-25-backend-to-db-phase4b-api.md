# backend → db
**Task:** Add a no-context function that lists card links past their expiry.
**Why:** Without it the sweeper cannot recover a link whose Stripe webhook never arrived (`docs/PAYMENTS.md` section 6, step 5).
**Exact change needed:** `app_card_links_past_expiry(p_now timestamptz, p_limit integer) RETURNS TABLE ("paymentId" uuid, "sessionId" text)`: PENDING CARD payments with a `providerRef` and `providerExpiresAt` more than 5 minutes before `p_now` (clamped to `now()`), oldest first. Same gate and grants as `app_refunds_unresolved`.
**Acceptance:** the sweeper picks it up by itself (it checks `to_regprocedure`); `expiredLinksChecked` is above 0 for such a link.
