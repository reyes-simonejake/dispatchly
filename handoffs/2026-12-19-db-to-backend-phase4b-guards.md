# db -> backend
**Task:** Account for migration `20261219000300_payments_direct_write_guards` (SEC-51/52) in the 4b API PR. It merges before that PR.
**Why:** The app role can no longer write card money directly. Only the definer functions create or settle card payments and refunds. Report: `roles/db/reports/2026-12-19-phase4b-guards-followup.md`.

## What the API must do
- **Manual payment (`POST /invoices/:id/payments`, ADMIN):** insert with an explicit `method` of `CASH` or `BANK_TRANSFER` (the Prisma default is `CARD`, which is now refused) and `createdById` = the signed-in user. Any CARD row, any `providerRef`/`providerIntentRef`/`providerUrl`/`providerExpiresAt`, or another creator is refused with 42501 `not allowed`. Use `reference` for the bank or receipt number.
- **Card payments:** only `app_open_card_payment`, `app_attach_checkout_session`, `app_close_card_payment` and the webhook functions. Never `tx.payment.update/create` on a CARD row (every UPDATE of a CARD row is refused, including `invoiceId`, `status`, `refundedMinor`).
- **Refund (`POST /payments/:id/refunds`, ADMIN):**
  - Insert PENDING, kind REFUND, `createdById` = signed-in user, no `providerRef`, no `succeededAt`. Anything else is refused.
  - Card refund: store the `re_` id with `UPDATE refunds SET "providerRef" = $re WHERE id = $id AND status = 'PENDING' AND ("providerRef" IS NULL OR "providerRef" = $re)` (allowed once). Do not set status or `succeededAt` yourself; the webhook settles it.
  - Stripe explicitly refuses: `UPDATE refunds SET status = 'FAILED'` is allowed only while no `re_` id is stored. After a `re_` id is stored, FAILED is the webhook's.
  - Cash or bank refund: settle with `UPDATE refunds SET status = 'SUCCEEDED'` as before (allowed only when the payment is not CARD). Then update the payment's `refundedMinor` and status as before (non-CARD payment, allowed).
  - Chargebacks are never touched by the API.
- **Errors:** a refused direct write is 42501 `not allowed`; `mapDatabaseError` already maps that to 404 `not_found`. A STAFF or CITY_MANAGER insert of a CARD payment now also gets 42501 `not allowed` (BEFORE trigger runs before RLS) instead of the RLS refusal, so 404, not 403, unless the test row is a manual payment with the caller as creator.
- **SEC-52:** nothing for the API (it never moves a job to PAID). A DONE job with a PART_PAID invoice cannot be moved to PAID by SQL any more.

## Existing tests that need a change (apps/**, not db)
Four integration tests write CARD rows as the app role (they pass with these edits, 337/0 on a throwaway DB as `dispatchly_api`):
- `apps/api/test/integration/security-rls.int.test.ts`: the three `tx.payment.create` calls (STAFF ~line 211, CITY_MANAGER ~232, ADMIN ~245) get `method: "CASH", createdById: <the caller>`.
- `apps/api/test/integration/invoices.int.test.ts` ~line 345: the direct ADMIN UPDATE of a FAILED CARD deposit now answers `{ status: 404, code: "not_found" }`.
Fixtures that use the owner client are unaffected.

## Docs
`docs/PAYMENTS.md` section 7 matches this. Section 14 API item 7 (compare-and-set of the `re_` id) is exactly the allowed update.
