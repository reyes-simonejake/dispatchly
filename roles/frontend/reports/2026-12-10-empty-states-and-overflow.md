# Empty states and overflow pass (2026-12-10)

Branch `web/empty-states-and-overflow`, based on main.

## What changed
- **Dev data switch (mock mode only).** `?data=empty` (business set up, no activity), `?data=hostile` (80-character names, 140-character emails, very long unbroken address, 12-digit peso totals, missing phone/email/owner/price) and `?data=normal`. Lives in `mocks/db.ts` and `mocks/fixtures.ts`, so it is never in a non-mock build (checked: `vite build` output holds no mock files). The older "Practice view" scenarios still work.
- **Overflow bugs found and fixed**
  - Inquiries: the hidden call/message/hand-over buttons reserved 104px inside the Person cell at all times, squeezing names to about 25px ("Ki..."). They now overlay on hover or focus.
  - Big amounts clipped or ran under the row menu (Jobs price, invoice list, invoice detail tiles, board cards). New `formatMoneyFit`: exact until PHP 10M, then compact (PHP 9.9B), with the full amount in a title.
  - Crew Today card: a long unbroken address ran outside the card. Name clamps to 2 lines, address to 3, card has `min-w-0`.
  - Detail sheets: values were cut with no way to read them; they now wrap to 3 lines with the full value in a title. Sheet title and subtitle carry a title when clipped.
  - Team: "Not working now" was clipped; status column widened.
  - Kanban column header total and card price no longer push the layout.
- **One EmptyState** (`components/states/states.tsx`): paper tile with the screen icon, two ghost tiles, one lime dot, headline, one line of why, one next action (and an optional quiet second). Sizes: page, panel, compact. Also `ChartEmpty` (same height as the chart so nothing jumps, quiet skeleton plot, message on top) and `EmptyStrip` (one slim line above content that is usable but empty).
- **Screens covered:** Dashboard (the real layout now shows with deliberate dashes for KPI tiles that have no data, "Fills in after your first finished job" and so on, never 0%, NaN or a collapsed chart; empty chart; empty needs-you-now and sources panels; empty team card), Inquiries, Customers, Jobs (list, board, filtered-to-nothing board with Clear filters), Invoices, Calendar (empty day strip), Today (crew), notifications (empty, loading skeleton, error), command palette no results (names what you typed), filtered-to-nothing tables ("Clear filters"). Empty-state next actions are real: Add an inquiry / Book a job / Add a customer / Create an invoice open the form through `?new=1` (shared `useNewParam` hook).
- **Missing values:** one `Missing` cell (muted dash, "No phone", "No email", "No amount" as accessible name) used for phone, email, amounts, numbers, dates and the needs-attention tables.
- Also: `session_stale` and `token_expired` 401s map to a "Sign in again to continue" state and are never retried; pager clamps to `MAX_PAGE` from `@dispatchly/shared`.

## Handoff items
- Done before this branch (already in main, confirmed by reading code): CSV guard already catches TAB and CR; `live.ts` no longer reverts user-started jobs; a11y fixes (avatar initials in CSS, resize separator aria values) appear in place. I have not re-run axe. Handoff to QA to un-fixme and verify: `handoffs/2026-12-10-frontend-to-qa-unfixme.md`.

## Verification
- `pnpm typecheck`, `pnpm lint` (no errors; existing warnings only), `pnpm test` (13 pass, new `format.test.ts`), `vite build`, and `pnpm e2e` (78 passed, 10 skipped fixme) all green. e2e ran from a separate worktree on port 5391 because ports 5173 and 5199 were held by other running dev servers.
- Browser checks were done with the Playwright MCP before the instruction to stop using it: a text-overlap detector (text box intersections, document horizontal overflow) over 8 screens at 360, 640 (200% zoom of 1280), 768 and 1280, light and dark, hostile data: no overlaps or horizontal overflow after the fixes. Screenshots in `roles/frontend/reports/screenshots/empty-pass/` (before, mid, after).
- Not done after the stop instruction: a final screenshot of the Today card and board header after the last wrap fixes, and a dark-mode look at the new empty states. Those rely on code reading only.

## Remaining gaps
- Segment tab strips on narrow screens cut the last tab ("Wai...") and scroll; no edge fade yet.
- Invoices dark list and summary tiles were checked for overlap only, not redesigned.
- No colour tokens touched (a palette task follows).
