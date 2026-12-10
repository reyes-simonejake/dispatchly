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
- B. **Chosen:** one list with dividers. Each row reads: urgency chip (icon and words), who, two short muted facts, and a quiet "Reply" / "Remind" / "Assign" pill on the thumb side. The whole row is one link. First 5, then "See all (n)"; count next to the title.

Grouping by kind was rejected: it breaks "most urgent first" and adds headings on a small screen.

The list shows when the card is narrower than 40rem (container query), so phones and 768 get it. Wider cards keep the table.

## Also changed
- Desktop table: same new order, "See all (n)" instead of the dead-end sentence, "Wants an office clean" (was "a office"), "with Kiko Abad".
- `SegmentTabs` takes a `className`; this card's tabs are 44px and full width on phones.
- The dashboard card info button has a 44px hit area.
- "See all" is kept in the URL (`?show=all`), so Back returns to the long list.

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

## Not done
- The "Where they found us" tab is still a sideways-scrolling table on phones (outside this request).
- No API needs.

## Handoff to QA
Worth adding at 390px: the "Needs you now" list shows 5 rows, "See all (n)" shows n rows, a row opens `/leads?open=` or `/invoices?open=`, Back keeps the list open.
