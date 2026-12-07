# devops → qa
**Task:** e2e now runs in CI; enable the 10 `test.fixme` tests.
**Why:** the `e2e` job runs `pnpm e2e` with `VITE_USE_MOCKS=true` on PRs that touch web, e2e or shared files. The frontend fixes are already on main.
**Exact change needed (in `e2e/`, which devops does not edit):**
- `e2e/tests/flows.spec.ts:102` "starting a job persists across a reload" and `:202` "a job moved to Cleaning now stays there after a reload": `test.fixme(` to `test(`.
- `e2e/tests/a11y.spec.ts:89` the "no violations at all" test (runs for 4 screens x light and dark = 8): `test.fixme(` to `test(`; then delete `KNOWN_RULES` and the `disableRules` variant.
- Result in a scratch copy on this branch: 87 passed, 1 flaky, 0 failed. The flaky one was `Invoices: no violations at all` in light mode (failed first try, passed on retry): look at it before it flakes in CI. CI has `retries: 1`.
- Add the SEC-09 check to a CI step if you want it enforced (`vite build` without the flag: no `mockServiceWorker.js`, no `setupWorker` in `dist/assets`); devops can add the step once you give the exact command.
**Acceptance:** `pnpm e2e` shows 0 skipped; the CI `e2e` job is green.
**Link:** roles/devops/reports/2026-12-07-env-e2e-and-postgres.md
