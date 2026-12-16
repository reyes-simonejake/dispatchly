# Security workflow 403s on pull requests (2026-12-16)

## Verdict: two independent causes

| Job | Cause | Class | Fixed in repo? |
|---|---|---|---|
| secret-scan | gitleaks-action lists PR commits (`GET /pulls/{n}/commits`, header `x-accepted-github-permissions: pull_requests=read`). Workflow token had `contents: read` + `metadata: read` only. | (a) token permission | Yes: job-level `pull-requests: read`. Proven green on PR #75. |
| dependency-review | `GET /repos/.../dependency-graph/compare/{base}...{head}` returns 403 for ANY token, including the repo admin's own `gh` token. Dependency graph itself is on (SBOM endpoint returns 876 packages); only the compare (diff) endpoint is refused. Adding `pull-requests: read` did not change it. | (b) repo/account entitlement, not a token problem | No. Setting only the owner can change. |

Not (c): failures are deterministic on every PR run since 10:53 UTC, and reproduce from a local admin call.

## Evidence
- Last green PR runs: 49779463867, 49779483386 (10:52 UTC), same token permissions (Contents, Metadata read) as the failing ones. So the workflow did not change; GitHub-side behaviour did. First red: Dependabot run 49779707102 (10:53). The push runs on main stay green because dependency-review is `pull_request`-only and gitleaks on push does not call the PR API.
- Failing logs: secret-scan `RequestError [HttpError]: Resource not accessible by integration`, 403, `pull_requests=read`. dependency-review `Forbidden - .../get-a-diff-of-the-dependencies-between-commits`.
- Repo is private (`visibility: private`); `security_and_analysis` is not returned for it. Dependency review on a private repo is a GitHub Code Security (Advanced Security) feature; the compare endpoint refusing the admin token is consistent with that entitlement being off or lapsed (it worked at 10:52). I cannot read billing or the setting, so the exact toggle is inferred, not observed.
- Why the gitleaks token was enough earlier is not determinable from logs; GitHub evidently began enforcing `pull_requests=read` on that endpoint for private repos at the same time. The explicit permission is correct either way.

## Changes
- `.github/workflows/security.yml`: per-job `permissions` for `secret-scan` and `dependency-review` = `contents: read`, `pull-requests: read`. Workflow default stays `contents: read`. No write scopes, no `continue-on-error`, `.gitleaksignore` untouched, `fetch-depth: 0` and full PR range scan unchanged, fail-closed unchanged (dependency-review stays RED while the entitlement is missing).
- actionlint not installed here; YAML edited minimally, GitHub accepted and ran the workflow.

## Only the user can change
Enable GitHub Code Security / Advanced Security for the repo: Settings > Advanced Security (Code security) > "GitHub Advanced Security" / "Code Security" (and confirm Dependency graph is on). If that is unavailable on the account plan for a private repo, options are: make the repo public (dependency review is free there), or approve replacing the job with a free scanner (OSV-Scanner action or `pnpm audit --prod --audit-level high` on the lockfile diff). Not done without approval because it changes a security control. Until then, dependency-review will keep failing on PRs; treat it as a known red, not a flake, and do not merge on "re-run".

## Dependabot PRs
Dependabot-triggered `pull_request` runs get a read-only token and no secrets. Both jobs only need read scopes, so secret-scan is expected to pass with the new block (it passed when the fix was in place for the owner; same scope set). dependency-review will behave like owner PRs: red until the entitlement exists (its `GITHUB_TOKEN` rules do not add anything). No separate Dependabot workflow needed.

## Rollback
Revert the commit "fix(ci): grant pull-requests read to security scan jobs" (`git revert`, PR on main). Impact: secret-scan returns to red on PRs.
