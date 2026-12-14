# devops report: Redis pin and real-API CI (2026-12-14)

Branch `devops/redis-pin-and-real-api-ci`, PR #54, based on `main`.

## Changed
- `docker-compose.yml`, `docker-compose.lb.yml`: `redis:8-alpine` back to `redis:7-alpine` (Dependabot PR #52 had bumped it). Reason: CI asserts 7.x, Upstash, BullMQ and the Lua rate limiter are only verified on 7, Redis 8 changed licensing. No reason for 8 found. Compose, lb stack and both CI jobs now agree.
- `.github/dependabot.yml`: docker-compose ignores `redis` major updates (next to the `postgres` one). Other compose images stay open (minor/patch).
- `.env.example`: `RATE_LIMIT_STORE=redis` with comment (memory = tests and one local instance only; replicas must share `REDIS_URL`, `QUEUE_PREFIX`, `JWT_REFRESH_SECRET`).
- `.github/workflows/ci.yml`: `detect` outputs `real`; new `e2e-real` job (Postgres 16, Redis 7 checked for 7.x and noeviction, migrate and seed as owner, build, Chromium, API under test as `dispatchly_api` via a masked throwaway password, `e2e:real`, traces on failure). No JWT secrets in the workflow: the Playwright config generates them per run.
- `roles/devops/ci-spec.md`, `deploy-plan.md`: job, Redis policy, shared limiter, Upstash budget note.

## e2e-real stability: NOT stable, so NOT in ci-ok (non-blocking)
Three runs on this PR: all failed, 21/23, 21/23, 20/23 passed. Infrastructure steps were green every time (services, Redis check, migrate, seed, build, role switch, servers started, 20+ specs pass as the restricted role). Failures are in the specs:
- `states.spec.ts:50` "API cannot be reached": strict mode violation, `Try again` button resolves to 2 elements (all 3 runs).
- `states.spec.ts:62` "partner team's home screen" times out after 15 s (all 3 runs).
- A third that varied: `story.spec.ts:184` (runs 1 and 3, expected-to-fail spec now passes, so a `test.fail` can be removed) and `story.spec.ts:127` (run 2, element not visible, flaky).
Owner: qa (and frontend for the duplicate button). Once green 3 runs in a row, add `e2e-real` to `ci-ok.needs`.

## Verified
- `load-balancer` job (smoke through nginx with two replicas on Redis 7) passed. Integration job passed with the Redis 7.x check.

## Required secrets
None. All credentials are generated per run and masked.

## Not checked
- Upstash free-tier limit (500K commands/month) is from memory: confirm on the pricing page.

## Rollback
Revert the PR. To disable only the new job, delete `e2e-real` and the `real` output from `ci.yml` (it is not in `ci-ok`). Compose revert to 8 would also need the CI assertion and docs changed; do not.
