# DB report: quote discount reason and service address
Branch `db/quote-discount-reason-address`, migration `20261216000100_quote_discount_reason_address` (new, DOWN block, no applied migration edited). Verify: **137/137 on PGlite** (fresh migrate + reseed + verify; 7 new checks). Not run on Postgres 16: the Docker daemon is not running here.

## Schema changes
- `quotes."discountReason" TEXT NULL`, `quotes."addressId" UUID NULL`. Prisma: `Quote.discountReason`, `Quote.addressId`, relation `Quote.address` (and `Address.quotes`).
- CHECK `quotes_discount_reason_shape`: reason is NULL or has 3 to 500 characters, and at least 3 after trimming spaces (a blank reason is refused).
- CHECK `quotes_discount_reason_required`: `discountMinor = 0 OR discountReason IS NOT NULL`. A reason without a discount is allowed.
- NUL: PostgreSQL cannot store a NUL byte in `text` at all (22021), so there is no CHECK for it; the API's safeText must refuse it first. Verify proves it cannot be stored.
- FK `quotes_addressId_companyId_cityId_fkey` `(addressId, companyId, cityId) -> addresses(id, companyId, cityId)` (unique key already existed, no new index). Another company or another city is refused (23503). ON DELETE RESTRICT and ON UPDATE RESTRICT (CASCADE would rewrite `quotes.cityId` of frozen quotes when an address moved city).
- Trigger `quotes_address_guard` (BEFORE INSERT OR UPDATE OF addressId, SECURITY DEFINER, search_path pinned, no PUBLIC execute): when an address is set or changed it must belong to the quote's own customer and not be soft-deleted. A quote keeps working if its address is soft-deleted later.
- Two deferred constraint triggers `quotes_address_customer_check` (on `quotes` and `addresses`, fired when `customerId` changes): at COMMIT no quote may point at another customer's address. This is why the customer merge (two UPDATE statements) still works. A composite FK on customerId was rejected because it would break the merge halfway.
- `quotes_guard()` replaced: `discountReason` and `addressId` join the frozen tuple (price, discount, tax, total, lines, currency, city, token). Same 23514 error as the price freeze; message now reads "no longer a draft: its price, discount reason, address, city and token are frozen". Send, accept, decline, expire do not touch them and still work (verified).
- Indexes added: none (addressId is read with its quote; parent keys exist).
- Seed: discounted quotes (about 20%) get one of four plain reasons by quote number (no extra random draws, so the rest of the seed is unchanged); every seeded quote points at its customer's address.

## Existing rows (decision)
Backfill, not NOT VALID. Legacy rows with `discountMinor > 0` and no reason get the placeholder `Discount recorded before reasons were required` (46 chars), and both CHECKs are added fully validated. Why: PostgreSQL checks a NOT VALID CHECK on every UPDATE of the row, so an old discounted quote could not even be accepted or expired afterwards. The backfill runs before `quotes_guard` is extended, so sent quotes can be updated; it changes no price, status or `updatedAt`. The seed no longer produces any (verify asserts zero).

## RLS and SEC-32
Unchanged: policies are per row. SUBCONTRACTOR has no quotes policy (reads 0 rows or is denied; writes nothing), STAFF sees only quotes of own leads (SEC-17), a city manager sees their cities, another city's manager nothing: all verified on the new columns. The SEC-32 window policies were not touched; verify re-checks that a crew member with no current job at an address still reads 0 rows of it even when a quote points there. The guard reads `addresses` as owner only to answer yes/no and returns no address data.

## Errors for the API (SQLSTATE)
| Case | SQLSTATE | Message contains | Suggested HTTP |
|---|---|---|---|
| discount > 0 with no reason | 23514 | `quotes_discount_reason_required` | 422 |
| reason shorter than 3 / blank / longer than 500 | 23514 | `quotes_discount_reason_shape` | 422 |
| NUL in reason | 22021 | invalid byte sequence | 422 (refuse earlier in safeText) |
| address of another customer | 23514 | `address belongs to another customer` | 422 |
| address soft-deleted | 23514 | `deleted address` | 422 |
| address of another company or city, or unknown id | 23503 | `quotes_addressId_companyId_cityId_fkey` | 422 (404 style: do not tell which) |
| edit price/discount/reason/address after DRAFT | 23514 | `no longer a draft` / `frozen` | 409 |
| hard delete of an address a quote uses | 23001 | `quotes_addressId_companyId_cityId_fkey` | 409 |

## Verify (7 new checks, PGlite)
Reason: refused without / 2 chars / blank / 501; accepted at 3 and 500; draft edit add/drop; NUL cannot be stored. Address: own accepted, set later and cleared; other customer (insert and update), other city, unknown, other company, soft-deleted refused; hard delete refused. Freeze: reason, address, discount refused after SENT and after ACCEPTED; refused edits leave the row unchanged; send, accept, decline, expiry sweep work. Customer move: quote alone and address alone refused at commit, both together fine (and the existing merge check runs over seeded quotes that now have addresses). Visibility: assigned STAFF reads, another STAFF and another city's manager read 0, in-scope manager reads, SUBCONTRACTOR reads 0 and cannot write. Seed: no discount without a reason, no cross-customer address, no placeholder. SEC-32 recheck.
Also: `prisma validate` ok, `prisma migrate diff` live DB vs schema is empty, `tsc --noEmit` clean.

## Not verified
- Postgres 16: Docker daemon not running. The migration uses only PG 15+ features already used by earlier migrations. CI runs verify on Postgres 16.
- Re-running `verify` twice on the same PGlite database makes the existing check "seeded references are JOB-000001..N" fail (counter 152 vs 150); reseed first. Pre-existing, not from this change.
- DOWN block not executed.
