# backend: quote send message, custom lines, discount reason and address (blocked on DB)
**Branch:** backend/quote-discount-reason. **Status:** items 3 and 4 done; items 1 and 2 blocked on a DB migration (no half-working code merged).

## Findings
- `quotes` has no `discountReason` and no `addressId` column. Per the rules I did not edit `prisma/`; handoff to DB: `handoffs/2026-12-16-backend-to-db-quote-discount-reason-address.md` (exact columns, CHECKs, FK, freeze). The API change (contract fields, validation, audit, booking default) follows in a second PR when the migration lands. Not stacked.
- Custom lines: already modelled and enforced (managers only, 403 `quote_needs_manager` for STAFF). Documented, tested, nothing added.

## Added (this PR)
- `POST /quotes/:id/send` now queues a `quote-message` job on `quote-jobs`; the worker writes ONE messages-log row as SYSTEM (kind QUOTE_SENT, provider `demo-log`, e-mail else SMS else SKIPPED, recipient masked, dedupe key `quote-sent:<quoteId>`, lead id when there is one). The link is not in the text. Enqueue failure never fails the send. Staff cannot write that table (SEC-27), hence the job. No real sending.
- Docs: `apps/api/README.md`, OpenAPI descriptions on `POST /quotes` and `POST /quotes/:id/send`.
- No request or response shape changed. No contract change.
- Files: `apps/api/src/quotes/quote-message.ts` (pure builder, producer, port), `quotes.service.ts` (`writeSentMessage`), `quote-expiry.ts` (processor handles the job), `messages/mask.ts` (`maskPhone`).

## Verified
- Unit: 427 pass (new `quote-message.test.ts`). Integration on PGlite 0.6.3 with all 39 migrations, Redis tests skipped: 17 files pass (new `quote-send-message.int.test.ts`, 9 tests: queued job, row content and masking, no link or token, idempotent, SMS fallback, STAFF send, queue outage, draft retry, custom lines for manager/STAFF/crew). Typecheck and lint clean. Crew responses unchanged (quotes routes stay 403 for crew; no new response).

## How to run
`pnpm --filter @dispatchly/api test` and, with a migrated `DATABASE_URL`, `pnpm --filter @dispatchly/api test:integration`. The worker (`QUEUE_WORKER_ENABLED=true`, Redis) is what turns the queued job into the log row.

## Next
DB migration, then backend PR 2: `discountReason` (required when discount > 0, 3-500 chars, manager only, safeText, audited) and optional `addressId` with the booking default. QA: add a case for the log row after send once the worker runs in e2e.
