# QA report: Phase 4a invoice screens, specs brought up to date (2026-12-19)

Worktree branch `qa/p4a-specs`, pushed to `web/phase4a-invoices` (PR #97, frontend-owned) after merging `origin/main`. Tests, fixtures and docs only; nothing under `apps/`.
Handoffs read: `handoffs/2026-12-19-frontend-to-qa-phase4a-invoices.md`, `handoffs/2026-12-18-backend-to-qa-phase4a-api.md`, and the frontend and backend reports.

## The 11 failing specs, now on the real new behaviour (no assertion weakened, nothing skipped)
- `a11y.spec.ts` Invoices (light, dark) and `data-modes.spec.ts` "status chips stay readable" Invoices (4): the ready check now waits for the "All, N invoices" tab and the first invoice row instead of a "Send reminder" button (4b).
- `data-modes.spec.ts` empty Invoices: the link is "See finished jobs".
- `data-modes.spec.ts` hostile: **the handoff's claim does not hold.** At 360px the number `INV-LIVE-1796634312807` now fits (193 px of room); the cut text is the customer name. Two cases now: the customer name is cut at 360px with its full text in a tooltip, and the invoice number is cut at 320px with its tooltip. Both assert the cut and the tooltip.
- `access.spec.ts`: `/api/v1/invoices`, body `{items, total}`.
- `smoke.spec.ts` and `flows.spec.ts`: partner teams have no "My invoices" and no Invoices (persona fixture: nav is Today, My jobs; `/invoices` is in its denied list, and the deep-link table has the permission-denied case); the palette lists no Invoices entry for them. STAFF was already denied.

## Added, mock (`e2e/tests/invoices.spec.ts`, 30 tests, 60 of 60 on a double run)
Tab counts equal the API; each tile opens its tab (and the Overdue count equals the API's); the Drafts and Void tabs; search by number, job, customer, no match and Clear filters; paging (range, Next, Previous, last page remainder); overdue first; part-paid bar. Create: quoted job (draft copying the quote, discount reason and deposit, amount due = total - deposit), no quote (editor, live totals equal `computeInvoiceTotals`, discount needs its reason, saved totals equal the shared function), existing invoice (`Open INV-...` link), not finished (no button), API refusals. Send: 0 days (due = sent, dialog says nothing is emailed, a second send is 409 with the plain text), 0 to 90 range (91, text and empty refused, 90 accepted), deposit gives Part paid. Void: 2 characters refused, 3 accepted, Void tab count +1, reason on the timeline, no more buttons; part-paid disabled with its reason and 409 from the API; re-invoice after a void. Printed copy: no discount reason, no void reason, "Nothing, it is void". 360px normal and hostile (list, sheet, preview). Managers only: STAFF and partner team no link, no-access page, 403 on all five routes; city manager sees only own city, another city's id answers like an unknown one.
Helpers: `fixtures/invoices-mock.ts` (calls as a persona, finished jobs for the three create paths, a voided invoice), `fixtures/shared.ts` (`computeInvoiceTotals` imported from `packages/shared/src`, so no test holds a second copy of the arithmetic).

## Added, real API (`e2e/real/invoices.spec.ts`, 19 tests, passes twice on one database)
Create from a quoted job with a discount (lines, reason, totals equal the quote and the shared function; read back; found by job); 409 `job_has_invoice` naming the first, 409 `job_not_done`; 422 `invoice_lines_from_quote`; 400 on a client number, total, status or bad id; numbers are consecutive and a voided job gets a new one; send 0 days (due = issued exactly), 14, 7 default, 90 exactly, 91/-1/1.5/"7"/1000 are 400; void 3 to 500 (7 refusals), final, 409 on a second void or send; part-paid 409 `invoice_has_payments`; STAFF and partner team 403 on all five routes, 401 signed out; another city 404 with the unknown id's body on read, send, void and create; list scope; seeded invoices (totals and amount due equal the shared function); seeded part-paid with a deposit (amount due = total - deposit); seeded draft sent and seeded finished job invoiced (annotated when an earlier run used them); `overdue=true/false` against a computed expectation; paging bounds (page 0, -1, pageSize 0, 101 and bad status/overdue all 400); and two screen tests (Create invoice from the job sheet, preview without the discount reason, Send for 0 days, Void with a reason, `Open INV-` link; partner team has no Invoices).

## Run (throwaway Postgres 16 and Redis 7 containers on 56432 and 56379, all migrations and the seed, API as `dispatchly_api`)
- Mock suite on `E2E_PORT=5611` (a port the config does not reuse): **215 passed** (was 171 passed, 11 failed on the PR).
- `playwright.real.config.ts` full: **125 passed, 4 skipped** (`redis.spec.ts` needs `REDIS_SERVER_BIN`, which CI provides).
- `tsc --noEmit` in `e2e`: clean.

## Known flaky booking-sheet tests (`phase3.spec.ts`): found and fixed
Under load (8 workers, 6 repeats) 7 of 12 runs of "an address outside the covered area" and "a quote the customer accepts ... can be booked" failed; at 12 workers 12 of 16. The old note blamed a re-navigation (F1). It is not: choosing the accepted quote starts a request for its customer's saved addresses; when it answers, "Where" switches to a saved address and the Street address and Postcode fields disappear (their text is lost). The tests typed first and retried the whole form in a `toPass` loop, which lost the race on a slow runner. New helper `fillOutsideAddress`: choose the quote, wait for the "Where" select (it appears when the addresses arrive), choose "A new address", then type and check the values. No loop, no sleeps; both tests use `test.slow()` for the cold dev server. After: 20 of 20 at 10 workers, and the whole file 180 of 180 (6 repeats, 8 workers). Also `inWorkingHours` in `fixtures/jobs.ts` ignored seconds, so a start at 14:00:03 ended at 16:00:03, outside the 16:00 shift, and `bookJob` answered 409 `OUTSIDE_HOURS` now and then (seen once in this work). It now counts seconds and milliseconds.
Rate limit: a finished job takes about twenty calls and the limit is 240 a minute per address, so the first draft of the real spec hit 429 on a crew call. Each finished job in the new spec is made from its own address (`ownAddress()`).

## Findings
1. **Frontend, low**: the invoice preview dialog scrolls sideways at 360px when a line is very large (hostile data, 21M pesos): the paper is 390 px wide in a 328 px dialog. Test is `test.fail` in `invoices.spec.ts`; handoff `handoffs/2026-12-19-qa-to-frontend-invoice-preview-360.md`. The list and the sheet are fine.
2. **Frontend, low (observation)**: `JobInvoiceAction` swaps the Create invoice sheet for the `Open INV-...` link as soon as its invoice query finds a live invoice, which unmounts the open editor and drops what was typed. Seen in the mock when a second manager invoices the job; in real life it needs a refetch (window focus) after somebody else's invoice. The 409 `job_has_invoice` alert with its link in the sheet is therefore not reachable from the screen in that case; the API answer is tested.
3. **Frontend, handoff wording**: the dialogs are named "Send INV-...?" and "Void INV-...?" (the buttons say "Send invoice" and "Void invoice"); the specs use those names.
4. **Mock fidelity, low**: the mock ignores `?cityId=` for a manager (answers with their own city); the real API intersects it (a manager asking for another city gets an empty list). `access.spec.ts` asserts the mock behaviour; the real spec asserts the real one. Both are safe (never another city's rows).
5. Frontend asked for (backend): `amountDueMinor` and a `q` search on the list item. Not in 4a; the list tiles show "Worth" the totals. Tests do not assume them.

## Coverage gaps
- A job with no quote cannot be made over the API (every booking has a quote), so `job_has_no_quote` and the typed-lines path are covered by the mock and the backend integration tests only.
- A deposit carried onto an invoice is checked on the seed (part-paid with a deposit) and in the mock; the real accept-pays-deposit path is 4b (payments).
- `invoice_frozen`, the COMMIT-time sum mismatch and the customer-merge re-point are backend integration only.
- The printed copy is checked on screen; the A4 print layout (CSS) is not.
- Company name on the printed copy is mock-only (no API source yet).
- Reminders, payments and refunds are 4b.
