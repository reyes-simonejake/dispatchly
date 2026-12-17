# QA report: e2e-real fixes after #73, #78, #82 (PR #74)

Branch `qa/phase3-closeout`, merged with origin/main (includes #73, #76 to #78, #80, #82, #83).

## Changed tests (tests only, no apps/ edits; no app bug found)
- `e2e/real/manager-screens.spec.ts` "book an accepted quote from the sheet": the sheet now offers the customer's saved addresses ("Where", newest first) and shows the street fields only after "A new address" is chosen (#73). The test now picks it when the "Where" select is shown.
- `e2e/real/site-window.spec.ts` "done ... reopened: shown again": reopen is now checked against working hours and clashes (#78). The far-away day can be OUTSIDE_HOURS for the partner person, so the test accepts the 409 `schedule_conflict` and repeats with `override: { reason }`.
- `e2e/real/reopen.spec.ts`: dropped `test.fail` on the SCHEDULED reopen (fixed in #78); it now asserts 409 `job_invalid_transition`, also with an override. IN_PROGRESS asserts `job_invalid_transition`, CANCELLED `job_closed`. Added the 7 cases of handoffs/2026-12-16-backend-to-qa-reopen-clash.md (clash 409 + overrideAllowed; override 200 + OVERRIDE audit row with both reasons; bad override reason 400 `validation_failed`; STAFF and SUBCONTRACTOR 403 with and without override; not-DONE statuses; other city 404; no clash works, unneeded override ignored). Test jobs now start inside the partner person's working hours (Mon/Wed/Fri 08:00 to 16:00 Manila), otherwise every reopen is an OUTSIDE_HOURS 409.
- `e2e/fixtures/jobs.ts`: new `inWorkingHours`, `workingStart`; `freeRecentStart` only returns in-hours slots.
- `e2e/tests/a11y.spec.ts`: Quotes screen added to the axe scan (light and dark, admin).

## Results (local, throwaway Postgres 16 + Redis 7 on ports 56611/56612, API 3611, web 5611, mock server on E2E_PORT 5688)
- Real API project: 93 passed, 4 skipped, 0 failed.
- Mock suite: 176 passed.

## Notes and gaps
- Playwright reuses a server on 5199/5398 if one is running; one was serving another checkout and broke the Quotes scan. Always set `E2E_PORT`.
- The crew checklist route is rate limited per person (429 after many ticks in a minute); the clash cases share one finished job for that reason.
- Gap: the reopen-override UI (a screen offering the override after a 409) is not covered; the web app does not offer one yet.
