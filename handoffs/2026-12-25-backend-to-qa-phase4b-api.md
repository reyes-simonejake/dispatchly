# backend → qa
**Task:** Review the 4b tests and add the E2E for demo step 7 once the pay screens exist.
**Why:** The backend wrote the first tests; QA signs off.
**Exact change needed:** compare `apps/api/test/integration/payments.int.test.ts` with cases 1 to 25 of `2026-12-19-backend-to-qa-phase4b-payments.md`. Not covered over HTTP: a database outage (503, then processed on retry), a dispute closed before it was created, and a lost chargeback. The rate limit is covered in unit tests only.
**Acceptance:** those cases have tests, or a note saying why not.
