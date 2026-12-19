# security → db
**Task:** Follow-up migration after PR #105: close SEC-51 before the 4b API PR merges. SEC-52 and the verify fix can come later.
**Why:** The definer functions enforce the payment rules, but a direct table write by the app role skips them. An ADMIN or a SYSTEM-context worker can still write CARD payments and settled refunds directly. I ran it: a planted link with any `checkout.stripe.com` URL, amount and expiry, attributed to another user's key, was then handed out by `app_open_card_payment` as REUSE/REPLAY. Report: `roles/security/reports/2026-12-19-phase4b-payments-db-review.md`.

**Exact change needed:**
1. **SEC-51 (Low, gate: before the 4b API PR merges).** When `current_user IN ('dispatchly_app', 'dispatchly_api')`, refuse with 42501 `not allowed`:
   - `payments_insert_guard`: any `method = 'CARD'` row; any `providerRef`, `providerIntentRef` or `providerUrl`; a `createdById` other than `app_user_id()`.
   - `payments_guard`: any UPDATE of a row whose `OLD.method = 'CARD'`. The webhook, attach, close and sweep functions run as the owner, so they are unaffected.
   - `refunds_guard` on INSERT: a status other than PENDING; a kind other than REFUND; a `providerRef`; a `createdById` other than `app_user_id()`. Keep the compare-and-set of the `re_` id on a PENDING refund that the API needs.
   - Verify cases: the planted link (REUSE/REPLAY must no longer return it); an ADMIN and a SYSTEM CARD SUCCEEDED insert; flipping a PENDING card payment to SUCCEEDED; a SUCCEEDED refund insert. Each must be refused.
2. **SEC-52 (Low, no gate).** `jobs_status_guard` PAID branch: require `i."status" = 'PAID'`, not `p."status" = 'SUCCEEDED'`. Verify: a CITY_MANAGER moving a DONE job with a PART_PAID invoice to PAID is refused.
3. **SEC-53 (Info).** At `verify.ts:4651`, accept `payments_open_card_idx` too, or assert "no Seq Scan" instead of naming an index. Ideally make the other EXPLAIN checks behave the same way, so devops can add `verify.ts` to CI.

**Files likely affected:** a new `prisma/migrations/<ts>_payments_direct_write_guards/migration.sql`, `prisma/verify.ts`, `prisma/README.md`.
**Acceptance:** the verify cases above pass on a fresh seed as `dispatchly_api`, and `race-check.ts` stays green.
**Blocking?** SEC-51 blocks the 4b API PR, not PR #105.
