# CI specification

Owner: devops. Workflows: `.github/workflows/ci.yml`, `.github/workflows/security.yml`. Shared setup: `.github/actions/setup` (pnpm from `packageManager`, Node from `.nvmrc`, pnpm store cache, `pnpm install --frozen-lockfile`).

## Flow

```mermaid
graph TD
  T[PR to main / push to main] --> L[lint] & TC[typecheck] & U[unit] & D[detect]
  L & TC & U --> B[build]
  L & TC & U & D --> I{test:integration defined?}
  I -->|yes| IT[integration: Postgres 16 (same major as Neon and docker-compose) + Redis 7 services, migrate, test]
  I -->|no| S[skipped]
  L & TC & U & D --> LB{API or stack files changed?}
  LB -->|yes| LBT[load-balancer: validate config, build image, migrate, smoke]
  L & TC & U & D --> RE{API, web, e2e, shared or prisma changed?}
  RE -->|yes| RET[e2e-real: Postgres 16 + Redis 7, migrate, seed, API as dispatchly_api, Playwright real-API project. NOT in ci-ok]
  B & IT & S & LBT --> OK[ci-ok: single required check]
  T --> DR[dependency-review, PR only] & GL[secret-scan: gitleaks, full history]
```

## Jobs

| Job | Purpose | Needs | Timeout |
|---|---|---|---|
| lint / typecheck / unit | `pnpm lint`, `pnpm typecheck`, `pnpm test` (Turbo, only packages that define the task) | none | 10 / 10 / 15 min |
| build | `pnpm build` | lint, typecheck, unit | 15 min |
| detect | sets `integration=true` if any workspace `package.json` has a `test:integration` script | none | 5 min |
| integration | generates masked `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` per run, asserts Redis is 7.x with `noeviction`, `pnpm db:migrate:deploy`, runtime-role check (SEC-08), then `pnpm test:integration` against Postgres 16 + Redis 7 service containers | lint, typecheck, unit, detect | 20 min |
| e2e | SEC-09 step (production `vite build` without the mock flag: no `mockServiceWorker.js`, no `setupWorker` / `dispatchly.mock-data-mode` / `x-demo-persona` in `dist/assets`, fails the job on a hit), then `pnpm e2e` (Playwright Chromium, web on its mock API, `VITE_USE_MOCKS=true`); report and traces uploaded on failure. Runs on push/dispatch, and on PRs only if web, e2e, shared or build-config files changed | lint, typecheck, unit, detect | 25 min |
| load-balancer | `deploy/lb/lb.sh validate` (both compose files, `nginx -t`), `up` (image build, migrate step, 2 replicas + worker + nginx), `smoke` (health, both replicas serve, no extra published ports, headers, 413, forged `X-Forwarded-For`, failover, edge 429). Throwaway secrets generated in the runner. On PRs only if API, shared, prisma or stack files changed | lint, typecheck, unit, detect | 20 min |
| e2e-real | Opt-in real-API Playwright project (`pnpm --filter @dispatchly/e2e e2e:real`). Postgres 16 + Redis 7 services (Redis 7.x and `noeviction` asserted), `db:migrate:deploy` and `seed` as the owner, API and shared built, Chromium installed, then the API under test logs in as `dispatchly_api` (throwaway masked password; `DATABASE_URL` overridden for the test step only). JWT secrets are generated per run by the Playwright config, none set in the workflow. Traces uploaded on failure. Runs on push/dispatch and on PRs touching `apps/api/`, `apps/web/`, `e2e/`, `prisma/`, `packages/shared/` or build config. **Not in `ci-ok` (non-blocking)**: it failed 3 of 3 runs on PR #54 for reasons in the specs, not the pipeline (see report 2026-12-14). Add it to `ci-ok.needs` once qa has it green three runs in a row | lint, typecheck, unit, detect | 25 min |
| ci-ok | fails unless every needed job is `success` or `skipped` | all above | 2 min |
| dependency-review | blocks PRs adding deps with high/critical advisories or GPL/AGPL licences | none | 5 min |
| secret-scan | gitleaks over full git history | none | 10 min |
| no-local-storage | fails if any tracked file is under `.data/` or `uploads/` (SEC-37; catches `git add -f` past `.gitignore`) | none | 2 min |

## Why parallel jobs and not one job

Each job repeats checkout + cached install (~15–30 s with a warm pnpm store). In return: lint, type and test failures show as separate checks, they all report in one run instead of stopping at the first, and wall-clock time is the slowest job instead of the sum. The repo is public, so Actions minutes are free. Build and integration wait for the cheap checks so a lint error doesn't burn a Postgres container.

## Contracts for other roles

| Script (in a workspace package) | Run by | Env available |
|---|---|---|
| `lint`, `typecheck`, `test` | CI parallel jobs | none (unit tests must not need DB/Redis) |
| `build` | CI build | `VITE_*`, `NODE_ENV` (hashed into Turbo cache key) |
| `test:integration` | CI integration job | `DATABASE_URL`, `DIRECT_URL` (both the Postgres owner in CI), `REDIS_URL=redis://localhost:6379`, `QUEUE_WORKER_ENABLED=false`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (generated per run, distinct), `NODE_ENV=test` |
| `db:migrate:deploy` (`@dispatchly/db`: `prisma migrate deploy`) | CI integration job, later the deploy job | `DATABASE_URL`, `DIRECT_URL` |

Turbo 2 runs tasks in strict env mode: a variable not listed in `turbo.json` (`env` / `passThroughEnv`) is **not visible** to the task. Add new ones there (devops owns `turbo.json`).

## Redis and the queue worker in CI

- Service `redis:7-alpine` (same tag as `docker-compose.yml`) with a `redis-cli ping` health check; the job starts tests only once it is healthy.
- GitHub service containers take no command arguments, so `maxmemory-policy noeviction` (BullMQ requirement) relies on the image default. The "Check Redis" step asserts version 7.x and `noeviction` so a changed default fails loudly.
- `QUEUE_WORKER_ENABLED=false` at job level: only tests that deliberately test the worker start one. BullMQ tests against this real Redis do not exist yet (backend has a mocked producer and a fake queue); requested in `handoffs/2026-12-10-devops-to-backend-real-redis-tests.md`.
- Unit tests never need Redis.

## SEC-08 in CI

The integration tests connect as the Postgres owner because they seed and clean fixtures with `session_replication_role = replica` (superuser only). So CI does **not** run the whole suite as `dispatchly_api`. Instead the "Runtime role check" step, after migrations, sets a throwaway password on `dispatchly_api`, then asserts it is neither superuser nor BYPASSRLS and that it cannot read tenant tables without assuming `dispatchly_app`. A suite variant that boots the API as `dispatchly_api` needs a separate test connection setting (handoff to backend).

## Security constraints

- Workflow-level `permissions: contents: read`. Only `secret-scan` and `dependency-review` raise it, to add `pull-requests: read` (gitleaks lists PR commits; without it the job 403s). No write scopes anywhere.
- Scanner jobs fail closed: no `continue-on-error`, a scanner that cannot run stays RED.
- `dependency-review` needs the dependency-graph compare API. On a private repo that requires GitHub Code Security; if it is off the job 403s for every token (seen 2026-12-16 11:20 UTC onward). Repo setting, owner only. See `roles/devops/reports/2026-12-16-security-workflow-403.md`.
- Every third-party action is pinned to a full commit SHA (tag in a comment); Dependabot updates them weekly.
- `persist-credentials: false` on every checkout; no `pull_request_target`; no `${{ }}` of user-controlled input inside `run:`.
- No repository secrets used by CI.
- `concurrency` cancels superseded PR runs; runs on `main` are never cancelled.

## Known gaps

- No Turbo remote cache and no `.turbo` cache between runs (fine at this size).
- Service images are pinned by major tag (`postgres:16-alpine`, `redis:7-alpine`), not digest. Compose, the load-balanced stack and both CI jobs use the same tags. Dependabot ignores major bumps of `postgres` and `redis` (it cannot see the CI service images); change every file together by hand. Redis stays on 7 because hosted Upstash, BullMQ and the Lua rate limiter are only verified there, and Redis 8 changed licensing. (PR #52 had bumped compose to 8; reverted.) (SEC-15's note about compose `postgres:19` was stale: compose is `16-alpine`.)
- Workflows not linted with actionlint in CI or locally yet (installing it was not possible in the authoring environment; YAML parse and `bash -n` of every `run` block were checked instead).

## redis-server binary for e2e-real (composite action `.github/actions/setup-redis-server`)

- `e2e/real/redis.spec.ts` starts its own Redis and stops/restarts it, so the service container cannot serve it. It skips unless `REDIS_SERVER_BIN` is set.
- The action installs the apt `redis-server` with a temporary `policy-rc.d` (exit 101) so the package service never starts and port 6379 stays with the service container, asserts `redis-server --version` is 7.x, and exports `REDIS_SERVER_BIN` to the job env and as output `path`. The tests pick their own free ports.
- Wiring (after PR #54 adds the `e2e-real` job): one step `- uses: ./.github/actions/setup-redis-server` before the real-API e2e step. Acceptance: the e2e-real summary shows `0 skipped`.
- Ubuntu apt tracks Redis 7.x on current runner images; if a runner image moves to 8, the version guard fails loudly and the action should switch to the official Redis apt repo pinned to 7.

## Local storage guard (SEC-37)

`.gitignore` covers `.data/`, `uploads/`, `*.rdb` at any depth. gitleaks scans tracked content and history, so ignored files are unaffected. The `no-local-storage` job is the backstop. Before a hosted deploy photos must go to a private S3-compatible bucket with `STORAGE_SIGNING_SECRET` in the platform secret store (see deploy-plan).
