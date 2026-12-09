# QA report: un-fixme, data modes and phone pass (2026-12-10)
Branch `qa/unfixme-and-visual`, based on `main` at e326ed8 (Lagoon and Apricot palette).

## 1. Un-fixme (already done on main)
The 10 tests were enabled in cf9e66a (KNOWN_RULES and disableRules gone) before the handoffs were written, so there was nothing left to change. Against current main: `pnpm e2e` ran 3 times in a row, 80 passed, 0 skipped, 0 flaky, before adding the new specs. The earlier flaky `Invoices: no violations at all` (light) has not reproduced since the scan waits for fonts and running animations (`settled()` in a11y.spec.ts); it was a contrast reading taken mid-fade. No real violation found.

## 2. New coverage (`e2e/tests/data-modes.spec.ts`, `e2e/tests/sec09-prod-build.spec.ts`)
- `?data=empty`: Inquiries, Customers, Jobs, Invoices, Today (cleaner) show the shared empty state with a next-action link and no table rows; Dashboard shows "Nothing to do yet", "No money yet", a next action and no NaN/undefined; the choice sticks across a reload and `?data=normal` restores demo data; Today heading "Nothing booked for today".
- `?data=hostile`: no sideways overflow (page, main, and any element past the viewport outside a scroll container) on Dashboard, Inquiries, Customers, Jobs, Invoices, Today at 360, 768, 1280 (18 tests). Long names are cut and the tooltip shows the full text (Customers, Inquiries); a huge amount keeps the full value in `title`.
- Contrast: axe `color-contrast` on Inquiries, Jobs, Customers, Invoices, normal and hostile data, light and dark (16 tests). All clean on the new palette.
- SEC-09 (3 tests): a build without the flag has no `mockServiceWorker.js`, no `setupWorker`, no `dispatchly.mock-data-mode` and no `x-demo-persona`; the preview server serves no worker script; `?data=empty` and `?data=hostile` store nothing and register no service worker.
- Known defects as `test.fail` (4): D1 to D4, below.
- Final: `pnpm e2e` 132 passed, 0 skipped, 3 consecutive runs (about 37 s each, local, 5 workers).

## 3. Exploratory pass (Playwright MCP, 360px, light and dark)
Looked at: Dashboard empty (light), Jobs list (dark), Jobs board (dark and empty dark), Invoices (dark, hostile light, empty dark), Today (light, empty dark), Inquiries hostile (desktop). Screenshots: `roles/qa/screenshots/2026-12-10/`. Browser access to `roles/qa/screenshots` is limited to the main checkout, so shots were taken into `.playwright-mcp/` and copied.

## Defects (details and repro in `handoffs/2026-12-10-qa-to-frontend-visual-defects.md`)
- D3 Medium: Jobs board cards overflow their column on a phone, price cut.
- D2 Medium: Inquiries row-hover actions cover the person's name.
- D4 Low: Today time range leaves AM/PM alone on a line at 360px.
- D1 Low: invoice number cut with no tooltip.
- D5 Low (build): `drop-mock-service-worker` ignores a custom `--outDir`.

## Handoffs written
- frontend: the defects above.
- devops: exact SEC-09 CI command (`handoffs/2026-12-10-qa-to-devops-sec09-ci.md`).

## Gaps
- Backend Phase 2 handoff: none present, skipped.
- Phone pass not done for: Calendar, Customers, Team, Settings, detail sheets; empty Inquiries and Dashboard in dark; hostile data on phone in dark.
- No automated visual-diff (screenshot) tests; layout is guarded by geometry assertions only.
- The a11y axe scan covers 4 screens; Jobs, Customers, Calendar and the detail sheets are only checked for color-contrast.
- Tests use the mock API only; no real-API e2e until backend Phase 2.
