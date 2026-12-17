# backend -> frontend: quote discount reason and address picker
**From:** role-backend, 2026-12-17. Branch `backend/quote-discount-reason-api`. Report: `roles/backend/reports/2026-12-17-quote-discount-reason-address-api.md`. I did not touch `apps/web`.

**Urgent (real-API mode breaks without it):** `components/quotes/quote-sheet.tsx` validates a reason but does not send it. Add `discountReason: v.discountReason` to the `CreateQuoteInput` it builds when the discount is above 0 (and leave it out at 0: a reason without a discount is 422). Align the form rule with the contract: 3 to 500 characters (today the form says max 300 and no minimum). The shared `DiscountReason` schema and `discountReasonProblem(discountMinor, reason)` do the same check client-side.

**Contract (`@dispatchly/shared`):**
- `CreateQuoteInput.discountReason?`, `CreateQuoteInput.addressId?`; new `UpdateQuoteInput` for `PATCH /quotes/:id` (draft edits; `null` clears reason/address; discount 0 clears the reason).
- `Quote.discountReason: string | null`, `Quote.addressId: Uuid | null` (typed optional; the API always sends them). Show the reason on the quote summary for staff; never on the public page (it is not in `PublicQuote`). `LEGACY_DISCOUNT_REASON` is what older discounted quotes will read after the db contract step: show it as is or hide that exact text.
- `CreateBookingInput`: `addressId` and `address` are now both optional (at most one). With neither, the API uses the quote's address.

**UI asks:**
1. Quote sheet: a "Why the discount?" field, shown and required when the discount is above 0. Map 422 `discount_reason_required` / `discount_reason_without_discount` and 400 field `discountReason` to that field.
2. Quote sheet: an address picker for managers only (ADMIN, CITY_MANAGER), filled from `GET /customers/:id/addresses`; optional. Hide it for STAFF (the route is 403 for them, SEC-39, and the API refuses `addressId` from STAFF with 403 `quote_address_needs_manager`). Map 422 `address_not_found` to the picker ("That address is not one of this customer's saved addresses.").
3. Booking sheet: preselect the quote's `addressId` when present; the manager may change it. You may now send neither field when keeping the quote's address. 422 `address_required` means pick or type one.
4. Editing a draft (optional, new endpoint): `PATCH /quotes/:id`; a sent quote answers 409 `quote_frozen` ("A sent quote cannot be edited. Write a new quote.").
5. Mock (`mocks/phase3.ts`): mirror the codes above.
