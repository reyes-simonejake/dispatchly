# devops: payments env, scheduled secret scan, open PR assessment
**Status:** done. CI for this PR cannot run until the account billing problem is fixed.
**Skills used (in order):** create-github-action-workflow-specification, deployment-patterns, docker-deployment, owasp-security
**MCPs used:** none (Context7 failed to connect)
**Files changed:** `.env.example`, `.gitleaksignore`, `docker-compose.lb.yml`, `deploy/lb/nginx.conf`, `roles/devops/deploy-plan.md`, this report, one handoff to frontend. No workflow files.

## Payments env and proxy
- `.env.example`: adds `STRIPE_WEBHOOK_TOLERANCE_SECONDS` and `PAYMENT_RETURN_URL`, mentions `rk_test_`. Checked against `env.ts` on PR #111.
- nginx capped every body at 32 KB, so a large Stripe event would have been refused. `location = /webhooks/stripe` now allows 256 KB; other paths are unchanged.
- The load-balanced compose stack passes the four settings from optional `LB_` values (empty = payments off). `docker-compose.yml` (Postgres, Redis only) and `Dockerfile.api` need nothing: settings are read at run time.

## Scheduled Security failure on main (run 50794085227)
Cause: `secret-scan`, 4 gitleaks findings. `dependency-review` and `no-local-storage` passed. All four are made-up test values in commits that exist only on undeleted, squash-merged branches (`backend/phase4b-payments-contract`, PR #99; `qa/phase3-e2e`, PR #69). The schedule scans every branch; push and PR runs scan only their own commits. Fixed with four fingerprints in `.gitleaksignore` (separate commit). PR #99's own secret-scan runs had also failed before it was merged.

## Open PRs (not changed or merged)
| PR | Recommendation | Why |
|---|---|---|
| #109 minor/patch | Merge | Based on current main, full CI green on 2026-12-21. Local frozen install, typecheck, lint (0 errors), unit (71 files), build pass; `pnpm audit --prod` clean. It will conflict with #111 (`apps/api/package.json`, `pnpm-lock.yaml`); backend then rebases #111. |
| #110 TypeScript 7.1.2 | Wait | CI failed at web typecheck: `TS5102: Option 'baseUrl' has been removed` (`apps/web/tsconfig.app.json`). Locally that also fails web build; the other typecheck tasks and unit tests pass. Errors behind that first one are unknown. See the frontend handoff. |
| #108 verify in CI | Merge after #107 | Diff is one step in `ci.yml`, still based on current main. With #107 and #108 merged locally, on a fresh Postgres 16: migrate, seed, verify = 226 passed, 0 failed. Its red integration check is the flaky EXPLAIN check that #107 fixes. Its red e2e check is not a test failure: all 219 passed, then the job was cancelled for exceeding 25 minutes although its last step ended after about 11. |

## Verified
- gitleaks 8.24.3 on a fresh clone with all branches: the same 4 findings before, none after.
- `deploy/lb/lb.sh validate` passes. Stub upstream behind the real nginx config: 40 KB and 256 KB webhook bodies arrive with identical SHA-256; 257 KB gets 413; 40 KB on another path gets 413.
- PR #111's `loadConfig` with a copy of `.env.example` (plus generated JWT secrets): boots with payments off; with generated test-shaped keys it refuses without a return URL and boots with the example URL.
- Local runs used Node 26; CI uses Node 22. The full load-balanced stack was not started.

**Workflows added or changed:** none.
**Required secrets:** none for CI. To turn payments on (hosted): `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` in the platform secret store, plus `PAYMENT_RETURN_URL`.
**Rollback:** revert this PR. To turn payments off, empty both Stripe keys and redeploy.
**Contract changes:** none
**Needs from other roles:** owner: fix GitHub billing, then re-run checks. frontend: see `handoffs/2026-12-25-devops-to-frontend-typescript7.md`.
**Risks / open questions:**
- Full `pnpm audit` shows 1 high, `deepmerge-ts` below 8.0.0 (GHSA-ggr8-5vv4-36mx), through the Prisma CLI's config loader. The production audit is clean and no request input reaches it. Neither open Dependabot PR changes it. GitHub's Dependabot alert 2 is this advisory and labels its scope `runtime`.
- `main` has no branch protection, so a red check does not block a merge (see PR #99).
- Not done: a gitleaks rule for `whsec_` values (item 4 of the 2026-12-19 backend handoff); the default rules cover `sk_` and `rk_`.
- Seen, not changed: the load-balanced stack runs two replicas with local photo storage, a read-only filesystem and no shared `STORAGE_SIGNING_SECRET`, so photo upload there is unlikely to work (untested).
