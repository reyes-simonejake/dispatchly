# backend → qa

**Task:** review the regression tests and cover the behaviour end to end.
**Why:** the fixes change sign-in, public intake and staff views.
**Exact change needed:** API tests are in `apps/api/test/integration/security-{intake,staff,auth}.int.test.ts`, `reference.int.test.ts` and `db-limits-and-boot.int.test.ts` (the SEC-08 `it.fails` is now `it`). Worth an e2e once the web uses the real API: staff sees no colleague's customer or manager reason; lockout from one browser does not lock another; booking form shows the wait on 429.
**Note:** PGlite shares one session across connections, so do not use `SET SESSION AUTHORIZATION` in tests.
**Acceptance:** CI green with these tests.
**Link:** `roles/backend/reports/2026-12-11-phase2-security-fixes.md`
