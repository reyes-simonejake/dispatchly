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

## Polish round (owner follow-up): what was actually run
Skills invoked with the Skill tool this round: `impeccable` (critique then polish), `web-design-guidelines`, `frontend-design`. `ui-ux-pro-max` was not re-invoked. impeccable's context launcher and the guidelines file review were not run as scripts: I judged the rendered screenshots by eye against those rules and did not produce a file:line findings list.

Changed: one status word per late row ("N days late" left, prior status right); search placeholder "Search invoices…" with the long accessible name kept; summary strip shows money (counts stay in the tabs, Overdue keeps its count for QA's spec); hero is "Owed to you" from `amountDueMinor`; no avatars; overdue chip is a quiet ink chip; search is the server's `GET /invoices?q=` (placeholder data keeps rows while it loads; "No invoices match" for no hits); printed copy uses `invoice.companyName` (mock supplies it, long name in hostile data); mock handler supports `q`; row-shaped loading skeleton.

Judgement call: with the search server-side, the first cut made the summary follow the search words. On screen that made "Owed to you" jump while typing, so the summary is global again (a second query with the same key when nothing is typed, so no extra request) and only the tabs' counts and the list follow the search.

Screenshots (Playwright MCP, mock mode): `screenshots/2026-12-19-phase4a-invoices-polish/` list at 360/430/1440 in light and dark, loading (360 dark and light), no-match search, empty, hostile, 360 detail sheet, desktop pane. The sheet, empty and hostile shots were taken before the final skeleton and global-summary edits except where noted by the loading shots; list shots at 360/430 show the global-summary behaviour only through the no-match shot.
Whole mock e2e suite: 216 of 216 passed on the commit before the global-summary and skeleton edits (E2E_PORT 5433 run is the re-run, result in the PR note).
