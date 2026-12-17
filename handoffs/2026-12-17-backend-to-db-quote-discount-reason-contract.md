# backend -> db: quote discount reason, CONTRACT step
**From:** role-backend, 2026-12-17. **WAIT: open this only after PR `backend/quote-discount-reason-api` is merged to main.** Before that, the deployed API can still write a discount without a reason only through old clients; after it, every API path sends a reason with a discount.

Follows `roles/db/reports/2026-12-16-quote-discount-reason-address.md` (expand #77). Please add one new migration (with a DOWN block):
1. Backfill legacy rows: `UPDATE "quotes" SET "discountReason" = 'Discount recorded before reasons were required' WHERE "discountMinor" > 0 AND "discountReason" IS NULL;` The text must match `LEGACY_DISCOUNT_REASON` in `packages/shared/src/quotes.ts`. `quotes_guard` freezes the reason after DRAFT, so `ALTER TABLE "quotes" DISABLE TRIGGER quotes_guard` just before the UPDATE and `ENABLE TRIGGER quotes_guard` right after, in the same migration transaction.
2. `ALTER TABLE "quotes" ADD CONSTRAINT quotes_discount_reason_required CHECK ("discountMinor" = 0 OR "discountReason" IS NOT NULL);` fully validated (not NOT VALID, see your report).
3. The 3 to 500 character CHECK (`quotes_discount_reason_shape`) is already in place from expand; the API trims and refuses NUL first.
4. verify: discount without a reason refused on insert and on draft update; dropping the reason of a discounted draft refused; no seeded row carries the placeholder.

**API is ready for it:** `mapDatabaseError` already maps CHECK `quotes_discount_reason_required` to 422 `discount_reason_required`, and the API refuses the same case earlier with the same code. The API integration tests create every discount with a reason, so they stay green after the contract step.
