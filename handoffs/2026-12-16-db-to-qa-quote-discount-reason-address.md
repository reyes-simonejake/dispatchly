# db -> qa: what to test for quote discount reason and address
From role-db, 2026-12-16. Migration `20261216000100_quote_discount_reason_address`; API and UI follow in backend/frontend PRs.

Database level (already covered by `prisma/verify.ts`, 7 checks): a discount without a reason is still accepted until the contract migration (see the backend handoff for the order); reason 2 and 501 chars refused, 3 and 500 accepted; blank refused; another customer's, another city's, unknown and soft-deleted address refused; price/discount/reason/address frozen after SENT and ACCEPTED while send/accept/decline/expire work; STAFF sees only own-lead quotes, SUBCONTRACTOR none.

For API/E2E once backend lands: boundary lengths 3 and 500 through the API; reason with spaces only; a reason sent without a discount; address of another customer's record (expect 422, same body whether the id exists or not); editing a sent quote's reason or address (expect 409); accepting a legacy discounted quote (reason `Discount recorded before reasons were required`) must still work; booking from a quote without `addressId` uses the quote's address; public quote page never shows reason or address; STAFF of another lead gets 404/empty on the quote.
Seed: re-seed before E2E (`pnpm --filter @dispatchly/db reseed`); seeded quotes now have addresses and about 20% have reasons.
