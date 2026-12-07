# devops: env example, e2e in CI, Postgres alignment
**Status:** done locally; the GitHub-only parts are listed under "Needs a real GitHub run".
**Skills used:** deployment-patterns, create-github-action-workflow-specification (ci-spec.md updated rather than a new spec). Context7 not used.

## Changes
| File | Change |
|---|---|
| `.env.example` | All secrets empty (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, Stripe, `SEED_TOKEN_SECRET`, `SEED_DEMO_ADMIN_LOGIN`); `NODE_ENV` marked required; `JWT_ACCESS_TTL_SECONDS=600`; new `TRUST_PROXY=0` with explanation; `OPENAPI_ENABLED` comment; `DB_TX_TIMEOUT_MS` range; warning that `VITE_*` ships to the browser; `VITE_API_URL` commented out (unset = mock API). |
| `.github/workflows/ci.yml` | `integration`: step generates `JWT_ACCESS_SECRET` with `openssl rand -base64 48`, masks it, writes to `$GITHUB_ENV` (no literal in YAML). New `e2e` job. `detect` now also outputs `e2e`. `ci-ok` needs `e2e`. |
| `turbo.json` | `e2e` task passes through `E2E_PORT` and `VITE_USE_MOCKS` (Turbo strict env mode would otherwise drop them). |
| `docker-compose.yml` | `postgres:19-alpine` to `postgres:16-alpine`. |
| `.github/dependabot.yml` | docker-compose: ignore `postgres` semver-major. |
| `README.md`, `roles/devops/ci-spec.md` | Setup note; e2e row. |

## e2e job
- Needs `lint, typecheck, unit, detect`. Runs on push to main and manual runs; on a PR only if the diff (merge commit vs base) touches `apps/web/`, `e2e/`, `packages/shared/`, root package/lockfile/workspace/turbo/.nvmrc or `.github/`. Skipped counts as pass in `ci-ok`.
- `VITE_USE_MOCKS=true` at job level. Playwright browsers cached in `~/.cache/ms-playwright` keyed by Playwright version; `playwright install --with-deps chromium` always runs (a cache hit still needs the OS libraries). Timeout 25 min. Report and traces (`e2e/playwright-report`, `e2e/test-results`) uploaded on failure, 7 days.
- New pins (verified with `gh api .../git/matching-refs/tags/...`, lightweight tags so the object is the commit): `actions/cache` `55cc8345863c7cc4c66a329aec7e433d2d1c52a9` v6.1.0; `actions/upload-artifact` `cf430e030ddbb5b0abf93d22962f4752f3646cd9` v7.0.2.
- Only the integration job boots or configures the API. The `e2e`, `build` and unit jobs never start the API, so they need no secret.

## Postgres decision: 16 everywhere
- Production target is Neon free tier, documented as Postgres 16 in `roles/devops/deploy-plan.md`. CI was already 16. The needed minimum is 15 (`ON DELETE SET NULL (col)`), and 16 satisfies it.
- `postgres:19-alpine` does exist on Docker Hub, but it is ahead of what Neon offers, so local would pass migrations that production may not run. Compose now matches CI and Neon.
- Dependabot cannot see the CI `services:` image, so it would keep bumping compose alone. Major bumps are ignored for `postgres`; minor and patch still flow. A major upgrade is a deliberate change to compose, CI and Neon together.
- Not done: digest pinning of service images (SEC-15 second half). Left because digests need a bump process Dependabot cannot do for `services:` images. SEC-08 (CI variant connecting as `dispatchly_api`) not done: it needs a PR #15 follow-up and would change the integration contract with qa. Tell me if you want it.

## Verified locally (worktree `/Users/simonejakereyes/Developer/dispatchly-ops`)
- Ruby `YAML.load_file`: ci.yml parses, jobs `lint typecheck unit build detect integration e2e ci-ok`, `ci-ok.needs` includes `e2e`; dependabot.yml and docker-compose.yml parse, compose image is `postgres:16-alpine`.
- `pnpm install --frozen-lockfile` OK. `CI=true VITE_USE_MOCKS=true E2E_PORT=5299 pnpm e2e`: **78 passed, 10 skipped (test.fixme)**, exit 0. (Port 5199 was already in use on this machine, which also proved `E2E_PORT` passes through Turbo.)
- Secret step simulated: `$GITHUB_ENV` gets `JWT_ACCESS_SECRET=<64 chars>`; `grep change-me` finds nothing in workflows.
- With all 10 `test.fixme` changed to `test` in a scratch edit (reverted): 87 passed, 1 flaky (Invoices light-mode axe, failed once, passed on retry), 0 failed.
- actionlint and gitleaks are not installed here, so neither ran. Docker is not running here, so migrations on PG 16 were not re-run locally.

## Needs a real GitHub run
- The `detect` diff logic on a real PR merge commit (`HEAD^1`), the cache hit path, `--with-deps` on ubuntu-latest, artifact upload on failure, `ci-ok` with `e2e` skipped, and the integration job on Postgres 16 with the generated secret. Playwright on the runner may be slower than the 43 s local run; the 25 min timeout leaves plenty of room.
- Secrets required: none new. `GITHUB_TOKEN` only.

## Roll back
- Revert the commit: e2e job (`ci(e2e)`), compose version (`chore(docker)`), or env example. `ci-ok` is the only required check, so removing the e2e job needs no branch-protection change. If a flaky e2e blocks merges, set the job `if: false` temporarily rather than removing it.
