# Frontend report: "Needs you now" on phones (2026-12-11)

Branch `web/needs-you-now-mobile`, based on `main`. Only `apps/web` and `roles/frontend` changed. No colours or tokens changed.

## What was wrong (before, 360 / 390 / 430)
- A 640px table sat in a 300 to 370px card. The urgency chip was cut to "Wait"; "Since" and the row menu were off screen.
- Names were cut ("Reply to Cristina B..."). The full text was only in a hover tooltip, which a finger cannot reach.
- The internal number (LD-1, INV-2191) took a third of the width.
- "10 more on the Inquiries and Invoices pages" was plain text, so the rest could not be opened.
- The 768 card clipped the table too.
- The order was by creation date, so a 1 h 1 m wait sat below a 2 m wait.

## Layout choice
- A. One card per item with a full-width button. Very tall (about 150px each plus gaps) and seven lime or ink buttons compete with each other.
- B. **Chosen:** one list with dividers. Each row reads: urgency chip (icon and words), who, two short muted facts, and a quiet "Reply" / "Remind" / "Assign" pill on the thumb side. The whole row is one link. 5 per page; count next to the title.

Grouping by kind was rejected: it breaks "most urgent first" and adds headings on a small screen.

The list shows when the card is narrower than 40rem (container query), so phones and 768 get it. Wider cards keep the table.

## Also changed
- Desktop table: same new order, pages instead of the dead-end sentence, "Wants an office clean" (was "a office"), "with Kiko Abad".
- `SegmentTabs` takes a `className`; this card's tabs are 44px and full width on phones.
- The dashboard card info button has a 44px hit area.

## Skills
| Skill | What it changed |
|---|---|
| ui-ux-pro-max | UX search for touch targets and small-screen tables: stacked rows, 44px targets, spacing between targets |
| frontend-design | Lime stays on urgency only; action pills are neutral |
| impeccable | Loaded and used for the critique pass (cut names, awkward wrapping, repeated "No one on it"). Its context launcher was not run |
| react-patterns, tanstack-query-best-practices | One `useNeedsYou` hook on the existing query keys; pure `buildNeedsYou` |
| tailwind-v4-shadcn | Container query, existing tokens and `Button` only. No new primitive, so the shadcn MCP was not needed |
| web-design-guidelines | Real links, inset focus ring, `touch-action`, `aria-expanded`, state in the URL |
| typescript-react-reviewer | Moved the hook and the sorting out of the component file |
| dataviz | Not applicable (no chart) |

## Verification
- typecheck, lint (no new warnings), 28 unit tests, `vite build`, contrast (68 pairs, 0 failing): pass.
- `pnpm e2e` on `E2E_PORT=5471`: 132 passed.
- The very first `pnpm test` run reported a failure that was cut from the output; 25 later runs passed. Not identified.
- Playwright MCP: normal, hostile and empty at 360 / 390 / 430, light and dark; normal also at 768 and 1280; 1024 and 1440 light; loading, expanded, keyboard focus, Enter then Back. No sideways page scroll. The last expanded shot was retaken with a short Playwright script after the MCP timed out twice.
- Error state not exercised in the browser (unchanged code).

Screenshots: `screenshots/needs-you-now/before/` and `after/`.

## Round 2: sources tab and pagination

- "Where they found us" is a list on cards narrower than 52rem (source, campaign, earned, "3 of 12 booked" with an ink bar, ad cost). Wider cards keep the table, with slightly narrower number columns.
- "See all (n)" is replaced by pages of 5 on both dashboard lists: Previous / Next, "1 to 5 of 17", page numbers from 640px. Kept in the URL (`?todo=`, `?source=`), clamped when data shrinks, hidden when there is one page. A short last page holds its height with invisible rows (measured equal at 360 to 1440).
- The 5-row page replaces 7 on the desktop table, so a page number means the same on every screen.
- The table pager moved to `components/data-table/pager.tsx` and is now shared with Invoices. Its buttons are 44px on phones, use `aria-disabled` so focus is not lost on the first or last page, and hide when there is one page. All counts read "1 to 10 of 42".

### Other lists
| List | Paging |
|---|---|
| Inquiries, Customers, Jobs list, Team | Already paged (shared table) |
| Invoices | Already paged; now uses the shared pager |
| Customer history | "Show more", 20 at a time; left as is |
| Jobs board | None. Each column shows every job; paging a drag-and-drop board is not cheap. Worth a date filter or per-column "show more" |
| Notifications popover | None; it scrolls inside 26rem |
| Dashboard "People waiting" cities (5) and team (6) | Top-N with a link to the full page |
| Today, settings, calendar | Bounded by the day or the business setup |

### Verification (round 2)
- typecheck, lint (no new warnings), 32 unit tests, `vite build`, contrast: pass. `pnpm e2e`: 132 passed, in a temporary worktree because the user's dev server holds the Vite lock for this one.
- A first e2e run failed 2 tests: the page range had `role="status"`, which the tests count as loading. It now uses `aria-live`.
- Playwright MCP against the user's dev server on 5323 (client only): both tabs, first and last page, light 360 to 1440, dark 360 / 390 / 430 / 1280, hostile, empty, keyboard, open and Back, page past the end. Screenshots in `screenshots/pagination/`.

## Not done
- Jobs board and notifications popover are not paged (see above).
- Page numbers and card tabs are 36px or less from 640px up, as in the rest of the app.
- No API needs. Real-API paging of the dashboard lists is client side.

## Handoff to QA
At 390px: each dashboard list shows 5 rows, Next reaches the last page ("16 to 17 of 17"), a row opens `/leads?open=` or `/invoices?open=`, Back returns to the same page, and neither tab scrolls sideways.
