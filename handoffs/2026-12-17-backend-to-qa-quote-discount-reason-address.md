# backend -> qa: quote discount reason and quote address
**From:** role-backend, 2026-12-17. Branch `backend/quote-discount-reason-api`. Report: `roles/backend/reports/2026-12-17-quote-discount-reason-address-api.md`.
**API tests done:** `apps/api/test/integration/quote-discount-address.int.test.ts` (24 tests, Postgres 16). Please review it and the one edit in `phase3.int.test.ts` (the manager discount now sends a reason).

**Breaks today:** `e2e/real/quotes.spec.ts` "a manager's quote from price-list items and a discount..." sends `discountMinor` with no reason: it now gets 422 `discount_reason_required`. Add `discountReason` (3 to 500 chars).

**Please add e2e, real API (`e2e/real`):**
1. Manager quote with a discount and a reason: 201, `discountReason` returned, public page does not show it.
2. Discount without a reason: 422 `discount_reason_required`. Reason without a discount: 422 `discount_reason_without_discount`. Reason of 2 chars or with a NUL: 400.
3. Manager quote with `addressId` of the customer: 201, `addressId` returned. Address of another customer / another city: 422 `address_not_found` with the same detail.
4. STAFF quote with `addressId`: 403 `quote_address_needs_manager`; STAFF quote with a discount: still 403 `quote_needs_manager`.
5. `PATCH /quotes/:id` on a DRAFT changes discount, reason, address; on a SENT quote: 409 `quote_frozen`.
6. Book the accepted quote WITHOUT `addressId`/`address`: the job is at the quote's address. With another saved address: that one wins. Quote with no address and none sent: 422 `address_required`.

**Please add e2e, mock (`e2e/tests`), once frontend ships the fields:** the quote sheet refuses a discount without a reason (inline message), the address picker is shown to managers only, and the booking sheet preselects the quote's address. Mock must give the same codes as above.
