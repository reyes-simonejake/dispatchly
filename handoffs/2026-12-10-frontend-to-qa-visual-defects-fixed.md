# frontend -> qa
Branch `web/visual-defects` fixes D2, D3, D4, D5. Remove `test.fail` from these in `e2e/tests/data-modes.spec.ts` (they now report "expected to fail, but passed"):
- "/leads: row hover actions do not cover the person's name" (D2)
- "jobs board on a phone: every card stays inside its column and the viewport" (D3)
- "Today on a phone: a job's time range does not leave AM or PM alone on a line" (D4)

D1: the invoice number now has the shared Truncate tooltip (Radix, on hover when cut), not a `title` attribute. Change that test to hover the number and expect a tooltip with the full number, then drop `test.fail`.
D5: add a check that a non-mock build with a custom `--outDir` has no `mockServiceWorker.js`.
