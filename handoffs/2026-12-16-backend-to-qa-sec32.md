# backend -> qa
**Task:** SEC-32 API tests. In `apps/api/test/integration/security-phase3.int.test.ts` I turned the two SEC-32 `it.fails` into plain tests (address null and `site.visible` false after 48h; 7-day `from` bound 422) and added one test for the 24h-before case (null in detail and list, 200; in the window it shows; unassigned person 404). Unit: `apps/api/test/unit/site-window.test.ts` (pins 24h/48h to the db doc, every edge).
**Verified:** 200 integration tests pass on PGlite WITHOUT and WITH #70's migration.
**Please:** review the three edits; add the db matrix from `handoffs/2026-12-15-db-to-qa-sec32.md` at API level once #70 is merged. Redis integration files were not run here (no Redis).
**Link:** roles/backend/reports/2026-12-16-sec32-hidden-address.md
