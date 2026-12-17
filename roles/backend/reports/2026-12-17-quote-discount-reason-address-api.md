# Backend report: quote discount reason and service address (API half)
Branch `backend/quote-discount-reason-api`, on top of db expand migration `20261216000100_quote_discount_reason_address` (#77, merged). Expand/contract step 2 of 3: the db contract migration may be opened only after this PR merges (`handoffs/2026-12-17-backend-to-db-quote-discount-reason-contract.md`).

## Contract (`packages/shared`, all additive except one booking rule that now accepts MORE)
- `CreateQuoteInput`: `discountReason?` (`DiscountReason`: safeText, trimmed, 3 to 500 chars) and `addressId?` (Uuid).
- New `UpdateQuoteInput` for `PATCH /quotes/:id`: `lines?`, `discountMinor?`, `discountReason?: string | null`, `addressId?: Uuid | null`; strict; at least one field.
- `Quote` (response): `discountReason: string | null` and `addressId: Uuid | null`, typed optional so web mocks compile; the API always sends both. `PublicQuote` unchanged (neither field; a shared test pins it).
- New exports: `discountReasonProblem(discountMinor, reason)` (pure, so the UI can run the same check), `QUOTE_DISCOUNT_REASON_MIN/MAX`, `LEGACY_DISCOUNT_REASON` (the text the contract backfill will write).
- `CreateBookingInput`: was "exactly one of `addressId` / `address`", now "at most one". With neither, the quote's address is used.

## Endpoints
- `POST /quotes` (changed): a discount needs a reason (422 `discount_reason_required`); a reason without a discount is 422 `discount_reason_without_discount`. Shape errors (too short, blank, over 500, NUL) are 400 `validation_failed` from the schema. `addressId` must be a live saved address of the customer in the quote's city; unknown, deleted, another customer's, another city's and another company's all give the same 422 `address_not_found` with the same words (no existence leak; read under the caller's RLS). STAFF: discount or custom line still 403 `quote_needs_manager` (checked first); an address is 403 `quote_address_needs_manager` (SEC-39: STAFF cannot list saved addresses, so a STAFF quote carries none). Audit CREATE now records `discountMinor`, `discountReason`, `addressId`.
- `PATCH /quotes/:id` (NEW): edits a DRAFT. Totals recomputed by the server (new lines take today's list price; unsent lines keep their snapshot). Setting the discount to 0 drops the reason by itself; `null` clears reason or address. Same role rules as create; STAFF only on their own leads (RLS, other staff 404). Not a DRAFT: 409 `quote_frozen` (checked in the service, and `updateMany ... status = DRAFT` plus the db freeze cover a race). Audit UPDATE with before/after of total, line count, discount, reason, address.
- `POST /bookings` (changed): with neither `addressId` nor `address`, uses the quote's address. The manager may still send another saved one or a new one. No address anywhere, or the quote's address deleted since: 422 `address_required`.
- `GET /quotes`, `GET /quotes/:id`, `POST /quotes/:id/send`: response gains the two fields. Only the address id is returned, never notes or contact (a test proves STAFF reading a manager's quote sees no access notes).

## Database errors (`apps/api/src/common/db-errors.ts`)
- 23514 trigger "address belongs to another customer" / "cannot use a deleted address": 422 `address_not_found`.
- 23514 CHECK `quotes_discount_reason_shape`: 422 `discount_reason_invalid`; `quotes_discount_reason_required` (contract step): 422 `discount_reason_required`.
- 23514 "no longer a draft": 409 `quote_frozen` (existing rule, matches the new message).
- 23503 on `quotes_addressId_companyId_cityId_fkey`: 422 `address_not_found`; other FKs unchanged.
- 23001 (restrict): 409 `still_in_use` (was a 500). Found on Postgres 16: Prisma reports a RESTRICT on deleting the parent as the SAME P2003 as a bad reference, with the parent's `modelName`; the mapper tells them apart by model name.
- No raw database text reaches the response.

## Tests
- Shared: 108 pass (reason shape, trim, NUL, pairing rule, update input, booking "at most one", public quote has neither field).
- API unit: 47 files pass (policy: `quoteNeedsManager` on partial input, `quoteAddressNeedsManager`, `nextDiscountReason`; mapper; every new db-error mapping).
- Integration on throwaway **Postgres 16 + Redis 7** (docker, free ports 55441/56391, migrations applied, API under test on the `dispatchly_api` login like CI, containers stopped after): **22 files, 275 pass, 1 expected fail, 1 todo**. New file `apps/api/test/integration/quote-discount-address.int.test.ts` (24 tests): reason pairing both ways, length and blank 400, NUL 400 and nothing stored, STAFF discount 403, public page shows neither, every foreign address the same 422 (including cross-city by manager B and cross-company), STAFF address 403 and no notes leak, PATCH set/clear/recompute/audit, STAFF PATCH limits, frozen SENT/ACCEPTED/DECLINED 409 with the row unchanged, the real Postgres errors (trigger, FK, CHECK, freeze, restrict) through `mapDatabaseError`, booking default/override/new address/`address_required`/both sent 400.
- Existing test changed: `phase3.int.test.ts` "staff may not discount...; managers may" now sends a reason with the manager's discount.
- `turbo lint typecheck test` across all 5 packages: green (web typecheck included).

## Known breakage for others (merge together or right after)
- **Web real-API mode:** `apps/web/src/components/quotes/quote-sheet.tsx` collects a discount reason but does not send it, so a discounted quote from the real API now gets 422 `discount_reason_required`. One-line fix in the frontend (handoff). Mock mode unaffected.
- **e2e real:** `e2e/real/quotes.spec.ts` "a manager's quote ... and a discount" sends no reason and will get 422. QA handoff.

## Security self-check (owasp)
Access: role guard + RLS unchanged; PATCH looks the quote up under RLS (other city/staff 404). Address checks run under the caller's RLS and answer one 422 for every case. STAFF cannot set an address (may clear one, which reveals nothing). Input: Zod strict, NUL refused. Logging: nothing new logged; the reason is free staff text and goes to `audit_logs` only (task asked for it).

## Run it
`pnpm --filter @dispatchly/api test`; integration: Postgres 16 + Redis 7, `pnpm db:migrate:deploy`, then `DATABASE_URL=... API_DATABASE_URL=... REDIS_URL=... pnpm --filter @dispatchly/api test:integration` (same as CI).
