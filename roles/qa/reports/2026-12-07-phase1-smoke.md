# qa: Phase 1 Playwright set-up, smoke, access, flows and accessibility
**Branch:** `qa/playwright-smoke` (local commits only, not pushed). **Scope:** `apps/web` against its in-browser mock API.

## Result of the final run
`pnpm e2e` from the repo root (turbo, cold start, web server started by Playwright):
```
@dispatchly/e2e:e2e: Running 88 tests using 5 workers
@dispatchly/e2e:e2e:   10 skipped
@dispatchly/e2e:e2e:   78 passed (30.8s)
 Tasks:    4 successful, 4 total
```
Flake check, whole suite three times (`playwright test --repeat-each 3`): `30 skipped, 234 passed (1.7m)`, 0 failed.
The 10 skipped are `test.fixme` for known bugs (below). Before I made two keyboard tests deterministic they failed about 1 run in 5 under 5 workers; that is fixed and the two were re-run 12 times each, 24 of 24 passed.

## What is covered
| File | Tests | What |
|---|---|---|
| `tests/smoke.spec.ts` | 17 | Each of the 5 personas (Owner, Dana/Ashmoor, Theo/Wrenfield, Rosa/cleaner, Fernhollow/partner team): lands on `/dashboard` or `/today`, h1 matches, the rail links equal the access map exactly (Settings only for the owner; "Team", "Inquiries", "My jobs", "My invoices", "My schedule" as rendered), signed-in name shown. Role switcher moves to the new home and nav, and survives a reload. |
| `tests/access.spec.ts` | 37 | Permission-denied state for deep links (partner team on `/leads`, `/customers`, `/dashboard`; managers on `/settings`; cleaner on `/invoices`, `/leads`) and for every route in each role's denied list. Partner team: no ₱ on Jobs or Today, no Price column, API omits `priceMinor` and returns only its own jobs; a control proves the owner does see ₱. City scoping: a manager's city pill is locked, their customers share no name with the other city's, and an API contract block (customers, leads, jobs, invoices, staff) shows a forged `?cityId=` of another city still returns only the manager's own city, `/api/settings` is 403 for a manager, and the two managers' lead ids do not overlap. |
| `tests/flows.spec.ts` | 18 (2 fixme) | Mock scenarios on Inquiries (empty, error with Try again and Back to normal, slow shows loading then data, switching from the account menu). Command palette: Ctrl/Cmd+K, filter, Enter navigates, Esc closes, partner team sees only its pages. Today as cleaner: initial state, hold-to-finish by mouse, early release cancels, hold Space finishes, finish persists after reload. Jobs board keyboard move (Space, Right, Space). 375px: no horizontal scroll on Dashboard and Today. First Tab is "Skip to content" and Enter focuses main. |
| `tests/a11y.spec.ts` | 16 (8 fixme) | axe (wcag2a, 2aa, 21a, 21aa, 22aa) on Dashboard, Inquiries, Invoices, Today in light and dark, after real content loads, reduced motion on. |

Determinism: the mock moves jobs with the real clock, so every test freezes `Date` at 2026-12-07 11:30 Asia/Manila (`page.clock.setFixedTime`, timers still run) with fixed timezone and locale. No fixed sleeps; waits are on roles, text, toasts and the dnd-kit live region.

## What failed (bugs handed to frontend)
1. **Starting a job early is undone by the next refetch.** Handoff `handoffs/2026-12-07-qa-to-frontend-start-job-reverts.md`, severity medium, mock only.
   Repro: act as Rosa Quill, open `/today` before 15:00 and click "Start cleaning" on the 15:00 job. It shows "Hold to finish" and the "Job started" toast, then about a second later flips back to "Start cleaning"; a reload does the same. Same for the Jobs board (`/jobs?view=board`, keyboard-move a Booked card to Cleaning now; after reload it is Booked again).
   Cause: `apps/web/src/mocks/live.ts`, `advanceLive` resets `IN_PROGRESS` to `SCHEDULED` whenever `start > now`, on every request. A SCHEDULED job is either before its start (a manual start is reverted) or inside its window (auto-started), so a user can never start one for real. I confirmed in `localStorage` that the saved status is `SCHEDULED` after the click.
   Tests: `flows.spec.ts` "starting a job persists across a reload" and "a job moved to Cleaning now stays there after a reload", both `test.fixme`.
2. **Accessibility, three groups.** Handoff `handoffs/2026-12-07-qa-to-frontend-a11y.md`. Same result in light and dark; colour contrast passes on all four screens.
   - `aria-required-attr` (critical): column resize handles are focusable `role="separator"` with no `aria-valuenow` (Inquiries, probably every table).
   - `label-content-name-mismatch` (serious): account menu, notifications button and the "Looked after by" buttons have an `aria-label` that omits visible text (avatar initials, the "9+" badge).
   - `definition-list` and `dlitem` (serious): Dashboard KPI tiles put `div > a` and wrapper divs directly under a `dl`.
   Tests: "no violations beyond the known, handed-off ones" is active (ignores only those four rule ids, so new problems fail), and 8 strict "no violations at all" tests are `test.fixme`. When frontend fixes these, delete `KNOWN_RULES` and the `.fixme`.

No other defects found. Not bugs, worth knowing: the partner team's "My invoices" page was not checked for amounts (it is "what you'll be paid", so amounts are expected).

## Coverage gaps
- **Not verified:** anything against the real API or database. All access and city-scoping tests exercise the mock, which re-implements the rules. They prove the UI and the contract shape, not RLS.
- axe finds roughly a third of WCAG issues. Focus order, screen-reader output, zoom and reflow at 400%, and real-device touch were not checked. Only 4 of 9 screens were scanned (Calendar, Jobs, Customers, Team, Settings not).
- Chromium only. No Firefox or WebKit, no real phone.
- The demo story end to end (lead in, auto-assigned, booked, job done, invoice paid, commission, dashboard) is not covered: lead routing, commissions and Stripe payment do not exist in the web mock. The pieces that do exist (inquiries list, Today finish, board move) are covered individually.
- Create and edit forms (Add inquiry, New job, Create invoice), bulk assign, CSV export, invoice reminders and mark paid are untested.
- CI wiring not done: the workflow must run `pnpm --filter @dispatchly/e2e browsers:install` (or `playwright install --with-deps chromium`) before `pnpm e2e`. `turbo.json` `e2e` has `dependsOn: ["build"]` and passes `BASE_URL` and `CI`; with `BASE_URL` set the local server is skipped. That is a devops item; I did not touch `.github/` or `turbo.json`.
- `pnpm-workspace.yaml` got one line (`- "e2e"`) so `e2e` is a workspace package; this is outside my owned files but is required for `pnpm e2e` to find the task. Flag for review.

## What I will add when the db PR (#15) merges (not written now)
- **RLS matrix, one test per policy and per table, run as the non-superuser role:** cross-city read (manager A cannot SELECT manager B's leads, customers, jobs, invoices, staff), cross-city write (INSERT/UPDATE/DELETE rejected), cross-company read and write, subcontractor sees only assigned jobs and none of customers, payroll, commissions, internal prices, staff cannot read other staff's pay, admin sees all cities in own company only, missing or forged session settings return zero rows (fail closed). Each test also runs with RLS disabled to prove it can fail.
- **API tests** (Vitest and supertest on the real `AppModule`): lead routing (ties, no capacity, off hours), SLA reassign, dedupe, commission and payroll rules, invoice and tax totals (`invoices_total_matches`), Stripe webhook signature and idempotency, RBAC per endpoint including 403 vs 404 for another city's id, the cases listed in `handoffs/2026-12-07-backend-to-qa.md`.
- Re-point `tests/access.spec.ts` "API contract" at the real API via `BASE_URL`, and replace persona headers with real auth fixtures.
- The full demo-story E2E once routing, payments and commissions exist.

## How to run
```bash
pnpm install
pnpm --filter @dispatchly/e2e browsers:install     # once; Chromium goes to Playwright's cache, not the repo
pnpm e2e                                            # whole suite via turbo (builds web first)
pnpm --filter @dispatchly/e2e e2e -- tests/smoke.spec.ts --headed   # one file, no turbo
BASE_URL=https://preview.example pnpm e2e           # against a deployed preview (skips the local server)
```
Port 5199 by default (`E2E_PORT`). Reports: list locally, html (`e2e/playwright-report/`, ignored) on CI. Trace on first retry (retries are 1 on CI, 0 locally).
