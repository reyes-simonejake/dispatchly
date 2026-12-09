# qa → devops
**Task:** enforce SEC-09 in CI (a production build must not carry the mock layer, and `?data=` must do nothing there).
**Why:** `e2e/tests/sec09-prod-build.spec.ts` already runs this inside `pnpm e2e` (it builds `apps/web` without the flag, checks the output, serves it with `vite preview` and opens `?data=empty`). A separate fast step gives the same answer without a browser and with a clear name in the PR checks.
**Exact command (run from the repo root, no `VITE_USE_MOCKS`, no `VITE_API_URL` in the step's env):**
```bash
set -euo pipefail
env -u VITE_USE_MOCKS -u VITE_API_URL pnpm --filter @dispatchly/web exec vite build
test ! -e apps/web/dist/mockServiceWorker.js
if grep -rlE 'setupWorker|dispatchly\.mock-data-mode|x-demo-persona' apps/web/dist/assets; then
  echo "SEC-09: mock layer found in a production build" >&2; exit 1
fi
```
**Notes:**
- Build into the default `apps/web/dist`. A custom `--outDir` currently keeps `mockServiceWorker.js` (reported to frontend as D5), so do not add `--outDir` to this step.
- A demo build (`VITE_USE_MOCKS=true`) must be left out of this step: it legitimately has the worker.
- Do not put the secret-free flag in the job-level `env:`; the e2e job sets `VITE_USE_MOCKS=true` and that would make this step fail for the wrong reason (`env -u` above guards it).
- There is also a Vitest version of the same check at `apps/web/src/security/mock-gating.build.test.ts`; if `pnpm test` already runs in CI, SEC-09 is covered twice, which is fine.
**Acceptance:** the step is red when `setupWorker` or `mockServiceWorker.js` is in `apps/web/dist`, green on `main`.
