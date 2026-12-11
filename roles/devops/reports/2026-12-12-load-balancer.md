# devops report: load balancer and edge rate limit (2026-12-12)

Branch `devops/load-balancer`, based on `main`.

## Changed
- `Dockerfile.api` (multi-stage, non-root, liveness healthcheck, separate `migrate` target), `.dockerignore`.
- `docker-compose.lb.yml`, `deploy/lb/{nginx.conf,lb.sh,smoke.sh}`: nginx, 2 API replicas, 1 worker, Postgres, Redis; only nginx publishes a port. A separate file, not a profile in `docker-compose.yml`, because that file publishes the datastores for development.
- `package.json`: `lb:validate`, `lb:up`, `lb:smoke`, `lb:down`.
- `.github/workflows/ci.yml`: new `load-balancer` job (in `ci-ok`); integration job exports `API_DATABASE_URL`.
- `turbo.json`: passes `API_DATABASE_URL` to `test:integration`.
- `.github/dependabot.yml`: `docker` ecosystem.
- `.env.example`: `QUEUE_PREFIX`, `TOTP_ENCRYPTION_KEY`, and (used once PR #43 merges) `SESSION_MAX_DAYS`, `INTAKE_COMPANY_MAX_PER_HOUR`.
- `roles/devops/{deploy-plan,ci-spec}.md`, handoff to backend for a shared limiter.

Design choices (nginx, retries, client address, limits, queue worker, free hosting) are in `deploy-plan.md`, "Load balancing and rate limiting".

## Required secrets
None in GitHub. The local stack generates throwaway values into `.env.lb` (gitignored, mode 600).

## Rollback
Revert the PR. No schema or application code change; nothing hosted. To disable only the CI job, remove `load-balancer` from `ci.yml` and from `ci-ok.needs`.

## Verification
- Local: the build and prune steps of the image run outside a container and the pruned API answers `/health`; `docker compose config` passes; `bash -n`.
- Not run locally (Docker daemon not running): image build, `nginx -t`, the stack, the smoke test. CI is the container test (`load-balancer` job on PR #46).

## Found in CI
The first run failed the failover check: one `GET /health` got 504 just after a replica was stopped. nginx drops its retry when DNS re-resolution leaves one peer while the request is in flight. `resolve` is kept (recreated containers would otherwise leave stale addresses); the smoke test now checks failover after the DNS refresh, and the gap is documented. Retry on a failed peer is therefore configured but not covered by a test.

## Not done
- Shared (Redis) application rate limiter: backend.
- No TLS and no active health checks in the local balancer; nothing deployed.
- actionlint and shellcheck not installed here.
- Base images pinned by tag, not digest.
