# 2026-12-17 Free dependency scanner (replaces dependency-review-action)

## Why
`actions/dependency-review-action` calls the dependency-graph compare API, which returns 403 on this private repo (Code Security / Dependency graph off). The required check could never pass.

## Change
- `.github/workflows/security.yml`: job `dependency-review` (name kept, so required checks are unaffected; it is not in `ci-ok.needs`, it is a separate workflow).
  - Gate: `pnpm audit --prod --audit-level high` (reads `pnpm-lock.yaml`, npm advisory DB). Fails on HIGH or CRITICAL in the production dependency graph.
  - Informational (non-blocking): full `pnpm audit --audit-level high` including dev dependencies, written to the job summary.
  - Now runs on PR, push to main and the weekly schedule (the old `if: pull_request` is removed), so a new advisory against main shows up within a week.
  - Uses the repo's `./.github/actions/setup` (pinned pnpm/node actions). No new third-party action, no secrets, `permissions: contents: read` (workflow level, unchanged).
- Docs: `roles/devops/ci-spec.md`, `roles/devops/deploy-plan.md` updated.
- Not touched: `.gitleaksignore`.

## Why pnpm audit and not OSV-Scanner
OSV-Scanner has no severity threshold (it fails on any advisory, medium/low included, so noisy), and its reusable workflow wants SARIF upload to code scanning, which is also a paid feature on private repos. `pnpm audit` has a native `--audit-level`, zero extra actions.

## Trade-offs (read these)
- Licence check (deny GPL/AGPL) is gone; the old action did it. Not replaceable for free without a new tool. Say so if you want a `license-checker` step added.
- Scope is `--prod`. Currently main has 2 HIGH advisories that are NOT gated because they are only reachable via the Prisma CLI (`prisma > @prisma/config`), not shipped runtime:
  - `deepmerge-ts` < 8.0.0, GHSA-ggr8-5vv4-36mx (user plans to dismiss)
  - `effect` <= 3.22.0, GHSA-7589-6fvf-x4pw (fix: override `effect` to >= 3.22.1)
  They appear in the job summary. Nothing is allowlisted. If you would rather gate on dev deps too, drop `--prod` after the effect override lands and deepmerge-ts is resolved.
- `pnpm audit` depends on the npm registry audit endpoint; an outage fails the job (rerun).

## Verification
- `pnpm audit --prod --audit-level high` on current main lockfile: "No known vulnerabilities found" (exit 0).
- `pnpm audit --audit-level high`: the 2 advisories above (exit 1), shows the gate would fail if they were production deps.
- actionlint (docker rhysd/actionlint): no findings in `security.yml`; one pre-existing style note in `ci.yml:90` (SC2129), not touched.

## Roll back
Revert the PR. To restore the old check you would need Code Security enabled on the repo.

## Extra fix found by this PR's own run
`secret-scan` (gitleaks) failed on every pull_request with 403 on `GET /pulls/N/commits`: the workflow-level `contents: read` is not enough. Added job-level `permissions: contents: read, pull-requests: read` to `secret-scan` only (read-only, no write, no comments). Push and schedule runs were unaffected, which is why it was not seen on main.
