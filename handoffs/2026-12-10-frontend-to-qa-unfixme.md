# frontend → qa
**Task:** un-`fixme` and run the tests that were waiting on frontend fixes.
**Why:** the fixes already sit in `main` (start-job: `mocks/live.ts` no longer reverts started jobs, the seed repairs "in progress" once; a11y: avatar initials and badge counts are CSS-drawn, resize separators carry aria-valuenow/min/max). I have not re-run axe, so I did not claim they pass.
**Exact change needed:**
- `e2e/tests/flows.spec.ts`: "starting a job persists across a reload" and "a job moved to Cleaning now stays there after a reload": remove `.fixme`, run.
- `e2e/tests/a11y.spec.ts`: remove `KNOWN_RULES` and the `.fixme` on the strict tests, run. Report any rule that still fails back to frontend.
**Also new (mock only):** `?data=empty` and `?data=hostile` (and `?data=normal`) on any URL when mocks are on; the choice sticks in localStorage (`dispatchly.mock-data-mode`). Useful for empty-state and overflow specs. The Today heading for a cleaner with no jobs at all is now "Nothing booked for today" (the existing "all done for today" copy stays for a day whose jobs are finished).
**Acceptance:** the listed tests pass without `.fixme`.
