# qa: Phase 4b payments API (PR #111)
**Status:** done for the API. Verdict: PASS (merge after PR #107 and PR #112). No defect moved money wrongly or broke a balance. Three follow-up defects.
**Skills used (in order):** javascript-testing-patterns, vitest, typescript-e2e-testing. playwright-best-practices and web-design-guidelines were loaded and not applied: there are no payment screens on this branch.
**MCPs used:** none (Playwright and Context7 failed to connect).
**Files changed:**
- `apps/api/test/integration/payments-qa.int.test.ts` (new, 51 tests)
- `apps/api/test/integration/payments-qa-infra.int.test.ts` (new, 7 tests)
- `apps/api/test/support/payments-qa.ts`, `db-proxy.ts` (new)
- `packages/shared/src/payments.property.test.ts` (new, 1 test, 100 000 seeded cases)
- `apps/api/test/integration/app.ts`, `db-limits-and-boot.int.test.ts`: honour `REDIS_URL` instead of always using `localhost:6379`
- this report and two handoffs

## Verified (2026-12-25)
Branch `backend/phase4b-payments-api` at `42dce3a`, with the uncommitted `prisma/` changes of #107 and #112 and #107's two test files. Throwaway Postgres 16 and Redis 7, API logged in as `dispatchly_api`, fake Stripe.

| Run | Result |
|---|---|
| API integration, full | 27 files: 433 passed, 4 expected fail (3 new, 1 older), 1 todo |
| API unit, full | 52 files, 612 passed |
| Shared, full | 7 files, 235 passed |
| Typecheck (includes tests) | 6 of 6 tasks |
| Lint | 0 errors; warnings only in application files |
| The three payment integration files, repeated | 95 passed, 3 expected fail (the last 3 of those runs; 91 of 91 in 5 earlier runs before 4 tests were added) |

After every test in the two new files, each invoice's paid amount and status, and each payment's refunded total, are recomputed from the raw rows, in integer centavos.

## Covered
- **Signatures:** one byte changed, wrong secret, no header, v0 only, too old, ahead of our clock, live event.
- **Webhooks:** ten concurrent copies, re-signed retry, second event id, intent and charge events around the checkout event, paid after expired or cancelled, refund succeeded before created, failed refund, dashboard refund, unknown session.
- **Mismatches:** one centavo short and over, zero, USD, tampered metadata, refund event with another amount or currency.
- **Disputes:** lost, won, closed before created (both outcomes), bigger than what is left.
- **Refunds:** card and cash partials to the exact balance and one centavo over, pending counted, bad amounts.
- **Two at once:** pay link, cash, refund, link against cash, two refunds on one invoice, paid webhook against cancel or a new link.
- **Pay links:** reuse, about to expire, past grace, part-paid amount, cancel then replay, idempotency keys across actions and users.
- **Access:** STAFF, SUBCONTRACTOR, other-city manager, other company, no token; lists, report and anomalies by every filter.
- **Outage (case 11):** database unreachable, connection cut between begin and apply, commit answer lost. Each is retried and applied once.
- **Message:** real BullMQ worker with ten deliveries; queue down (webhook answers at once, catch-up writes one).
- **Other:** 600 a minute then 429 before the body is read; forced wrong decision gives 500 and changes nothing; no SYSTEM in the sweep; `webhook_events` refused to the app role; logs; reconciliation totals, filters and paging against the raw tables.
- **Also:** unique violation in apply (case 23), refused and timed-out refunds (24), link audit rows (22; the other audit actions are asserted in `payments.int.test.ts` only), no key-shaped literals (25).

## Defects (details and repro in the backend handoff)
| ID | Sev | One line |
|---|---|---|
| QA-4B-01 | Medium | Dispute closed WON before created leaves a chargeback PENDING forever; refunds blocked |
| QA-4B-02 | Low | Full refund then a second card payment is reported DUPLICATE forever |
| QA-4B-03 | Info | A year-9999 date filter answers 500 |

## Not tested
- Real Stripe. No keys exist, so the fake provider stands in; its behaviour under concurrent calls with one idempotency key is assumed.
- Payment screens and the E2E for demo step 7 (next round, after `web/phase4b-payments`). Demo step 7 is covered at API level.
- The 15-minute schedule firing by itself; the sweep was called directly.
- Erasure of a customer's text in payment messages; `verify.ts`, `race-check.ts`; the reconciliation 5 000-invoice limit; load or timing beyond the cases above.

**Contract changes:** none
**Needs from other roles:** backend: QA-4B-01 to 03. db: QA-4B-01. frontend: none yet.
**Risks / open questions:** all runs had the #107 and #112 migrations applied; the new tests were not run without them. The branch goes up after #111, #107 and #112 are merged.
