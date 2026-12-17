# backend → qa
**Task:** add e2e cases for reopen with a schedule clash and for the SCHEDULED reopen bug you found.
**Why:** `POST /jobs/:id/reopen` now runs the booking clash check and accepts a manager override; a SCHEDULED job is no longer started by it.
**Exact change needed / how to run:** API tests are in `apps/api/test/integration/reopen-clash.int.test.ts`. Report: `roles/backend/reports/2026-12-16-reopen-clash-override.md`. New e2e cases (real API):
1. Reopen a DONE job whose crew has an overlapping job: 409 `schedule_conflict`, `overrideAllowed: true`, job still DONE.
2. Same request plus `override: { reason }` (5+ characters) as a manager: 200, job IN_PROGRESS, audit shows an OVERRIDE row with both reasons.
3. Override with no reason, a 1 to 4 character reason, or a NUL: 400 `validation_failed` (not 422), nothing changes.
4. STAFF or SUBCONTRACTOR: 403, also when they send an override.
5. Reopen a SCHEDULED job: 409 `job_invalid_transition`, job stays SCHEDULED (it used to return 200 and start). IN_PROGRESS: 409. CANCELLED: 409 `job_closed`.
6. City isolation: a manager of another city gets 404 and cannot override.
7. Reopen with no clash still works without an override.
**Acceptance:** all seven pass against the real API.
**Link:** roles/backend/reports/2026-12-16-reopen-clash-override.md
