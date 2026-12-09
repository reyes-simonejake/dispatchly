# QA report: flip fixed defects (2026-12-10)

Branch `qa/flip-fixed-defects`. Unblocks red e2e on main and PR #33.

## Changed (e2e only)
- D2 (leads row hover actions), D3 (jobs board at 360px), D4 (Today time range at 360px): `test.fail` removed, assertions kept.
- D1 (invoice number): now hovers the number and expects a tooltip with the full text (shared Truncate, no `title` attribute). `test.fail` removed.
- Deflaked "/leads: a long name is truncated": the cut check ran once before the table columns settled and failed about 1 run in 4 on a clean tree. It now polls (`expect.poll`).
- `e2e/README.md`: no open known defects.

## Remaining test.fail specs
None. The four QA noted were D1 to D4 and all four are fixed.

## Results
`E2E_PORT=5417 VITE_USE_MOCKS=true pnpm e2e --force`: 132 passed, 0 skipped, 0 failed, on 3 consecutive runs after the deflake.

## Still guards the fix
These specs were `test.fail` (passing only while the bug existed), so each already failed against the old code. Their assertions are unchanged (geometry overlap, card right edge vs column, line height of the time range), and D1 fails if no tooltip appears. Reverting the CSS or the Truncate wiring turns them red.

## Gaps
- D5 check (non-mock build with custom `--outDir` has no `mockServiceWorker.js`) is not added; needs a build step, offered as a follow-up.
