# qa: e2e-real story flakes and the a11y cold-load flake
**Status:** done (one screen defect handed to frontend)
**Skills used (in order):** javascript-testing-patterns, playwright-best-practices, typescript-e2e-testing
**MCPs used:** none (the failures were reproduced with Playwright itself and the CI traces)
**Files changed:** `e2e/real/story.spec.ts`, `e2e/tests/a11y.spec.ts`, `e2e/real/customers-sheet.spec.ts` (new), `e2e/README.md`, `handoffs/2026-12-17-qa-to-frontend-add-customer-sheet.md`, this report. No production code was changed.

## Why e2e-real looked red
It is flaky, not broken by a commit. Run 49850528719 (PR #79) passed on attempts 1 and 2 and failed on attempt 3 with the same code. Two independent problems in `story.spec.ts`, both in the test, plus one real but separate screen defect found on the way.

### 1. `story.spec.ts` "another city's manager can open neither the inquiry nor the customer" (shared link): test determinism, not a product defect
- The app does react to `history.pushState` + `popstate`: the CI trace of run 49782151976 shows `GET /customers/<id>` (404) fired right after the link, i.e. the drawer opened and asked for the record.
- Cause: the search box writes `?q=` to the URL 200 ms after typing stops (`SearchInput` in `data-table/toolbar.tsx`), through a router `replace` navigation. The test typed the search and followed the link straight away (its only wait, "no cell with this name", is true for an empty list, so it proves nothing). On a slow runner the pending replace finished after the link and overwrote the address with `?q=...`, so the drawer closed. The final CI page showed `?q=` and no dialog.
- Reproduction: with a 10x or 14x CPU throttle on the page, the old sequence failed 8 of 8 times (final URL `/customers?q=Quinn+Qa123`); at 4x it passed. The new sequence passed 8 of 8 at both 10x and 14x.
- Fix: wait until the URL carries `q` and the "No customers match" cell is on screen, then follow the link, then also assert the URL keeps `open=<id>`. The security assertion (another city's manager gets "You can't open this customer") is unchanged.

### 2. `story.spec.ts` "the cleaner's list ... does not repeat the first owner's routing text": test determinism, not a leak
- The failing line was `getByText(/\bGina\b/)` expected 0, received 1. Gina Fajardo is the city manager of Santa Aurelia and a routing candidate (weight 3). When the round-robin picks her as first owner, she is also the person the test makes hand the inquiry over and mark first contact. The one match is the attribution of the "First contact made." line: `Just now · Gina Fajardo` (who did it), shown to the new owner. It is not the first owner's routing text.
- Who is picked first depends on the clock (working hours) and on how many leads each person holds, so it changed between CI runs. On a freshly seeded database today (11:50 Manila) the first owner was Gina 6 of 6 times and the old test failed 6 of 6. With Gina taken out of the round-robin (`routingWeight` 0, local database only) the first owner was Ronnie Lumibao and the old test passed 3 of 3: that is what "green on Dec 16" was.
- No leak: the API filter `staffMaySeeEvent` (D2, PR #56) is in place. Proof that the new assertions still bite: I temporarily made that function return `true` for every event on my local checkout (reverted, not committed); the new test then failed 3 of 3 with `event text: Assigned to Gina in 0s. The only available person for this city and service. Skipped: Ronnie (at capacity 11 of 11), Bea (at capacity 7 of 6).`
- Fix: the test now waits for the "What happened" list, then checks the body of every line for the first owner's name and for routing words (Skipped, at capacity, round-robin, Picked by, previous owner, Moved from, Reason:), checks every attribution too, and checks the rest of the drawer. The only thing allowed is the attribution of the "First contact made" line when the first owner is the same manager who made the contact in this story. The previous check was also weak (it could pass before the list had loaded); the wait fixes that. The name is recorded as a `first owner` annotation.

### 3. A third flake, found while repeating: a real screen defect (frontend)
- In one of 8 repeats the merge step timed out: the "Add customer" sheet was gone before its button could be pressed. Reproduced outside the story (1 of 30). Deterministic repro: hold back page 2 of `GET /customers` by 2.5 s, press "Add customer" and type; when the list lands the sheet closes and the text is lost (`CustomersHeader`, which owns the sheet, is rendered in both the loading and the loaded branch, so React replaces it).
- Test side: the merge step now waits for the Customers table before opening the sheet.
- Handoff: `handoffs/2026-12-17-qa-to-frontend-add-customer-sheet.md`. `e2e/real/customers-sheet.spec.ts` is a `test.fail` (expected failure; turns red when fixed).

## a11y `tests/a11y.spec.ts:88` "Inquiries: no violations at all" (light)
- Cause: the first page load of a CI run is cold and the readiness wait used the 7 s default of `expect` (CI took 10.9 s for that test, 27 s on its retry). The failure is in the readiness wait (`row.nth(2)`), never in axe.
- Reproduction: no failure on my machine even with a cold Vite cache and 24 busy processes; a 12x CPU throttle on the page reproduced the exact error (`Timeout: 7000ms`, `getByRole('main').getByRole('row').nth(2)`): 2 of 6 light-mode runs failed. After the change: 24 of 24 passed at 12x and 24 of 24 at 16x (light and dark, 3 repeats), and 24 of 24 unthrottled.
- Fix: the readiness waits (all four screens, light and dark) use `expect.configure({ timeout: 30_000 })`, and the tests get a 90 s timeout. They still return the moment the content is there. The axe scan and its `toEqual([])` are untouched.

## Verified (counts)
| What | Before | After |
|---|---|---|
| Story on a freshly seeded DB, first owner = city manager (6 runs) | 0 passed, 6 failed (test 10) | 6 passed, 0 failed |
| Story, first owner = a cleaner (3 runs, manager out of the round-robin) | 3 passed | 3 passed |
| Shared-link sequence, 10x and 14x CPU throttle (8 runs each) | 0 of 16 passed | 16 of 16 passed |
| Story, 12 repeats on one database (168 tests) | not run | 168 passed |
| Whole real project, fresh seed, 3 runs | n/a | 43 passed, 4 skipped (Redis binary absent), the expected `test.fail`; 0 failed, 3 of 3 |
| a11y under 12x CPU throttle (light, 3 repeats) | 10 passed, 2 failed | 24 of 24 (light and dark) at 12x and at 16x |
| a11y unthrottled, 3 repeats, own port | n/a | 24 passed |
| Leak mutation (staff filter off, local only) | n/a | new test fails 3 of 3 |
Before the table wait was added, 1 of 111 story tests (an 8-repeat run) failed on the Add customer sheet; since then 0 failures in 21 full story runs and 3 full real-project runs.
`tsc --noEmit` in `e2e` and `pnpm lint`: clean.

Setup used (all removed afterwards): own Postgres 16 and Redis 7 containers on 55432 and 56379, API on 3399, web on 5398 (`--bypass-lock`, because another Vite holds the project lock), mock suite on 5391. The API ran as `dispatchly_api` like CI.

## Not verified
- The real GitHub Actions runner: I cannot run it, so the CI result of this PR is the final proof. Slow-runner behaviour was simulated with CPU throttling in the page.
- The a11y flake could not be reproduced without throttling, so its cause is inferred from the CI timings plus the throttled reproduction.
- The first-owner branch for a cleaner was run with the manager removed from the round-robin by editing my local database; I did not change the clock.
- Nothing changed for the `redis.spec.ts` suites (skipped here, no `redis-server` binary).
