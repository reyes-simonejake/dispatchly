# e2e

Owner: **qa**. Playwright tests that run the web app against its in-browser mock API (MSW) (`tests/`, no database or API server needed), plus an opt-in project against the real API (`real/`, see below).

```bash
pnpm install
pnpm --filter @dispatchly/e2e browsers:install   # Chromium, into Playwright's default cache (once)
pnpm e2e                                          # root: turbo runs the e2e task
pnpm --filter @dispatchly/e2e e2e                 # same, without turbo
pnpm --filter @dispatchly/e2e e2e -- tests/smoke.spec.ts --headed
```

- Playwright starts the web app itself on port **5199** (`E2E_PORT` to change) and reuses a running one outside CI.
- `BASE_URL=https://... pnpm e2e` skips the local server and tests that URL (CI preview).
- Time is frozen to 2026-12-07 11:30 Asia/Manila in every test (`fixtures/test.ts`), because the mock moves jobs with the real clock.

## Layout
```
playwright.config.ts   Chromium, webServer, list reporter locally, html on CI, trace on first retry
fixtures/personas.ts   the five demo personas, their expected nav and denied routes, localStorage seeding
fixtures/test.ts       `test` with `persona`, `scenario` and `theme` options: test.use({ persona: "staff" })
tests/smoke.spec.ts    each persona lands on the right home screen with the right nav
tests/access.spec.ts   permission-denied deep links, no pricing for partner teams, city scoping
tests/flows.spec.ts    mock scenarios, command palette, Today checklist gate, jobs board, 375px, skip link
tests/phase3.spec.ts   Phase 3 on the mock: public quote, board DONE gate, clash and override, crew phone view, photo limits, no pricing for crew
                       (skips itself on a checkout without the Phase 3 web UI)
tests/a11y.spec.ts     axe on Dashboard, Inquiries, Invoices, Payments, Check the books, Quotes and Today, light and dark
tests/payments.spec.ts Phase 4b payment screens: demo step 7, pay link, demo customer pays, record, payments list, refunds, disputes,
                       books, open items, roles, keyboard, axe, 360px (real-API twin: real/payments.spec.ts)
tests/pay.spec.ts      Phase 4c pay screens: build, approve (also a changed total), own pay, adjustments, mark paid, rules, partner amount,
                       My pay without rates or prices, city scope, axe, 360px (real-API twin: real/pay.spec.ts)
tests/invoices.spec.ts Phase 4a invoice screens: tiles, tabs, search, paging, overdue first, create from a finished job (quoted, no quote,
                       existing), send (0 to 90 days), void, the customer's printed copy, 360px, managers only and city scope
fixtures/invoices-mock.ts  mock helpers: API calls as a persona, finished jobs for the three create paths, a voided invoice
fixtures/shared.ts     the contract's own money rule (`computeInvoiceTotals`) imported from source, so tests never carry a second copy
```
`tests/insights.spec.ts` (Phase 5) covers the four dashboard screens on the demo API: every total on screen, in the API answer and in the CSV files,
filters in the address and with the back button, city scope and roles, ad cost import, conversion export, empty, error and slow states, axe, 360 px and
keyboard. Its real-API twin is `real/insights.spec.ts`: the same, plus totals worked out from the raw rows with its own SQL (fixed 2026 dates, because the
seed's history is around March to June 2026) and the owner-to-city-manager switch of demo step 11. One `test.fail`: a long campaign name at 360 px.
`fixtures/csv.ts` reads downloaded files.
`tests/phase3.spec.ts` also covers the reopen-with-a-reason dialog (board and job sheet), real mouse drags on the calendar and the jobs board, and the
"I'm finished waits for the last tick" regression on the slow-server scenario.

A test that exposes a real bug is marked `test.fail` (it passes while the bug exists and turns red the day it is fixed) with the reason and a handoff in `handoffs/`. D1 to D4 were fixed and their tests are normal tests. Open: P4B-S1 to S6 in `tests/payments.spec.ts` (`handoffs/2026-12-25-qa-to-frontend-phase4b-screens.md`). Run with a free port: `E2E_PORT=5391 VITE_USE_MOCKS=true pnpm e2e`.

## Real-API project (opt-in)
`pnpm e2e` never touches it. It starts the built NestJS API and the web app with the mock layer off (`VITE_USE_MOCKS=false`) and walks
Phase 2: booking form with utm and gclid, routed inquiry in an already open inbox, reassign, first contact, customer record, merge,
city and role isolation, sign-in errors, refresh, expiry, refresh reuse, sign out, the public-form limit and an unreachable API.

```bash
# once: a migrated and SEEDED Postgres, and a Redis (docker compose up -d --wait, or any throwaway ones)
export DATABASE_URL=postgresql://...   # the API's login (dispatchly_api, or any login that can SET LOCAL ROLE dispatchly_app)
export DIRECT_URL=$DATABASE_URL        # for the seed only
export REDIS_URL=redis://127.0.0.1:6379
pnpm --filter @dispatchly/db migrate:deploy && pnpm --filter @dispatchly/db seed
pnpm --filter @dispatchly/shared build && pnpm --filter @dispatchly/api build
pnpm --filter @dispatchly/e2e e2e:real
```
- Ports: API 3399, web 5398 (`REAL_API_PORT`, `REAL_WEB_PORT`). JWT secrets are generated per run (set `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` to pin them).
- `REAL_API_DIR=/path/to/other/checkout/apps/api` tests another build (for example a PR branch) with this web app.
- Visitors, phone numbers and campaigns are random per run, and each browser context gets its own `X-Forwarded-For` (the API runs with
  `TRUST_PROXY=1`), so reruns on the same database do not hit the sign-in or public-form limits. Seed users share the documented demo password.
- The specs run in order on one worker (the story is one flow). Expected-defect specs use `test.fail` and say which handoff or report they belong to (D1 and D2 were fixed in PR #56).
- `pay.spec.ts` (Phase 4c): pay runs, statements, partner amounts, rules and My pay, with every figure compared to the API. It skips itself when the API has no `/pay-runs` route. It approves the seeded May drafts of Santa Aurelia, so it needs a freshly seeded database.
- `phase3.spec.ts` is the Phase 3 story over HTTP on the real API (quote, accept, book, reschedule, double booking 409 and audited override, DONE gate, photos, who must not see pricing); one screen test skips until PR #62 is merged. It uses far-future working days, so reruns on one database do not clash.
- `customers-sheet.spec.ts` holds the customers list request at a gate while the Add customer sheet is opened and typed in, then releases it: the sheet must stay open with its text (defect fixed in PR #87, no expected-failure marker left).
- `quotes.spec.ts` also covers the discount reason and the quote address (PR #85): the 422 and 400 codes, the same 422 for every foreign address, the cleaner's 403s and no access notes, PATCH on a draft, `quote_frozen`, and the booking defaulting to the quote's address (`address_required`). Its mock-mode screen cases come with the frontend PR.
- Slow-runner check: `E2E_CPU_THROTTLE=10 pnpm --filter @dispatchly/e2e e2e:real` slows every browser page 10 times (Chrome CPU throttling). Unset it for normal runs.
- Jobs that a test later reopens are booked in a slot where the partner person has nothing else (`freeWorkingStart` in `fixtures/jobs.ts`); a random slot can collide with another test's job or an earlier run's, and the reopen then answers 409.
- The first owner of the story's inquiry is whoever the round-robin picks, and the city manager takes part in it. It depends on the time of day (working hours) and on how many leads people already hold, so `story.spec.ts` must not assume it is a cleaner. It records the name as a `first owner` annotation.
- `site-window.spec.ts` is SEC-32 over HTTP: the crew (STAFF and partner team) see a job's address from 24 h before it starts until 48 h after it is finished or cancelled; outside that the job is a 200 with `address: null` and `site.visible: false`. Jobs are booked relative to now through the API; only the "48 hours after" rows move times, as the database owner (`DIRECT_URL`, falling back to `DATABASE_URL`) in `fixtures/jobs.ts`.
- `reopen.spec.ts`: reopen needs a reason (400 otherwise), crew 403, audit row with the reason and the old finish time, and the dialog on the board and the job sheet. One `test.fail` (reopen of a never-started job answers 200 and starts it): `handoffs/2026-12-16-qa-to-backend-reopen-scheduled.md`.
- `crew-screens.spec.ts`: the address window on the phone screens, the start, tick and finish flow, and the regression for "I'm finished" opening before the last tick is saved (the save is held with `page.route`, no sleeps). Both tests wait for "I’m finished" to exist (Start answered) before ticking: a tick made while Start is still answering is overwritten by Start's answer (CI flake on PRs #87 and #97). The screen side (Start's answer undoing a tick still being saved, fixed in PR #104) has its own test with Start's answer and the tick's save held (`handoffs/2026-12-19-qa-to-frontend-start-answer-reverts-tick.md`). A "--repeat-each" run hits the per-account sign-in limit after about 10 repeats; flush the throwaway Redis between batches.
- `manager-screens.spec.ts`: real mouse drags on the calendar (move, clash, "Choose another time", "Book anyway" with a reason) and the jobs board, a booking from the sheet, and the regression for the sheet being wiped when the job list finishes loading (the list is held back with `page.route`).
- `fixtures/jobs.ts`: API helpers (sign in, accepted quote, booked job at any time, crew finishing a job) and the owner connection used to move times and read audit rows.
- Pointer drags use `page.mouse` in several steps (the calendar uses window pointer events, the board uses dnd-kit's PointerSensor with a 6 px activation distance); the calendar test waits for a block to stop sliding before grabbing it.
- `invoices.spec.ts` (Phase 4a, PR #92 and #97) over HTTP on the real API plus one screen walk: create from a quoted job (lines, discount reason and totals equal the quote and `computeInvoiceTotals`), 409 `job_has_invoice` (names the first) and `job_not_done`, 422 `invoice_lines_from_quote`, send (0, 7 default, 14, 90 days exactly; 91 is 400), void (3 to 500 characters, final, 409 once paid), STAFF and partner team 403, other city 404 (same body as unknown), the seed (part-paid with a deposit, overdue filter, paging bounds) and the screens (Create invoice, preview without the discount reason, Send, Void, `Open INV-`). Every finished job is made from its own address (`ownAddress()`): a job takes about twenty calls and the per-address limit is 240 a minute. A job with no quote cannot be made over the API (every booking has one), so `job_has_no_quote` stays with the backend integration tests.
- `redis.spec.ts` starts its own Redis and two API replicas behind a small round-robin balancer (no Docker) to check the shared limit, the 503 while Redis is down and the recovery. It skips unless `REDIS_SERVER_BIN` points at a `redis-server` binary. It stops only what it started.
- `payments.spec.ts` (Phase 4b) needs no Stripe keys: cash and cash refunds, the 503 for every card action, books against the payments list, city scope, open items and a dispute. Pay link, open item and dispute rows the API cannot make without Stripe are written as the owner (`DIRECT_URL`). The web app and API are on different origins on purpose, so a header CORS does not allow fails here. Each run invoices its own jobs.
