# QA report: web app against the real API (2026-12-12)

Branch `qa/real-api-smoke`, based on main `5c169cb`. First time the web app ran against the real NestJS API (mock layer off, `VITE_USE_MOCKS=false`, `VITE_API_URL` set).

## Setup
No Docker daemon. Throwaway PGlite behind its socket server (all repo migrations applied, then `pnpm --filter @dispatchly/db seed`) and a Redis 7.2.4 binary, both on free ports, API with the queue worker on, web on Vite dev. I stopped only my own servers. Not real Postgres 16: expect a CI round before trusting it there.

## Explored by hand (Playwright MCP), then automated
Worked: sign-in for admin, manager, cleaner and partner team; `/book?utm_source=google&utm_medium=cpc&utm_campaign=...&gclid=...` (all four reach the API and show as source and "Google ad click" in the drawer); the lead is in an already open inbox within one poll and routed with a reason, candidates and a reply timer; "Choose someone else" with a reason; "Mark as replied" stops the clock; customer record with "Where they came from"; "Add customer" and "Merge a duplicate"; other city's manager gets "You can't open this inquiry / customer"; a cleaner only sees own leads; refresh, expiry, reuse warning, sign out; the public form 429; an unreachable API.

## Added
- `e2e/playwright.real.config.ts`, `e2e/fixtures/real.ts`, `e2e/real/{story,session,states}.spec.ts`, script `e2e:real` (opt-in; `pnpm e2e` and its 132 mock specs are unchanged).
- `apps/api/test/unit/routing-decision-int4.test.ts` (one normal test, one `it.fails` for B2).
- README section in `e2e/README.md`; handoffs `2026-12-12-qa-to-{backend,frontend,devops}-real-api*.md`.

## Results
| Run | Result |
|---|---|
| `pnpm e2e` (mock), `E2E_PORT=5392 VITE_USE_MOCKS=true` | 132 passed |
| `e2e:real` on main API, three consecutive runs on one database | 23 passed (4 of them `test.fail`), 0 failed |
| `e2e:real` with `REAL_API_DIR` = PR #43 build (`0c985ca`) | 22 passed, 1 "expected to fail, but passed": the merge 500 (B1) is fixed |
| API unit file | 1 passed, 1 expected fail |

## Defects (owner, severity; details in the handoffs)
| # | Sev | Owner | What | #43 |
|---|---|---|---|---|
| B1 | High | backend | `GET /customers/:id` 500 after a merge (merge note id is not a valid UUID) | fixes it |
| B2 | Medium | backend | Leads older than 24.8 days can never be routed (INT4 `decidedInMs`); seeded demo leads stay "New" forever | no |
| B3 | Medium | backend (+frontend copy) | Hourly intake 429 has no `Retry-After`; CORS exposes none | no |
| F1 | Medium | frontend | Partner team lands on a permission-denied loop | n/a |
| F2 | Low | frontend | Cleaner sees the first owner's routing text under their own name | n/a |
| F3 | Low | frontend | "Live, Updated just now" while the API is down | n/a |
| F4 | Low | frontend | Previous user's `?q=` and `?open=` survive sign-out | n/a |
| F5, B4 | Low | frontend, backend | Copy and duplicate timeline lines | n/a |

Isolation held everywhere I looked: no 403-vs-404 leak between cities (404 on lead get, contact, reassign, customer get, timeline, notes), cleaners 404 on leads they do not own and never see the manager's reason, partner team 403, anonymous 401.

## Not done / gaps
- Real Postgres 16 and GitHub Actions: not run. CI wiring is handed to devops.
- A lead that genuinely breaches its SLA through the form (reassign by the sweep, "Notified" note) is not covered: the clock only starts at 08:00 for a night lead and the seeded breached ones hit B2. Needs a clock hook or a short SLA setting.
- Redis outage then recovery (sweep picks the lead up) not tried against the browser.
- Reload signs the user out (tokens in memory, known); not a defect, not tested beyond the sign-in screen.
- Reassign "Choose someone else" lists come from the lead's candidates; the web's city and service names come from the newest 100 leads (`GET /reference` and the public widget catalogue exist only on #43 and are not used by the web yet).
- Axe only on sign-in and the inbox in dark mode at 1440 px; no mobile viewport pass on the real screens.
