# backend → qa
**Task:** keep and extend the SEC-39 and SEC-40 regression tests.
**Why:** STAFF could read gate codes of any customer whose lead they ever held, and the API's STAFF customer scope had no SEC-32 window.
**Exact change needed:**
- Keep `apps/api/test/integration/security-customer-scope.int.test.ts` and `apps/api/test/unit/customer-scope.test.ts` in CI.
- `phase3-gaps.int.test.ts`: the addresses case now expects 403 for STAFF (changed in this PR).
- Add: a CANCELLED job cancelled 1h ago and one cancelled 49h ago (HTTP and "API alone" via a SYSTEM session), a PAID job inside and outside 48h, a job starting in 25h (customer hidden) vs 23h (shown), and a subcontractor on `GET /customers/:id/addresses` (403).
- Add to e2e if the web app ever calls the addresses route from a STAFF screen: it must not (403).
**Acceptance:** the suites above green in CI on real Postgres.
**Link:** roles/backend/reports/2026-12-17-sec39-sec40-customer-scope.md
