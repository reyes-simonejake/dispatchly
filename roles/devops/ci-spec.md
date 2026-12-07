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
  B & IT & S --> OK[ci-ok: single required check]
  T --> DR[dependency-review, PR only] & GL[secret-scan: gitleaks, full history]
```

## Jobs

| Job | Purpose | Needs | Timeout |
|---|---|---|---|
| lint / typecheck / unit | `pnpm lint`, `pnpm typecheck`, `pnpm test` (Turbo, only packages that define the task) | none | 10 / 10 / 15 min |
| build | `pnpm build` | lint, typecheck, unit | 15 min |
| detect | sets `integration=true` if any workspace `package.json` has a `test:integration` script | none | 5 min |
| integration | `pnpm db:migrate:deploy` then `pnpm test:integration` against service containers | lint, typecheck, unit, detect | 20 min |
| e2e | `pnpm e2e` (Playwright Chromium, web on its mock API, `VITE_USE_MOCKS=true`); report and traces uploaded on failure. Runs on push/dispatch, and on PRs only if web, e2e, shared or build-config files changed | lint, typecheck, unit, detect | 25 min |
| ci-ok | fails unless every needed job is `success` or `skipped` | all above | 2 min |
| dependency-review | blocks PRs adding deps with high/critical advisories or GPL/AGPL licences | none | 5 min |
| secret-scan | gitleaks over full git history | none | 10 min |

## Why parallel jobs and not one job

Each job repeats checkout + cached install (~15–30 s with a warm pnpm store). In return: lint, type and test failures show as separate checks, they all report in one run instead of stopping at the first, and wall-clock time is the slowest job instead of the sum. The repo is public, so Actions minutes are free. Build and integration wait for the cheap checks so a lint error doesn't burn a Postgres container.

## Contracts for other roles

| Script (in a workspace package) | Run by | Env available |
|---|---|---|
| `lint`, `typecheck`, `test` | CI parallel jobs | none (unit tests must not need DB/Redis) |
| `build` | CI build | `VITE_*`, `NODE_ENV` (hashed into Turbo cache key) |
| `test:integration` | CI integration job | `DATABASE_URL`, `DIRECT_URL`, `REDIS_URL`, `NODE_ENV=test` |
| `db:migrate:deploy` (`@dispatchly/db`: `prisma migrate deploy`) | CI integration job, later the deploy job | `DATABASE_URL`, `DIRECT_URL` |

Turbo 2 runs tasks in strict env mode: a variable not listed in `turbo.json` (`env` / `passThroughEnv`) is **not visible** to the task. Add new ones there (devops owns `turbo.json`).

## Security constraints

- Workflow-level `permissions: contents: read`; no job raises it.
- Every third-party action is pinned to a full commit SHA (tag in a comment); Dependabot updates them weekly.
- `persist-credentials: false` on every checkout; no `pull_request_target`; no `${{ }}` of user-controlled input inside `run:`.
- No repository secrets used by CI.
- `concurrency` cancels superseded PR runs; runs on `main` are never cancelled.

## Known gaps

- No Turbo remote cache and no `.turbo` cache between runs (fine at this size).
- Service images are pinned by major tag (`postgres:16-alpine`, `redis:7-alpine`), not digest.
- Workflows not linted with actionlint in CI or locally yet.
