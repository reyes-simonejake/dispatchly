# qa → frontend
**Task:** a job moved to "Cleaning now" before its scheduled start snaps back to "Booked" on the next refetch (mock `live.ts`).
**Why:** The demo story has a cleaner tap "Start cleaning" and later finish. In the mock, starting a job before its start time looks like it worked for about a second, then flips back. Same on the Jobs board.
**Severity:** medium (demo-visible; mock only, not a contract bug).
**Repro (Rosa Quill, any time of day before her 15:00 job):**
1. Act as Rosa Quill, open `/today`. Click "Start cleaning" on the 15:00 job. The button turns into "Hold to finish" and "Job started" appears.
2. Within about a second the card goes back to "Start cleaning" (the `onSettled` invalidation refetches `/api/jobs`). Reload does the same.
3. Board: owner, `/jobs?view=board`, keyboard-move the first "Booked" card to "Cleaning now" (Space, ArrowRight, Space). After a reload the card is back in "Booked".
**Cause:** `apps/web/src/mocks/live.ts`, `advanceLive`: the branch `j.status === "IN_PROGRESS" && start > now` sets the job back to `SCHEDULED`. It exists to fix seeded "in progress" jobs whose start time has not come, but it also reverts every user-started job. Today a SCHEDULED job is either before its start (a user start is reverted) or in its window (auto-started), so a user can never start one for real.
**Suggested fix (frontend's call):** only repair the seed, e.g. do it once in the seeding step, or remember user-started jobs; do not run it on every request.
**Tests (written, marked `test.fixme`, will pass once fixed; remove `.fixme`):**
- `e2e/tests/flows.spec.ts` "Today view for a cleaner > starting a job persists across a reload"
- `e2e/tests/flows.spec.ts` "Jobs board (owner) > a job moved to Cleaning now stays there after a reload"
**Acceptance:** both tests pass with `test.fixme` removed.
**Link:** roles/qa/reports/2026-12-07-phase1-smoke.md
