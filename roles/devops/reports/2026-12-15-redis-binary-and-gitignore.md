# DevOps report: redis binary and gitignore (2026-12-15)

Branch `devops/redis-binary-and-gitignore`, based on `main` (PRs #60 and #61 already merged; #54 still open).

## Changed
- `.gitignore`: `.data/`, `**/.data/`, `uploads/`, `**/uploads/`, `tmp-storage/`, `*.rdb` (SEC-37). Verified `apps/api/.data/photos/x.jpg` is ignored. gitleaks is unaffected (it scans tracked files and history).
- `.github/workflows/security.yml`: new job `no-local-storage` fails if anything under `.data/` or `uploads/` is tracked.
- `.github/actions/setup-redis-server/action.yml` (new): installs redis-server 7.x without starting it (no 6379 clash), exports `REDIS_SERVER_BIN`.
- `roles/devops/ci-spec.md`: both documented.

## Depends on PR #54
`e2e-real` does not exist on `main` (it is in #54, which I did not touch), so the action is not yet called. Follow-up once #54 merges, in the e2e-real job before the real-API e2e step:
```yaml
      - uses: ./.github/actions/setup-redis-server
```
Acceptance: e2e-real shows `0 skipped` for `redis.spec.ts`. #54's last e2e-real run failed; fix that first.

## Follow-up (not applied): add e2e-real to ci-ok
After 3 consecutive green e2e-real runs on main (or on #54's branch after rebase), change in ci.yml:
`needs: [lint, typecheck, unit, build, detect, integration, e2e, load-balancer]` to `needs: [lint, typecheck, unit, build, detect, integration, e2e, e2e-real, load-balancer]`.
Not stable yet: PR #54 e2e-real is failing.

## Required secrets
None for CI. Before a hosted deploy: `STORAGE_SIGNING_SECRET` and a private S3-compatible bucket in the platform store (SEC-37 item 2, not done).

## Rollback
Revert the PR: config, a composite action nothing calls yet, and one security job. No runtime effect.

## Not done
- actionlint not installed here; YAML parsed with ruby only.
- Hosted private bucket not provisioned.
