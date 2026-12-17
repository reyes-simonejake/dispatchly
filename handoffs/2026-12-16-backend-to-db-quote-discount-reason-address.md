# backend -> db: two optional columns on `quotes` (discount reason, service address)
From role-backend, 2026-12-16. Blocks backend PR 2 (the API change); the PR that is open now needs nothing from you.

Frontend asked for these (PR #73). Neither exists in `prisma/schema.prisma` today (`Quote` has `discountMinor` but no reason, and no address). Please add one migration with:

1. `discountReason String?` (text). CHECK: `"discountReason" IS NULL OR char_length("discountReason") BETWEEN 3 AND 500`. CHECK that a NEW discount has a reason: `"discountMinor" = 0 OR "discountReason" IS NOT NULL`, added `NOT VALID` so existing seed quotes with a discount and no reason keep working (your call how to treat them). The API trims, refuses NUL (safeText) and requires the reason when `discountMinor > 0`.
2. `addressId String? @db.Uuid`: the service location chosen at quote time. It must be a live address of the quote's own customer and company. A composite FK `(addressId, companyId) -> addresses (id, companyId)` does not stop an address of ANOTHER customer, so please add a unique `(id, companyId, customerId)` on `addresses` and FK `(addressId, companyId, customerId)`, or a trigger, whichever you prefer. `ON DELETE SET NULL (addressId)` (or RESTRICT) is fine; the API treats null as "not chosen yet". No index needed.
3. Both are frozen once the quote leaves DRAFT, like the price (extend the existing quote freeze trigger). Accepting, declining and expiry must still work.
4. Nothing new for RLS: quotes are already closed to crew; the two columns are staff-only and never go on the public quote page.

When it lands, backend adds: `discountReason` and `addressId` on `CreateQuoteInput` (additive, optional), `discountReason` and `address: {id,label}|null` on `Quote` (additive), the 422/403 rules, audit of both, and the booking default (`POST /bookings` without `addressId`/`address` uses the quote's address). Tell me the migration name and I will open that PR.
