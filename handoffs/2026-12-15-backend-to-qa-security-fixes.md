# Backend to QA: Phase 3 security fixes

Regression tests are in `apps/api/test/integration/phase3.int.test.ts` and the unit suites. Please cover in e2e: a second PUT to a used photo upload link is 409 and the download is unchanged; `/public/quotes/<300 chars>` and `/public/quotes/<token>%00` are 404; reopen without a reason is 400 and with one is 200. SEC-32 is intentionally unchanged.
