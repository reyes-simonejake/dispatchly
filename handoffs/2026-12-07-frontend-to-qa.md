# frontend → qa
**Task:** un-skip the tests that the frontend fixes now pass.
**Branch:** `web/qa-and-security-fixes` (not pushed). Run your suite with `BASE_URL` pointing at a dev server from that branch.
**Remove `test.fixme`:**
- `e2e/tests/flows.spec.ts`: "starting a job persists across a reload"
- `e2e/tests/flows.spec.ts`: "a job moved to Cleaning now stays there after a reload"
- `e2e/tests/a11y.spec.ts`: all 8 "no violations at all" tests, then delete `KNOWN_RULES` and the "beyond the known" variant's `disableRules`.
**Result here:** 88 passed with those changes applied in a scratch copy.
**Note on labels:** the account menu label is now `Signed in as <name> <title>. Open your menu`; the `^Signed in as <name>` selectors still match. The bell label is still "Updates, N new" and the avatar initials are no longer DOM text (CSS `content`), so do not select by initials text.
**SEC-09 retest to add:** `vite build` with no flag: `apps/web/dist/mockServiceWorker.js` absent and `grep -l "setupWorker\|x-demo-persona" apps/web/dist/assets/*.js` empty.
**For devops via qa:** any CI or preview job that serves a built web app for e2e or a demo must now set `VITE_USE_MOCKS=true`; builds without it have no mock API. `vite dev` is unchanged.
**SEC-12:** unit test is `apps/web/src/lib/csv.test.ts`; runs with `pnpm --filter @dispatchly/web test`.
