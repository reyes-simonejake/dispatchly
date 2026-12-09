# Frontend report: visual defects D1 to D5 (2026-12-10)

Branch `web/visual-defects`, based on `main`. One commit per fix.

| # | Fix | Files |
|---|---|---|
| D3 | Board list column is `minmax(0,1fr)`, `li` and card are `min-w-0`; price is `whitespace-nowrap shrink-0` (no truncate), the assignee name truncates instead. | `apps/web/src/components/jobs/job-board.tsx` |
| D2 | Call / message / give buttons moved out of the Person cell into the trailing actions cell (9.5rem), left of the menu. They can no longer cover the name or its tooltip. | `apps/web/src/routes/leads.tsx` |
| D4 | Each time is nowrap with non-breaking spaces; the range can only break at "to". | `apps/web/src/routes/today.tsx` |
| D1 | Invoice number uses the shared `Truncate` (tooltip when cut). | `apps/web/src/components/invoices/invoice-row.tsx` |
| D5 | Mock worker removed from the resolved `build.outDir`. Checked: a non-mock build into another outDir has no `mockServiceWorker.js`. | `apps/web/vite.config.ts` |
| Note | Phone invoice rows show the customer name (hidden from `sm` up, where the table shows it). | invoice-row.tsx |
| Note | `LinkButton` defaults to outline, so empty-state secondary buttons are quieter than the primary in both themes. | `apps/web/src/components/link-button.tsx` |

## Verification
- typecheck, lint (existing warnings only), unit tests (17), `vite build`: pass.
- e2e ran in a scratch worktree of the QA branch with these commits cherry-picked (I do not edit `e2e/`): 129 passed, 3 "expected to fail, but passed" (D2, D3, D4, as intended).
- D1: the QA test wants a `title` attribute; `Truncate` uses a tooltip, so that `test.fail` still passes as "failing". See handoff.
- Visual screenshots with the Playwright MCP were not possible: the worktree sits outside the MCP's allowed file roots and the screenshot did not land on disk. Fell back to the test runner's geometry checks (card inside column and viewport, name not covered, no lone AM/PM). Not eyeballed: dark-mode empty-state buttons at 360/768/1280, hover surface in dark on invoice rows.
