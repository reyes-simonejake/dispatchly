# qa → frontend
**Task:** fix four layout defects found in the phone and hostile-data pass (Dashboard, Inquiries, Jobs board, Invoices, Today, empty states; light and dark at 360px).
**Why:** each has a test in `e2e/tests/data-modes.spec.ts` marked `test.fail(...)`. When you fix one, that test starts failing with "expected to fail": remove its `test.fail` (QA will do it if you tell us) and it becomes a regression guard.
**Screenshots:** `roles/qa/screenshots/2026-12-10/`.

| # | Severity | Where | What | Repro |
|---|---|---|---|---|
| D3 | Medium | Jobs board, phone | Cards are about 15px wider than their column and go past the screen edge (card right 363 vs column right 348 at 360px). The price is cut ("₱14,800.0"). | `?data=normal`, 360px wide, `/jobs?view=board`. `phone-board-dark.png`. Test: "jobs board on a phone". |
| D2 | Medium | Inquiries, desktop | The call / message / give buttons that show on row hover are drawn on top of the Person cell (name and service line), not at the row's right end. They hide the name and block hovering the right part of a long name, so its tooltip is hard to reach. | 1280px wide, `/leads`, hover any row. `desk-leads-hostile-rowhover.png`. Test: "row hover actions do not cover the person's name". |
| D4 | Low | Today, phone | A time range wraps and leaves "AM" or "PM" alone: "8:00 AM to 10:00 / AM", "11:00 AM to 3:00 / PM". Use a no-wrap range or a smaller size. | staff persona (Bea), 360px, `/today`. `phone-today-light.png`. Test: "a job's time range does not leave AM or PM alone on a line". |
| D1 | Low | Invoices list | The invoice number "# INV-LIVE-1796634312807" is cut with an ellipsis and has no `title` or tooltip, so the full number cannot be read (the customer table cells already use `Truncate` with a tooltip). | `?data=hostile`, `/invoices`, 360px. Test: "a cut invoice number keeps its full text in a title or tooltip". |
| D5 | Low (build) | `apps/web/vite.config.ts` | `drop-mock-service-worker` deletes `./dist/mockServiceWorker.js` by a fixed path. A production build with `--outDir somewhere/else` (without the mock flag) keeps `mockServiceWorker.js` in the output. Use the resolved `build.outDir` (`config.build.outDir`) instead. No test yet; the new SEC-09 spec builds into the default `dist`. | `env -u VITE_USE_MOCKS pnpm --filter @dispatchly/web exec vite build --outDir /tmp/x` then `ls /tmp/x`. |

**Notes, not defects:**
- Invoices on a phone show only the avatar initials, number and amount per row. The customer name is not on the row, so you cannot tell who owes without opening it. Consider the name in place of "# INV-2191" or under it.
- The empty-state secondary button (apricot, filled) is as loud as the primary in dark mode (`phone-invoices-empty-dark.png`, `phone-board-empty-dark.png`). A quieter outline would keep one clear next step.
- The first invoice row in dark mode looked white in a full-page capture (`phone-invoices-dark.png`), probably the hover state from the mouse position. Worth a glance that hover in dark uses a dark surface.
**Acceptance:** the four `test.fail` tests are green once `test.fail` is removed; `pnpm e2e` stays green.
