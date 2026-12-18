# 2026-12-18 CI follow-ups

Branch `devops/ci-followups`, one PR on `main`. `.gitleaksignore` untouched. No new actions, no secrets.

## 1. Redis-backed e2e specs (`e2e-real`)
- `.github/workflows/ci.yml`: added `uses: ./.github/actions/setup-redis-server` before "Run real-API Playwright project". The action installs redis-server 7.x without starting it (6379 stays with the service container) and exports `REDIS_SERVER_BIN`, which `e2e/real/redis.spec.ts` reads.
- First run of this PR failed on purpose-built guard: the existing action installed redis-server via apt, which on the runner image is **Redis 8.0.5**, and its 7.x version check refused it. The e2e-real job therefore also would have exercised Redis 8 (not what we ship). Fixed by rewriting `.github/actions/setup-redis-server/action.yml` to build 7.2.13 from the official tarball (sha256 verified against redis/redis-hashes), cached with actions/cache (pinned SHA), same `REDIS_SERVER_BIN` output. Cold build about a minute, cached after.
- Proof (PR #90, run 50323249897): redis-server v=7.2.13; `real/redis.spec.ts` 4 of 4 passed (tests 48-51), real-API project 110 passed, 0 skipped.

## 2. Race check (SEC-34)
- New step "Race check (SEC-34, real Postgres 16)" at the end of the `integration` job (after `pnpm test:integration`). It creates a separate database `dispatchly_race` on the service Postgres, migrates and seeds it as owner, then runs `prisma/race-check.ts`. The script exits non-zero when both racing bookings commit, so a regression fails `integration`, hence `ci-ok`.
- Proof: same run, output `OK: the second booking was refused; only C and the overridden B remain, A was not booked`. Runs on every PR (the integration job is not path-filtered). Own database, because the script commits rows and leaves an append-only audit row.

## 3. Dependabot
- `.github/dependabot.yml` (npm): ignore `version-update:semver-major` for `@types/node`, `redis`, `ioredis`, `bullmq`, `pg`, `@types/pg`. `ioredis` added on top of the list because it is the client the API uses. Minor/patch stay in the existing `npm-minor-patch` group. Security updates are a separate Dependabot feature; check Settings > Code security that they are on.
- Note: only `@types/node` (web `^26`, api/db/e2e `^22`), `bullmq` and `ioredis` are direct deps today; `redis`, `pg`, `@types/pg` are not, so those rules are guards for the future.

## 4. effect override (GHSA-7589-6fvf-x4pw)
- `pnpm-workspace.yaml`: `overrides: "@prisma/config>effect": ">=3.22.1 <4"`. Scoped to the one path that pulls it. A plain `effect: ">=3.22.1"` jumped to effect 4.2.1 and rewrote the optional `effect ^4` peer of `@hookform/resolvers`, so it was rejected.
- Lockfile diff (`pnpm-lock.yaml`, +7 -4): new `overrides:` block; `effect@3.21.0` -> `effect@3.22.6` (resolution entry, the `@prisma/config` dependency line, and the snapshot). Nothing else moved (`fast-check`, `pure-rand` stay as effect 3.22.6 still depends on them).
- `pnpm audit --prod --audit-level high`: "No known vulnerabilities found" (exit 0).
- `pnpm audit --audit-level high` (the non-blocking full audit): 1 high left, `deepmerge-ts` < 8.0.0 (GHSA-ggr8-5vv4-36mx), 4 paths via prisma > @prisma/config. The owner dismisses it.
- `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm typecheck`, `pnpm test` all pass locally (api: 459 tests).
- Remove the override when Prisma ships a release that depends on effect >= 3.22.1.

## 5. e2e-real stability (not added to `ci-ok.needs`)
Runs of `ci.yml` since #83 merged (2026-12-17 04:14Z), job `e2e-real`:
- Green: #83 push, #74 push, #82 push, qa/phase3-closeout PR, then a failure streak 12-17 08:52 to 10:19 (before #88), then green: #88 PR, #88 push (main), #89 PR, #89 push (main).
- Consecutive green since the #88 fix: 4 runs (2 PR + 2 main). Consecutive green on main only: 2 (#88 and #89 merges). Threshold is 3 on main, so `ci-ok.needs` is unchanged. Cancelled runs (superseded) ignored.
- All of these predate the redis-server wiring, so the streak restarts in meaning once this PR merges.

## Required secrets
None.

## Roll back
Revert the PR. Individual parts: drop the redis action step, the race-check step, or the `ignore:` block; remove the `overrides:` block in `pnpm-workspace.yaml` and run `pnpm install` to restore `effect@3.21.0` (and the advisory).

## PR
#90, all checks green incl. ci-ok, e2e, e2e-real, integration, load-balancer, secret-scan, dependency-review.
