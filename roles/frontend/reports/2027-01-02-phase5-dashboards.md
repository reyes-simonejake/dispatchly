# Phase 5: dashboards and ad results (frontend)

## Screens
- Overview (`/dashboard`): now reads `GET /insights/overview`, with city, service and period filters kept in the address. Adds city and service comparison, a note for finished jobs with no price, and a week-by-week table beside the chart.
- Ads (`/dashboard/ads`): return per peso, then cost against money earned for each campaign, cost per person and booking, and the reason wherever a cost is not known.
- Ad costs import (`/dashboard/ads/import`, owner only): CSV read and checked in the browser, sent in parts, sample file.
- Conversion export (dialog on Ads, owner only): Google Ads or Meta file.
- Jobs and crew (`/dashboard/operations`), Money owed (`/dashboard/money`).
- Every table downloads as CSV. The demo API computes all of it with the shared helpers under the same access rules.

## Checks
- Typecheck, lint, build, contrast (68 pairs, 0 failing): pass. Web unit tests: 181 pass.
- Demo e2e: full run with 4 workers gave 277 passed and 8 timeouts in `invoices.spec` and `pay.spec`, on a heavily loaded machine (load average about 40). Those two files then passed 59 of 59 with 1 worker and a 120 s timeout.
- CI: demo `e2e` passes. `e2e-real` has 157 passed and 2 failed (see For other roles).
- axe (WCAG 2.2 AA) on all five screens and the revenue table, light and dark, 1440 and 360 px: no violations.
- Screenshots reviewed with the repo's Playwright; the Playwright, Context7 and shadcn MCP servers did not connect. No new shadcn components were added.

## Not tested
- Against the real API: no database or containers were started.
- The Google Ads and Meta column layouts have not been checked against the platforms' current upload templates. Meta's `fbc` uses the job's finish time, because the click time is not stored.
- Screen readers, and real touch devices.

## For other roles
- QA: `/dashboard` is now connected in real mode, so the owner and city managers land there after sign-in. Both tests at `e2e/real/session.spec.ts:93` and `:107` still expect Inquiries after the next person signs in (`signInNextPerson`, lines 87 to 89). They need to expect the dashboard, or open Inquiries first. No e2e specs yet for the new screens.

## Security review fixes
- SEC-91: a row with more or fewer cells than the first line, an unknown column, an unclosed quote or a line break inside a cell is refused. The file must name only the five columns and write every cell, empty ones included.
- SEC-92: requests are tied to the session they started in. Sign-out or another sign-in aborts them, and they are not retried or delivered. The logout call is exempt.
- Import parts are split by UTF-8 size (28,000 bytes) as well as by row count.
- Checks: typecheck, lint, build and 194 web unit tests pass. Demo e2e (smoke, access, flows, data-modes, a11y, pay, invoices, phase3) 233 passed with 2 workers.
