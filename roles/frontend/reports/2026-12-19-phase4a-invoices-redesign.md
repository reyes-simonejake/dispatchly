# Frontend report: Phase 4a invoices, redesign after owner review of PR #97

## Skills actually invoked (Skill tool, this session)
- `impeccable`: used for the critique of the old 360px list and the layout/typeset/polish pass. The context launcher script was not run; I read the project files directly. Verdict on the old screen: four identical icon tiles plus a lime outline, a wordy header, an edge stripe on overdue rows, clipped tabs.
- `frontend-design`: one memorable thing (the single late-money figure), everything else quiet; no eyebrow labels, no icon-in-circle, no stripe.
- `ui-ux-pro-max`: touch targets 44px, one reading order per row, amount as anchor, reduced motion kept.
- `web-design-guidelines`: tabular numerals, truncation with full text on hover, labels kept, focus rings kept.
Not used: the search script of ui-ux-pro-max (no new palette wanted; original palette only).

## What changed (apps/web only)
- Summary: 4 tiles replaced by ONE card: the late amount as the single big figure, one plain sentence, and a slim 4-way strip (Overdue, Waiting, Drafts, Paid) in one row at 360px. Lime appears once: the count pill on Overdue, the same pill the bell uses. Region and button names kept ("Invoices at a glance", "Overdue", "Waiting for payment", "Drafts", "Paid, last 30 days").
- Header: title plus one compact action ("Invoice a job") and the "..." menu on one row; the explanatory sentence shows from 640px up.
- Overdue marker: edge stripe removed from rows. Late is shown with a heavier amount, an icon, and the words "N days late"; the status text says Overdue.
- Rows: number, customer and "where it stands" down the left, amount right-aligned (tabular, heavier when late), status under it, hairline dividers, 76px rows. First invoice is no longer shown as selected on phones.
- Tabs: Overdue now second, so it is never clipped; the next tab is cut by the edge with the fade as the scroll cue. List panel padding reduced on phones; search and city share one row.
- Detail sheet and side pane: a "Still to pay" figure and the plain standing line lead the body, same language as the list.
- Print preview: below 640px the price column folds under the description and amounts wrap. Fixes QA's 360px defect (dialog 328/328 wide with the 21M peso line).
- Create-invoice sheet no longer swapped for the "Open INV-..." link while open (job-invoice-action.tsx).
- Unit fix: phase4.test.ts now stubs sessionStorage (CI `unit` was failing on it).

## Verified
Playwright screenshots in `screenshots/2026-12-19-phase4a-invoices-redesign/`: 360 dark, 360 light, 430 dark (overdue tab), 360 sheet, 360 hostile list, 360 hostile preview, empty 360, desktop light and dark. Before: `screenshots/2026-12-19-phase4a-invoices/final-list-360-dark.png`.
Lint 0 errors, typecheck clean, unit 74/74. e2e mock (invoices, data-modes, a11y specs) against my own dev server: 85 pass; failures are the 3 expected spec changes listed in the handoff.
