# Frontend report: Phase 4a invoice screens
Branch `web/phase4a-invoices`. Screenshots in `screenshots/2026-12-19-phase4a-invoices/`.

## What changed
1. **Invoices list** (`routes/invoices.tsx`, `components/invoices/*`): four summary tiles (Overdue, Waiting for payment, Drafts, Paid last 30 days, each a filter), search by number, name or job, city filter for admins, segment tabs with counts, overdue rows first with a lime edge marker, part-paid bar, 8 per page with j/k keys, CSV download. Loading skeleton, empty state with a next step, error state with Try again. Detail panel beside the list from xl width, a sheet below it.
2. **Invoice detail** (`invoice-detail.tsx`): dates, lines, subtotal, discount (+ staff-only reason), VAT from the response, total, paid, amount due, payments, status timeline, link to the job. "Send invoice" (due in 0 to 90 days, says nothing is emailed and the invoice locks) and "Void this invoice" (reason required, blocked with an explanation once money was received).
3. **Print preview** (`print-preview.tsx`, `index.css`): A4 paper with no discount reason and no void reason. Print CSS resets Tailwind v4 `translate`; a PDF render gave one clean A4 page.
4. **Create invoice** (`job-invoice-action.tsx`, `create-invoice-sheet.tsx`, job sheet footer): managers only, DONE or PAID jobs only. A quoted job sends only `{jobId}` and opens the draft. A job without a quote opens an editor (price list, up to 5 own charges, discount + reason, live totals from `computeInvoiceTotals`). An existing live invoice shows as "Open INV-...". `job_has_invoice` gives a toast with the link.
5. **Plain-language errors** (`lib/invoice-errors.ts`): by `code`, never by text, for every code in the contract.
6. **Role gating**: Invoices nav only for ADMIN and CITY_MANAGER; STAFF and SUBCONTRACTOR see "You can't open the Invoices page". "My invoices" is gone for partner teams.
7. **Mock mode mirrors the API** (`mocks/phase4.ts`, `fixtures.ts`): INV-000123 numbering, totals from `computeInvoiceTotals`, 409s (`job_has_invoice` with number, `invoice_invalid_transition`, `invoice_has_payments`), `job_not_done`, quote copy plus deposit, freeze after send, city scope, role gating. Seed has lines, discounts, deposits, part-paid, void and draft rows. Mock DB key bumped to v6.
8. Needs-you and notifications use `isOverdue`; legacy `/api/invoices` mock handlers removed.

## Verified in the browser (Playwright MCP, mock mode)
- 1440px dark and light, 360px dark: list, detail, send, void (2 character reason refused, success toast, Void tab count), preview, create sheet errors, create then open.
- Hostile data (very long name, 21M peso amount): no horizontal scroll at 360px, names cut with ellipsis.
- Empty data, error scenario, STAFF and SUBCONTRACTOR (no nav item, permission-denied page).
- axe (wcag2a/aa/21aa/22aa) clean on list normal and hostile in light and dark, and on the 360px sheet, send dialog, void dialog errors, preview and create sheet errors.

## Checks
- Unit: 13 files, 74 tests pass (new `mocks/phase4.test.ts`, 9 cases).
- Typecheck passes. Lint: warnings only, none in the new files.
- e2e mock suite on `E2E_PORT=5481`: 171 pass, 11 fail. All 11 are in QA-owned specs that still expect the old screen (see handoff).

## Backend requests
- `amountDueMinor` on the invoice list item (tiles show "Worth" of totals, not what is still owed).
- A company name source for managers (the printed copy omits it outside mock mode).
- A search parameter `q` on `GET /invoices` (the list is read whole, up to 500, and searched on screen).
- Contract note: the brief said void reason 5 to 500; `INVOICE_VOID_REASON_MIN` is 3. I followed the contract.
- Reminders and payments are 4b; the UI has none.

## Skills
- `impeccable`/design critique pass: used to tighten the 360px tiles (4 stacked tiles became a 2 column grid, compact overdue chip) and the print layout.
- `tanstack-query-best-practices`: no optimistic updates on money; detail cache set from the response; invalidation of invoices, jobs, dashboard and notifications; `mutateAsync` where the component unmounts.
- `web-design-guidelines`/a11y: labels, focus, dialog semantics, axe runs above.
