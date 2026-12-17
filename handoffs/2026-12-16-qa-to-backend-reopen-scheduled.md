# qa -> backend: POST /jobs/:id/reopen starts a SCHEDULED job
**Found by:** `e2e/real/reopen.spec.ts` ("a job that was never started cannot be 'reopened'"), marked `test.fail` (passes while the bug exists, goes red when fixed).

**Reproduce (real API, any manager):**
1. Book a job (status SCHEDULED).
2. `POST /jobs/<id>/reopen` with `{ "reason": "Not finished yet" }`.
3. Expected 409 `job_invalid_transition` (the controller says "only a DONE job can be reopened"). Actual 200 and the job is now IN_PROGRESS.

**Cause:** `JobsService.reopen` calls `moveJob(..., "IN_PROGRESS", ..., { reopenReason })`. For a SCHEDULED job that is the normal start transition, which a manager is allowed to make, so the reopen route doubles as a "start" route that skips the start rules and writes an audit row with the reopen reason. Needs a guard that the job is DONE before moving. IN_PROGRESS and CANCELLED already answer 409 (covered).

**Please:** add the guard (and a unit/integration test), then tell qa to flip `test.fail` to `test`.
