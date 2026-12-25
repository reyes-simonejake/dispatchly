# DevOps report: verify.ts in CI (SEC-53)

**Workflows changed:** `.github/workflows/ci.yml`, integration job: new last step "DB guard checks (SEC-53, verify.ts)". `roles/devops/ci-spec.md` updated.

**How it works**
- Same Postgres 16 service, no new service. Creates `dispatchly_verify`, runs `migrate:deploy` and `seed` on it as the owner, then `pnpm --filter @dispatchly/db verify`.
- Own fresh database, so the JOB counter check passes; it does not touch `dispatchly_test` or `dispatchly_race`.
- verify.ts exits non-zero on any failed check, so the step, the integration job and `ci-ok` fail. `ci-ok` already needs `integration`, so there is no new required check and no branch protection change.

**Local proof (throwaway postgres:16-alpine, now stopped):** with origin/db/phase4b-guards-followup merged locally (not pushed): migrate, seed, verify gave `226 passed, 0 failed`, exit 0, about 5.4 s. A second run on the same database was not re-measured; the handoff states it fails the JOB counter check, hence the fresh database. actionlint is not installed here; the YAML was checked by CI parsing only.

**Order:** merge after PR #107. On current main, verify.ts still has the flaky EXPLAIN checks and could fail this step.

**Secrets:** none. Credentials are the existing throwaway service-container login.

**Rollback:** revert the PR (one step in ci.yml). No state to undo; the database lives only inside the runner.
