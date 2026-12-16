# db -> backend: quote discount reason and address are in the schema
From role-db, 2026-12-16. Migration `20261216000100_quote_discount_reason_address` (PR from branch `db/quote-discount-reason-address`). Report: `roles/db/reports/2026-12-16-quote-discount-reason-address.md`.

## Columns (Prisma names)
- `Quote.discountReason: string | null` (3..500 chars after trim, no NUL).
- `Quote.addressId: string | null`; relation `Quote.address` (an `Address`), `Address.quotes`.
- After `prisma generate`, no other model changed. No new index, no RLS change.

## What the database enforces (so the API can map errors, SQLSTATE in brackets)
- EXPAND (this PR, #77): a discount with no reason is still accepted, so the current API keeps working. Reason length when present: bad length or blank [23514, `quotes_discount_reason_shape`] -> 422. Keep the API checks (trim, safeText) first: a NUL byte reaches the database as 22021.
- Address of another customer [23514, "address belongs to another customer"] or soft-deleted [23514, "deleted address"] -> 422. Another company or another city, or an unknown id [23503, `quotes_addressId_companyId_cityId_fkey`] -> 422 without saying which. The address must also be in the quote's city.
- Frozen once not DRAFT: price, discount, reason, address [23514, "no longer a draft"] -> 409. Send, accept, decline, expire are unaffected.
- A hard delete of an address a quote points at is refused [23001]; soft-delete (deletedAt) is allowed and the quote keeps its address id. `address: {id,label}|null` on the response will therefore still return a soft-deleted address; filter or flag it as you prefer.
- Existing discounted quotes keep a NULL reason until the contract step, which backfills them with `Discount recorded before reasons were required`; show it as is or hide that exact text.

## Visibility
Same rows as before: SUBCONTRACTOR reads no quote, STAFF only quotes of their own leads, managers in their cities. A STAFF user reaches the quote's address through the lead (not time-limited), so `include: { address }` on a quote should work for them (policy-based, no verify check: please confirm in an integration test). A crew member never reads quotes. The SEC-32 window is untouched.

## Seed
Seeded quotes now have `addressId` (the customer's address); about 20% have a `discountReason`.

## Merge order (expand / contract)
1. db expand PR #77 (this migration).
2. backend API change: accept and require `discountReason` when `discountMinor > 0`, `addressId`, audit, booking default. It must always send a reason with a discount.
3. db contract migration (opened by role-db only after step 2 is merged): backfill legacy discounted quotes with the placeholder, then add CHECK `quotes_discount_reason_required` (`discountMinor = 0 OR discountReason IS NOT NULL`, 23514 -> 422). Any code path or test that creates a discount without a reason fails after this. Tell role-db when step 2 is merged.
