# Backend report: Phase 4a invoice follow-ups
**Role:** role-backend. **Date:** 2026-12-19. **Branch:** `backend/phase4a-invoice-followups` (based on main with #92, #93, #96).

**Asked by:** frontend (`roles/frontend/reports/2026-12-19-phase4a-invoices.md`, "Backend requests") and my own carry report's open risk (`2026-12-19-phase4a-carry-function.md`).

## Contract changes (`packages/shared`, all additive)
- `Invoice.amountDueMinor` (list item): `NonNegativeMoney`, **optional in the schema**, always sent by the API.
- `InvoiceDetail.companyName`: string, **optional in the schema**, always sent by the API. Only the company's display name.
- `InvoiceListQuery.q` (`InvoiceSearch`, `INVOICE_SEARCH_MAX` = 100): NUL refused, more than 100 characters after trimming refused (raw input capped at 200), blank = no filter.
- `invoiceAmountDue(totalMinor, paidMinor)`: the split of total and paid into amount due and credit. `computeInvoiceTotals` now uses it, so the list and the detail share one rule.
- `Phase4ProblemCode`: `invoice_has_pending_payment` (409).

Why the two new response fields are optional: PR #97's mock builders (`listItemOf`, fixtures) build `Invoice`/`InvoiceDetail` literals, and a required field would break its typecheck. I checked it: PR #97 merged locally with this branch merges cleanly, `tsc -b` is clean, and web tests pass 74 of 74. They become required in a later, announced change once mock mode fills them.

## Endpoints changed
- `GET /invoices`: each item has `amountDueMinor`. New `q` (invoice number, customer name or job reference; any case; every character literal), combined (AND) with every other filter and the city scope. `total` counts the filtered rows. 400 `validation_failed` for a bad `q`.
- `GET /invoices/:id` (and the bodies returned by create, send and void): `companyName`.
- `POST /invoices/:id/void`: 409 `invoice_has_pending_payment` (with `invoiceStatus`) while any payment on the invoice is PENDING. The order of checks is: already VOID (`invoice_invalid_transition`), then money received (`invoice_has_payments`), then pending. The UPDATE also carries `payments: none { status: PENDING }`, so a payment attached between the check and the write moves nothing.
- OpenAPI: `q`, the 400 and the new 409 are documented. I also corrected the existing 403 doc string from `forbidden` to `role_forbidden` (what the guard actually sends).

## Design notes
- **Amount due without N+1.** The list does not read lines or payments. It applies `invoiceAmountDue` to the stored `totalMinor` and `paidMinor`, which the database proves at COMMIT to equal the lines and the payments (the same deferred checks that guard create). The integration test checks all 30 list items against the detail's `computeInvoiceTotals` result.
- **Query count.** The test boots the API with a query-event Prisma client (it only counts statements and never prints them). `pageSize=1`, `pageSize=30` and `pageSize=30&q=inv` send the same number of statements (12 or fewer), and none of them touches `invoice_lines` or `payments`.
- **EXPLAIN (ANALYZE) as `dispatchly_app` under RLS** on the seed (118 invoices, 273 customers), `q=an`: Prisma emits two LEFT JOINs (no correlated subquery per row): a hash join to customers and `jobs_pkey` per row. Page 0.9 ms, count 0.7 ms. `ILIKE '%x%'` is a scan of the company's invoices. That is fine at demo scale, and pg_trgm is offered to db as optional.
- **Prisma does not escape LIKE wildcards.** I checked this on Postgres 16 with Prisma 6.19: `contains: "%"` is sent as `%%%` and matched all 273 customers. The new `escapeLike` (`apps/api/src/common/like.ts`) escapes `\` first, then `%` and `_`. The value is still a bound parameter.
- **Company name:** one extra `company { name }` select on the detail (RLS `companies_own`). This needs no new endpoint and no extra request from the UI.
- **The pending void at the database:** `mapDatabaseError` already maps the message I proposed to db (`invoice <id> has a pending payment`) to the same 409.

## Schema changes needed from db
None needed for this PR. Recommended before 4b: `handoffs/2026-12-19-backend-to-db-void-pending-payment.md` (invoices_guard refuses VOID while a PENDING payment is attached; optional pg_trgm indexes).

## Verified (my own throwaway containers, both stopped)
- `postgres:16-alpine` on 55437 and `redis:7-alpine` on 56387. All migrations and the seed were applied as the owner. `dispatchly_api` had a throwaway password, and the API under test ran as `API_DATABASE_URL` = `dispatchly_api`.
- `invoice-followups.int.test.ts`: 19 of 19. It covers:
  - 30-row amount due and the query count
  - `q` by number, name and job reference
  - `%`, `_` and `\` treated as literals, quotes, SQL-looking text, NUL, 101 characters, 10 000 characters and a repeated `q`
  - combined filters and disjoint pages
  - another city's manager finds nothing, even with `cityId`; the admin and that city's own manager do find it
  - STAFF and SUBCONTRACTOR get 403
  - `companyName` and nothing else about the company
  - pending void for a DRAFT and a SENT invoice, for both manager and admin, then allowed after the payment FAILS
  - another city gets 404; money received still gives `invoice_has_payments`
- `pnpm test:integration`: 24 files, 337 passed, 1 expected fail, 1 todo. The expected fail and the todo were there before.
- `pnpm test`: shared 165, api 551, web 65, all pass. `pnpm typecheck` is clean. `pnpm lint` has 0 errors; its 2 api warnings are in files this PR does not touch.

## How to run
```
docker run -d --name pg -e POSTGRES_USER=dispatchly -e POSTGRES_PASSWORD=dispatchly -e POSTGRES_DB=dispatchly_test -p 127.0.0.1:55437:5432 postgres:16-alpine
export DATABASE_URL=postgresql://dispatchly:dispatchly@localhost:55437/dispatchly_test DIRECT_URL=$DATABASE_URL
pnpm db:migrate:deploy && pnpm --filter @dispatchly/db seed
psql "$DATABASE_URL" -c "ALTER ROLE dispatchly_api PASSWORD '<throwaway>'"
export API_DATABASE_URL=postgresql://dispatchly_api:<throwaway>@localhost:55437/dispatchly_test
pnpm --filter @dispatchly/api test:integration
```

## Handoffs
- frontend: `handoffs/2026-12-19-backend-to-frontend-invoice-followups.md`. The UI can switch to `q` as soon as this PR is merged.
- qa: `handoffs/2026-12-19-backend-to-qa-invoice-followups.md`.
- db: `handoffs/2026-12-19-backend-to-db-void-pending-payment.md`.

## Risks / open questions
- **Same wildcard gap elsewhere (pre-existing, low).** The customers, leads and inbox searches use `contains` without escaping, so `%` or `_` there acts as a wildcard. Nothing leaks: the search only matches more rows inside the caller's own scope. It is a one-line fix with `escapeLike`. I left it out of this PR to keep it to the brief, and can do it next.
- `amountDueMinor` and `companyName` stay optional until frontend's mocks fill them.
- Under READ COMMITTED, the API check plus the conditional UPDATE still leave a small window for a payment attached concurrently. The database guard asked of db closes it. Today only invoice creation attaches payments, inside the same transaction, so the window opens only once 4b adds new payment paths.
