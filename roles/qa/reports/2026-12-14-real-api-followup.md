# QA report: real-API follow-up (2026-12-14)

Branch `qa/real-api-followup`, based on main `faed6af` (PRs #46 to #49 and #52, #53 merged). Tests and docs only; no application code changed.

## Setup
No Docker daemon. Throwaway PGlite (all 30 migrations, then the seed) and Redis 7.2.4 binary on free ports; API built from this checkout; web on Vite. Playwright browser re-installed after the dependency bump. I started and stopped only my own processes.

## Changed
| Item | Change |
|---|---|
| F1 | `states.spec.ts`: partner team lands on `/welcome`, "There's nothing here for your role yet", Sign out works. `test.fail` removed |
| F2 | `story.spec.ts`: cleaner sees "Assigned to you by a manager" and not the manager's reason. `test.fail` removed. The check that nothing waited for before asserting absence was a race; fixed |
| B3 | `states.spec.ts`: hourly 429 has `Retry-After` (1 to 3600) and the form says "try again in ... hour" (not "about a minute"). `test.fail` removed |
| B2 | already a normal test (API unit file) |
| F4 | `session.spec.ts` (2 tests): after sign-out, and after a session ended with an inquiry open, the next person gets no `?q=`, no `?open=`, empty search, no drawer |
| F3 | `states.spec.ts`: API aborted, the pill reads "Offline" with "Try again", "Live" is gone; after Try again it is Live again. The old "API cannot be reached" test now scopes its Try again to the page body (the pill has one too) |
| Shared limit | `redis.spec.ts` (new, 4 tests, own Redis and two replicas behind a round-robin balancer written in node, no Docker): 70 refreshes through both replicas give exactly 60 allowed then 429; both replicas serve; Retry-After agrees; Redis stopped: `POST /leads` 503 `rate_limit_unavailable` + Retry-After, sign-in still limited per replica and never 500, sign-in works, `/health` 200; Redis started again: form reopens within seconds and the 60 limit is shared again. Skips unless `REDIS_SERVER_BIN` is set |
| New | `seeded.spec.ts` (`test.fail`, open defect D1) |

## Results
| Run | Result |
|---|---|
| `e2e:real`, three consecutive runs, one database | 31 passed each (2 of them expected failures, see below), 0 unexpected |
| mock suite (`E2E_PORT=5392 VITE_USE_MOCKS=true pnpm e2e`) | 132 passed |

## Defects still open (markers kept)
| # | Sev | Owner | What | Test |
|---|---|---|---|---|
| D1 | High | db, backend | `GET /leads/:id` is 500 for 58 of 60 seeded leads (a manager's list): seeded routing decisions have no `candidates[].openLeads`, the detail contract needs it. The demo inbox rows cannot be opened with the real API | `seeded.spec.ts` |
| D2 | Low | frontend, backend | F2 only fixed the routing panel: the cleaner's "What happened" list and `events` / customer timeline still carry the first owner's "Assigned to Ronnie ... Skipped: Bea (at capacity)" text. The manager's reason is not leaked | `story.spec.ts` "the cleaner's list of what happened ..." |

Handoffs: `handoffs/2026-12-14-qa-to-backend-db-real-api-followup.md`, `handoffs/2026-12-14-qa-to-frontend-backend-real-api-followup.md`.

## Not done / gaps
- Real Postgres 16, GitHub Actions and the nginx balancer (`deploy/lb/smoke.sh`): not run (no Docker). The balancer in `redis.spec.ts` is a stand-in that proves the API side only.
- Redis-down was tested at API level through the balancer, not in the browser form.
- The device hourly wait after an API restart (600 s fallback, backend report) is not covered.
- A lead breaching its SLA through the form, and mobile viewports on the real screens, remain uncovered.
- The `redis.spec.ts` tests need a `redis-server` binary; CI with a Redis service container cannot stop it, so there they skip unless devops provides the binary path.

## Devops CI findings (PR #54, `e2e-real` job on Postgres 16 + Redis 7)
1. "Try again" strict-mode violation: the live pill now has its own "Try again" while the page shows an error, so two buttons is by design. Locator scoped to the page body (already in this PR).
2. Timeout at the old `states.spec.ts:62`: that was the partner-team test on the F1 redirect loop; it passes now.
3. `test.fail` that began to pass: the F2 marker, removed.
4. Flaky "not visible" in the other-city test: the click after closing the drawer raced the sliding sheet; it now waits for the dialog to be gone.
Real-API project after these: 31 passed, three consecutive local runs. I could not run it on Postgres 16 here; the CI job only runs once #54 is merged.
