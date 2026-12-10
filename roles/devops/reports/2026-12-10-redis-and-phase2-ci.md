# devops report: Redis and Phase 2 CI (2026-12-10)

Branch `devops/redis-and-phase2-ci`, based on `main`.

## Changed
- `.github/workflows/ci.yml` (integration job): per-run masked `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` (distinct), `QUEUE_WORKER_ENABLED=false`, "Check Redis" step (7.x, `noeviction`), "Runtime role check" step (SEC-08). (e2e job): SEC-09 step before Playwright, exact QA command.
- `turbo.json`: `test:integration` passes through the new env vars.
- `.env.example`: Phase 2 vars with backend's comments; `DATABASE_URL` now `dispatchly_api`.
- `package.json`: `db:api-role:local` sets the dev-only password on `dispatchly_api`.
- `roles/devops/ci-spec.md`, `roles/devops/deploy-plan.md`: Redis, hosted env, cold starts, smoke checks, SEC-08.
- `handoffs/2026-12-10-devops-to-backend-real-redis-tests.md`.

## Findings by task
1. Redis was already a service in the integration job and in compose (both `redis:7-alpine`, both with a `redis-cli ping` health check; compose also has AOF and `noeviction`). Nothing boots the API worker in any other job (e2e uses the mock API). Real-Redis BullMQ tests do not exist yet: handed to backend. CI now verifies Redis version and eviction policy.
2. Done. No literal secrets; CI generates them per run with `::add-mask::`.
3. Done, in the e2e job, `env -u` guards the job-level `VITE_USE_MOCKS`.
4. `msgpackr-extract: false` (PR #32): needed and safe. pnpm blocks dependency build scripts unless reviewed in `allowBuilds`; without the entry the install warns or, with strict settings, fails. The package's install script only compiles a native addon as a fallback; the prebuilt per-platform binaries (`@msgpackr-extract/msgpackr-extract-*`, optional deps in the lockfile) install without any script, and msgpackr has a pure JS path if neither exists. So `false` only skips a source compile BullMQ does not need. PR #32 CI (frozen lockfile) installs and passes on all jobs. No better fix.
5. Done (docs). No paid services, nothing provisioned.
6. `.env.example` and CI used the owner for the API. `.env.example` fixed. CI cannot switch the whole suite (fixture cleanup needs superuser), so a role check step was added and a handoff covers a variant. Hosted: use `dispatchly_api` in the Render `DATABASE_URL` secret (documented, manual).

## Required secrets
None for CI. Hosted (Render, not GitHub): see the table in `deploy-plan.md`.

## Rollback
Revert the PR on `main` (workflow, docs and env example only; no runtime or schema effect). To disable one step quickly, remove that step from `ci.yml`.

## Not done
- actionlint not run (could not be installed here); YAML parse and `bash -n` only.
- No deploy workflow yet (smoke step for `/docs` 404 and `/health/ready` is specified in deploy-plan, not built).
- Service images not pinned by digest (SEC-15); the compose `postgres:19` claim was stale (it is `16-alpine`, matching CI).
- SEC-11 (demo account policy) not devops.
- Full-suite run as `dispatchly_api`: needs backend (handoff).
