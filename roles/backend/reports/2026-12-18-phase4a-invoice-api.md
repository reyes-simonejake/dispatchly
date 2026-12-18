# backend: Phase 4a invoice API
**Status:** done, PR open (not merged). Branch `backend/phase4a-invoice-api`, based on `main` after contract PR #89 and db PR #91.
**Skills used (in order):** nestjs-best-practices, nestjs-patterns, javascript-testing-patterns, owasp-security (self-audit at the end). bullmq-specialist and stripe-payments were read but not needed: 4a has nothing slow or retryable, and no Stripe.
**MCPs used:** none. Only APIs already used in the codebase (Prisma client, Nest decorators, Zod).

## Endpoints added (all ADMIN and CITY_MANAGER; STAFF and SUBCONTRACTOR get 403)
| Route | Input | Answer |
|---|---|---|
| `GET /invoices` | `InvoiceListQuery` (page, pageSize ≤ 100, status, cityId, customerId, jobId, overdue) | `paged(Invoice)`, newest first. A manager only ever gets their own cities, whatever `cityId` says. |
| `GET /invoices/:id` | – | `InvoiceDetail` (lines in order, payments ≤ 50, `amountDueMinor` and `creditMinor` from `computeInvoiceTotals`) |
| `POST /invoices` | `CreateInvoiceFromJobInput` | 201 `InvoiceDetail`, DRAFT |
| `POST /invoices/:id/send` | `SendInvoiceInput` (`dueInDays` 0..90, default 7) | 200 `InvoiceDetail`. SENT, or PART_PAID / PAID when a carried deposit covers it |
| `POST /invoices/:id/void` | `VoidInvoiceInput` (`reason` 3..500, NUL refused) | 200 `InvoiceDetail`, VOID |

There is no edit route and no delete route. Payments, refunds and webhooks are 4b.

## Behaviour
- **Create** (one request transaction):
  - The job is read under the caller's RLS, plus an API city check. Unknown, other-city and other-company jobs are all the same 404.
  - DONE or PAID only, else 409 `job_not_done`.
  - One live invoice per job: checked first (409 `job_has_invoice` with `invoiceId` and `invoiceNumber`), and the insert race is mapped too.
  - With an accepted quote, the invoice copies its lines, discount, reason and VAT. `snapshotFromQuote` is strict: an unreadable line, a line that does not add up, or totals one centavo off the stored quote give a logged 500 with no detail, never an invoice. A price item that no longer exists keeps its line and loses only `priceItemId`.
  - Without a quote, `lines` are required. They are priced like quotes: list price read by the server, custom lines as typed, discount needs a reason.
  - The invoice row has no `number`; the DB assigns it. Then the lines, then any DEPOSIT payments of the quote (not FAILED, not yet attached) are carried onto it, and `paidMinor` is set. All in one transaction, and the DB proves the sums at COMMIT.
- **Send:** only a DRAFT, else 409 `invoice_invalid_transition` with `invoiceStatus`. A second send changes nothing. `dueAt` = the transaction clock (at column precision) + days; the DB stamps the same `issuedAt`, so a due-on-receipt invoice has `dueAt = issuedAt` exactly.
- **Void:** DRAFT or SENT with nothing paid. Anything paid, including a draft with a deposit, gives 409 `invoice_has_payments`. VOID again gives 409 `invoice_invalid_transition`. The reason goes in the audit row's `reason`. A voided job can be invoiced again and gets a new number.
- **Rule 3 kept:** nothing here moves a job. A test proves a DONE job with a sent invoice still cannot be set to PAID without a successful payment (`job_payment_missing`).
- **Audit:** CREATE and UPDATE rows with ids and money figures only, written by the real actor, also when a deposit was carried.

## Decisions to know
1. **`job_not_done` is 409, not 422.** The brief said 422. The merged contract (#89, `Phase4ProblemCode`, JSDoc) and the qa/frontend handoffs already say 409. I kept the contract to avoid a silent shape change. Say if you want 422, and I will change contract and API together.
2. **Deposit carry for a CITY_MANAGER.** RLS lets only ADMIN/SYSTEM update payments, so a manager's create would fail at the carry. `DbContextService.asSystemInCurrentTransaction` runs that ONE `UPDATE payments SET invoiceId` as SYSTEM inside the same transaction, then restores the manager's session. The ids were read under the manager's RLS, and the `payments_guard` trigger still only allows NULL -> the invoice made from that payment's own quote. The audit row still names the manager (tested). A db definer function should replace it (handoff to db), and security should review it (handoff).
3. **The problem member is `invoiceStatus`, not `status`.** `status` is the HTTP status in RFC 9457. My first draft overwrote it and the tests caught it.
4. **Commit-time errors.** A deferred sum check that fails at COMMIT reaches the API from Prisma 6 with no SQLSTATE (`Error in connector: Error querying the database: ERROR: <text>`). `mapDatabaseError` now treats that text as 23514, but only when it matches one of our own trigger rules.

## db-errors.ts mapping (per db handoff)
- **23505**
  - on `invoices_one_live_per_job` (by index name or `{modelName:"Invoice", target:["jobId"]}`): 409 `job_has_invoice`
  - Prisma reports `target: null` for the partial index, so the service also maps any P2002 on its own invoice insert
- **23514 trigger text**
  - `invoice … has been issued`: 409 `invoice_frozen` (kept apart from the quote rule)
  - `invoice … cannot move from`: 409 `invoice_invalid_transition`
  - `nothing to refund`, `was not received`: 409 `payment_not_refundable`
  - payment or refund `cannot move from`, `is settled`, `is attached`, `can only be carried`, `is a legal record`: 409 `payment_state_conflict`
  - `are legal records`: 409 `legal_record_kept`
  - `does not equal` (all three sums), `number never changes`, `generated by the database`, `cannot change company or city`, `webhook event … is a record`: 500 `internal_error`, logged, no detail
- **23514 CHECK** on `invoices_*`, `invoice_lines_*`, `payments_*`, `refunds_*`, `webhook_events_*`: 422 with the constraint name as before, and now logged as an error (new `logAsError` flag; never in the response)
- **23503**
  - the new FKs on write: 422 `foreign_key_violation`
  - the same key refusing a parent delete: 409 `still_in_use` (by model, or by the pg text `update or delete on table`)
- **42501:** 403 `forbidden` (unchanged)

## Contract changes (additive only)
`packages/shared/src/problem-codes.ts` adds three codes to `Phase4ProblemCode`: `payment_not_refundable`, `payment_state_conflict`, `legal_record_kept`. Two new members on problem responses: `invoiceId` and `invoiceNumber` on `job_has_invoice`, and `invoiceStatus` on the send and void 409s. No schema changed shape.

## Files
- **New:**
  - `apps/api/src/invoices/` with `invoice-policy.ts` (pure rules), `invoice-mapper.ts`, `invoices.service.ts`, `invoices.controller.ts` and `invoices.module.ts`
  - `apps/api/test/unit/invoice-policy.test.ts` (27 tests)
  - `apps/api/test/unit/db-errors-phase4a.test.ts` (37 tests)
  - `apps/api/test/integration/invoices.int.test.ts` (32 tests)
- **Changed:**
  - `app.module.ts`
  - `db/db-context.service.ts` (`asSystemInCurrentTransaction`)
  - `common/db-errors.ts` and `common/problem-details.ts` (`logAsError`)
  - `test/unit/db-errors.test.ts` (expects the log flag)
  - `test/integration/support.ts`: cleanup removes fixture invoices, lines, payments and refunds with triggers off, before jobs
  - `test/integration/openapi.int.test.ts`: invoice paths, no delete or edit route
- `security-rls.int.test.ts`: the db fixture patch was already on main (QA, commit 1f5ee19), so nothing to apply.

## Verified (throwaway postgres:16-alpine on 55471 and redis:7-alpine on 56391; both stopped and removed)
- `prisma migrate deploy` on a fresh database: all migrations, including `20261218000100`.
- `pnpm --filter @dispatchly/db generate` ok.
- `pnpm typecheck`: 6/6. `pnpm --filter @dispatchly/api lint`: 0 warnings.
- `pnpm test`: shared 161, api 523 (was 459), web 65, all green.
- `pnpm --filter @dispatchly/api test:integration` with `DATABASE_URL` = owner (fixtures) and `API_DATABASE_URL` = the `dispatchly_api` login:
  - 23 files: 313 passed, 1 expected fail, 1 todo (both on main already)
  - the invoice file, 32 tests, ran 4 more times: green each time (concurrency cases included)
- Integration cases:
  - create with a quote (line for line; totals equal the stored quote and `computeInvoiceTotals`) and with a carried deposit (as CITY_MANAGER)
  - create without a quote (server list price, manager lines, discount reason)
  - 409 duplicate, including a three-way race for one job
  - 409 `job_not_done`
  - 404 for another city's or another company's job, the same body as an unknown id
  - STAFF and SUBCONTRACTOR: 403 on all five routes, and 0 rows through RLS
  - send (14 days, 0 days, second send), void (validation, NUL, final, re-invoice), void refused with a deposit
  - the DB freeze on lines, dates, customer and new lines gives `invoice_frozen`
  - five concurrent creates get five distinct, consecutive numbers
  - a COMMIT-time sum mismatch gives a 500 with no detail
  - the customer merge re-points a sent invoice
  - rule 3 still holds
- Self-audit (owasp-security):
  - every route has role and city checks in the API, plus RLS
  - inputs are strict Zod
  - no client price or total is ever read
  - no provider reference or event id is returned
  - logs carry ids only
  - the one SYSTEM step is narrow and tested (see decision 2)
  - nothing exploitable found

## Needs from other roles
- **db:** `handoffs/2026-12-18-backend-to-db-phase4a-carry.md`: a definer function to carry deposits, to replace the in-transaction SYSTEM step.
- **frontend:** `handoffs/2026-12-18-backend-to-frontend-phase4a-api.md`
- **qa:** `handoffs/2026-12-18-backend-to-qa-phase4a-api.md`
- **security:** `handoffs/2026-12-18-backend-to-security-phase4a-api.md`

## How to run
```
pnpm install && pnpm --filter @dispatchly/db generate
docker run -d --rm --name pg -e POSTGRES_USER=dispatchly -e POSTGRES_PASSWORD=pw -e POSTGRES_DB=dispatchly -p 55471:5432 postgres:16-alpine
DATABASE_URL=postgresql://dispatchly:pw@localhost:55471/dispatchly pnpm --filter @dispatchly/db migrate:deploy
docker exec pg psql -U dispatchly -d dispatchly -c "ALTER ROLE dispatchly_api PASSWORD 'dev-only-not-a-secret'"
cd apps/api && DATABASE_URL=postgresql://dispatchly:pw@localhost:55471/dispatchly \
  API_DATABASE_URL=postgresql://dispatchly_api:dev-only-not-a-secret@localhost:55471/dispatchly pnpm test:integration
docker stop pg
```
