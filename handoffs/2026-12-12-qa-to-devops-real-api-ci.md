# qa → devops
**Task:** add an opt-in CI job that runs the real-API e2e project. Not required for this PR to merge.
**Why:** the web app had never been run against the real API; `pnpm --filter @dispatchly/e2e e2e:real` now does (23 specs, about 70 s locally on PGlite and Redis 7.2). Only the mock project runs in CI today.
**What the job needs** (same services as the `integration` job):
1. Postgres 16 and Redis 7 service containers, `DATABASE_URL`, `DIRECT_URL` (owner), `REDIS_URL`.
2. Generated JWT secrets are optional: the config creates them per run. Do not write literals.
3. Steps: `pnpm db:migrate:deploy`; set the `dispatchly_api` password as in the integration job and use that login as `DATABASE_URL` for the API (keep the owner URL as `DIRECT_URL`); `pnpm --filter @dispatchly/db seed` (owner URL, `reset` guard allows localhost); `pnpm --filter @dispatchly/shared build && pnpm --filter @dispatchly/api build`; `playwright install --with-deps chromium`; `pnpm --filter @dispatchly/e2e e2e:real`.
4. Run it with `QUEUE_WORKER_ENABLED` left to the config (it starts the API itself, on 3399, with the web on 5398). Do not set `VITE_USE_MOCKS` or `VITE_API_URL` for this step.
5. Upload `e2e/test-results/` (traces) on failure; the HTML report is in `e2e/test-results/real-report` when `CI` is set.
6. Run it on PRs touching `apps/api/`, `apps/web/`, `prisma/`, `packages/shared/` or `e2e/`; add it to `detect`/`ci-ok` only after it has been green a few times.
**Notes:** the `tests/` mock project and `pnpm e2e` are unchanged and need none of this. Four specs are `test.fail` and one unit test is `it.fails` (known defects, see the qa handoffs of this date); when #43 merges one flips red and qa edits it. I have not run this on GitHub Actions or on real Postgres, only PGlite, so expect one round of CI fixes.
**Acceptance:** job green on a PR that touches `e2e/`.
**Link:** roles/qa/reports/2026-12-12-real-api-smoke.md
