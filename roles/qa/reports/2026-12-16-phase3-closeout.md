# QA report: Phase 3 close-out (2026-12-16)

Branch `qa/phase3-closeout`, based on main `c6b8141` (#62, #64, #65, #66, #70, #71, #72 all merged). Tests, fixtures and docs only; no production code, no `.github/`, no `.gitleaksignore`.

## Added
- `e2e/fixtures/jobs.ts`: real-API helpers (sign in, accepted quote, a job booked at any time relative to now, crew finishing a job) and an owner connection (`DIRECT_URL`, else `DATABASE_URL`) to move times of one job and read audit rows.
- `e2e/real/site-window.spec.ts` (17 tests, SEC-32 over HTTP). For STAFF and for SUBCONTRACTOR assigned to the job: starts in 25 h hidden (200, `address: null`, `site{visible:false, opensAt = start-24h, closesAt: null}`, checklist and times still there, list too, nothing of the address in the raw body), 7 days hidden, 23 h 55 m shown, a 10-day-old open job shown, DONE 1 h and 47 h 55 m ago shown, DONE 48 h 05 m ago hidden with `closesAt`, reopened shown again, CANCELLED just now (10 h away) shown then hidden after 48 h 05 m, cancelled when 5 days away never shown. Plus: colleague and the other role 404, taken off the job 404, other city's manager 404, manager always sees it, two jobs at one address (one expired, one open), 7-day look-back 422.
- `e2e/real/reopen.spec.ts` (8 tests): reopen without reason / blank / 2 chars / 501 chars / NUL / extra field / number all 400 and the job stays DONE; crew 403; other city 404; IN_PROGRESS and CANCELLED 409; exactly 3 and exactly 500 characters accepted; audit row has the reason plus the OLD `completedAt` and `onSiteMinutes`, and the job clears them; on screen, the board (keyboard drop into Cleaning now) and the job sheet both open the reason dialog, a short reason sends no request, a real reason sends `{reason}` and is audited.
- `e2e/real/crew-screens.spec.ts` (7 tests): the address window on the phone job page (hidden note "Address shows 24 hours before the job", no street, contact, access note or Directions link; shown inside; "No longer available" after 48 h; STAFF and partner team), the start-tick-finish flow, and the F3 regression below.
- `e2e/real/manager-screens.spec.ts` (4 tests): a real mouse drag on the calendar against the real API (move saved, clash 409 names who is busy, "Choose another time" keeps it, short reason refused, real reason saved on the job), a real mouse drag on the jobs board (Booked to Cleaning now, DB agrees), a full booking from the sheet, and the F1 regression below.
- `e2e/tests/phase3.spec.ts` (mock, +10): reopen dialog (no "Yes, reopen it", Keep it finished, short reason refused, 500-char limit, real reason reopens, sheet button opens the dialog), a mouse drag on the calendar into a clash and on the board, the F3 regression on the slow-server scenario, the F1 deep-link check. The old finish test lost its "tap again" workaround.

## Regressions from #72 (checked against the code before #72)
- "I'm finished enables on an optimistic tick" (F3): the last tick's save is held with `page.route` (real) or the slow scenario (mock); the button must be disabled with "Saving your last tick…" and no finish request may be sent; it opens only after the save. Run against the web app one commit before #72: fails.
- Booking sheet wiped when the job list finishes loading (F1): the job list is held with `page.route`, the sheet is filled while the page behind it still loads, then released; every value must survive. Fails on the pre-#72 web app, passes now. (The mock cannot hold a request: MSW sits below `page.route`, so the mock has the weaker "type early, list loads" check.)
- Reopen UI tests fail on the pre-#72 web app and pass now.

## Result
- Mock suite (`E2E_PORT=5497 VITE_USE_MOCKS=true pnpm e2e`): 161 passed, three runs in a row.
- Real project (throwaway PGlite with 39 migrations and the seed, own Redis 7.2.4, `REDIS_SERVER_BIN` set so `redis.spec.ts` runs, 0 skipped): 82 passed, three runs in a row on one database (the new specs are rerun safe: unique far-away days and random addresses).
- SEC-34: `prisma/race-check.ts` still runs on current main and prints `OK: the second booking was refused; only C and the overridden B remain, A was not booked`, on PGlite only (no Docker or Postgres here). Handoff to devops with the exact CI step: `handoffs/2026-12-16-qa-to-devops-race-check.md`.
- gitleaks is not installed here; I added no secrets, only obviously fake constants ("Gate code is 0000 (qa fixture)", "Mila Qa-Contact") and reused the existing seed-password constant. `.gitleaksignore` untouched.

## Fixed after the first CI run on this PR
- `e2e-real` caught two things my local runs did not: (1) `real/story.spec.ts` "another city's manager can open neither the inquiry nor the customer": the customer search box writes the address bar 200 ms after typing (replace), which on a slow runner wiped the next step's `pushState` (`?open=`). The test now waits for `?q=` first (pre-existing flake, unrelated to the new specs). (2) The reopen-from-the-sheet test got a 409 on CI: the seed's subcontractor has active jobs near today and a reopen may not overlap another active job (database exclusion). The UI tests now pick a free slot found with an owner read (`freeRecentStart`).
- `dependency-review` and `secret-scan` fail with a 403 "Resource not accessible by integration" (the workflow token cannot read PR commits or the dependency diff). Not caused by this PR (no dependency changed); devops has `devops/security-workflow-403` open for it.

## Defect found (backend)
`POST /jobs/:id/reopen` on a SCHEDULED job answers 200 and starts the job (it only calls the normal transition to IN_PROGRESS), although the route is documented "only a DONE job can be reopened" (409). Test is `test.fail` (passes while the bug exists): `e2e/real/reopen.spec.ts`, handoff `handoffs/2026-12-16-qa-to-backend-reopen-scheduled.md`. IN_PROGRESS and CANCELLED correctly answer 409.

## Notes and known risks (nothing is skipped)
- Pointer drags: calendar blocks slide back after "Choose another time"; grabbing one mid-slide once sent the drag to another row (1 failure in my first 3 runs). The test now waits for the block to stand still (`settled`); 9 of 9 runs since were green. If it ever flakes again, look at the trace for that slide, not at the app.
- The reopen of a finished job is checked against the crew person's calendar (409 `schedule_conflict`, no override on the reopen route). Tests move the finished job to a random far day before reopening so reruns on one database do not collide. Worth a product look: a manager cannot reopen a job whose slot is now taken, and the reopen input has no override.
- Phone "today" cards: the 24-hour note was asserted on the job page only; a card on the Today list for a job that is not today cannot exist, so the "hidden" card is not covered.
- `ownerUpdateJob` needs a table-owning login (`DIRECT_URL`, as in CI's `e2e-real` job). A login that cannot `SET session_replication_role` would fail those rows loudly, not skip.

## Coverage gaps left
- Real-Postgres race proof (SEC-34) runs only once devops adds the step.
- Payroll and commission do not exist yet (Phase 4).
- Redis suites beyond the real project's own Redis and `redis.spec.ts`: none new.
- Row 20 of the SEC-32 matrix (STAFF who also holds a live lead for the customer keeps customer and addresses after the window) is a customer-route rule, not asserted over HTTP here.
