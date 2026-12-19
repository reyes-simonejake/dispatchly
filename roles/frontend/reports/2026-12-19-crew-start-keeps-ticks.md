# Crew job page: Start no longer undoes a tick (2026-12-19)

**Defect (QA handoff 2026-12-19):** a step ticked while Start was still answering went back to "Needed" when Start answered, and a second tap undid it.

**Fix (merge, not disable):** disabling the checklist while Start waits would freeze a phone on a slow network for seconds; merging keeps the tap instant.
- `apps/web/src/lib/crew-cache.ts` (new, pure): `applyJobAnswer(fresh, onScreen, tickInFlight)` keeps the on-screen `done` of each step while a tick is saving and recounts `checklistDone` and `requiredRemaining`; otherwise takes the answer unchanged.
- `apps/web/src/components/crew/crew-job-page.tsx`: Start, Finish and the note save apply their answer through it. `done()` also no longer invalidates the job query while a tick is in flight, because a re-read then could come back without the tick (the last tick's `onSettled` already re-reads). The today list and range queries are still invalidated.
- Photo section does not write job data to the cache, so it had no such pattern. The #80 `mark` logic is unchanged.
- `apps/web/src/lib/crew-cache.test.ts`: 4 unit tests (keeps a tick in flight and recounts, takes the answer when idle, takes it when nothing is on screen, keeps an untick and uses server value for unknown steps).

**Verified:** lint (warnings only, none new), typecheck, unit 78/78, mock e2e 219 passed on E2E_PORT 5322. Playwright MCP at 360px in mock mode with Start delayed 2.5 s and the tick's save delayed 4.5 s: tick, Start answers, the list stays at 4 needed and "1 of 6 done", and stays so after the save settles.

**For QA:** flip the `test.fail` in `e2e/real/crew-screens.spec.ts` ("DEFECT: a step ticked while Start is still answering...") to a normal test. See `handoffs/2026-12-19-frontend-to-qa-start-answer-fixed.md`. No API needs.
