# qa → frontend, backend
**Task:** F2 is fixed for the routing panel but not for "What happened" in the inquiry drawer.
**Why:** a cleaner who was handed an inquiry by a manager still sees the first owner's routing text in the activity list.
**Repro:** as a manager, open a new inquiry assigned to cleaner A and hand it to cleaner B with a reason. Sign in as B, open the inquiry. The routing panel says "Assigned to you by a manager" (good). Under "What happened" the list still has "Assigned to Ronnie in 0s. Nobody is on shift ... Skipped: Bea (at capacity 6 of 6)." (previous owner and another cleaner's capacity). The API sends that event to B in `GET /leads/:id` `events` (kind `ASSIGNED`), and in `GET /customers/:id/timeline` ("Lead assigned"). The manager's reason is not leaked there (checked).
**Expected:** B sees nothing about A, or the same neutral line as the panel ("Assigned to you by a manager"). Cheapest fix is backend: for STAFF, apply the same filter to `events` and the customer timeline that already applies to `routing`; frontend can also hide it.
**Severity:** Low.
**Test:** `e2e/real/story.spec.ts` "the cleaner's list of what happened does not repeat the first owner's routing text" (`test.fail`).
**Link:** roles/qa/reports/2026-12-14-real-api-followup.md
