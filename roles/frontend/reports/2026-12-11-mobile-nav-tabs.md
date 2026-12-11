# Mobile navigation, filter tabs and phone layout

Date: 2026-12-11. Role: frontend. Branch: `web/mobile-nav-tabs`, off `origin/main`.
PR #44 (`web/needs-you-now-mobile`) was still open, so this branch is not stacked on it.

## The request
Recheck Jobs and every other section on phones and other widths, align and style the
navigation, make it accessible; then (added) choose the best layout with shadcn and make
it calmer and more premium.

The pasted symptom (each tab label and count on its own line) did not reproduce on screen
in Chromium or Playwright WebKit (WebKit: Jobs list only). The pasted text matches what
copying the strip gives. The strip still had real faults, listed below.

## Defects found and fixed
- Tab strip: 28px items, clipped tabs with no cue, selected tab not scrolled into view,
  announced as radio buttons, counts without a noun or thousands separator, squeezed to
  about 242-282px at 1024 and 1280.
- Many controls under 44px on touch screens.
- No city switcher under 640px. Account-menu submenus opened off screen. The Updates
  popover was wider than a 320px screen.
- Header actions and the calendar toolbar wrapped raggedly. The calendar name column left
  about 56px of timeline at 320. The add button on a calendar row only showed on hover.
- Board card titles overflowed; invoice rows truncated to "# IN..." at 320; the bulk bar
  wrapped; a lead sheet button overflowed; table addresses wrapped at 768.
- No safe-area handling.
- List cards on Jobs, Inquiries, Customers and Team nested a menu button inside a card button.
- Board cards and calendar jobs had accessible names that did not match their visible text.

## Layout choices
shadcn registry searched (sidebar and its blocks, tabs, drawer, breadcrumb, scroll-area,
pagination), `tabs-demo` read, audit checklist run, Radix Tabs checked in Context7.
Pictures are in `screenshots/mobile-nav/options/`; files ending `-mock` were mocked in the
browser, not built.

| Area | Options | Chosen and why |
| --- | --- | --- |
| Nav, 1280 | Icon rail / expanded sidebar (`sidebar-07`) | Rail. The mock of a 15rem sidebar squeezed the Jobs table until customer, service and cleaner truncated. The rail already has names, tooltips and `aria-current`. |
| Nav, 390 | Flat list / list with Settings set apart | Set apart. Same grouping as the desktop rail; daily destinations read as one block. |
| Tabs, 390 and 1280 | Scrolling pill row / one "Showing: ..." select | Pill row. Counts stay visible and one tap filters. A select hides both. |
| Header, 390 | All actions as buttons / primary plus "More page actions" menu | Menu. One clear lime action, one row instead of two or three. |
| Header, 1280 | Buttons / menu | Buttons stay. There is room, and hiding them adds a click. |

Not adopted: shadcn `Tabs` (these are filters, not tab panels, so a group of toggle buttons
is the right semantics), `Sidebar` (see above), `Drawer` (the existing `Sheet` is already an
accessible dialog, and Drawer adds a dependency), `ScrollArea` (native scrolling is enough),
`Breadcrumb` (no nested routes). No new dependency and no colour or token change.

## What changed (apps/web only)
- `data-table/toolbar.tsx`: one scrolling row, edge fade, selected tab kept in view,
  `aria-pressed`, arrow keys, names such as "Today, 3 jobs".
- `ui/*`, `icon-button`: 44px on coarse pointers.
- `shell/*`: safe areas, city switcher in the phone menu, inline account options on phones,
  Settings at the bottom of the phone menu.
- `header-actions.tsx` (new, shadcn `DropdownMenu`): used by Jobs, Inquiries, Customers, Invoices.
- `data-table/card-button.tsx` (new): the name is the card's button, stretched over the card.
- Calendar, board, invoice list and sheets: phone sizing and the accessible names.

Screens not listed here were left as they were.

## Verified
- `pnpm typecheck`, `pnpm lint` (no errors; web has warnings), web unit tests passed,
  web build (no MSW in `dist/assets`), contrast script 68 pairs with 0 failing.
- `VITE_USE_MOCKS=true pnpm e2e`: 132 passed, including the axe spec.
- Extra axe run (WCAG 2.0-2.2 A and AA), 390 and 1280, light and dark, main routes and the
  phone menu: 0 violations.
- Screen sweep at 320, 360, 390, 430, 600, 640, 768, 1024, 1280 (640 stands in for 200%
  zoom), light and dark. Before the last scroll-box fix, the week calendar scrolled the page
  sideways; calendar and board were re-run after it: no page overflow, nothing off screen,
  no wrapped labels. Controls under 44px went from thousands of hits to the items under
  "Left".
- Keyboard: arrows, Home, End and Space on the tabs; the header menu opens with Enter and
  returns focus on Escape; on the four card lists, tap and Enter open the record and the
  menu button opens only the menu.
- A 12,345 count was checked by injecting the text into the badges.

Screen-reader names were checked through the accessibility tree and axe, not with VoiceOver.

## Skills
`react-patterns`, `tailwind-v4-shadcn`, `tanstack-query-best-practices`,
`typescript-react-reviewer`, `frontend-design`, `impeccable`, `ui-ux-pro-max`,
`web-design-guidelines` and `dataviz` were loaded and read as guidance; their helper scripts
were not run. They informed the touch-target, focus, semantics and one-primary-action
choices. No data fetching or chart encoding changed, so the TanStack and dataviz skills
changed nothing.

## After PR #44 merged
`main` was merged into this branch. This branch's tab strip is kept; #44's dashboard
`className` on `SegmentTabs` is dropped (it held the tabs at 28px on touch tablets). #44's
pager and phone lists are kept, and the pager and page-size select are now 44px on touch
screens. Also fixed: page header actions now wrap below the title instead of squeezing it
(the dashboard greeting ran to three lines at 768). Checked dashboard and Jobs at 390, 768
and 1280 (`screenshots/mobile-nav/after/merged-*`).

## Left
- The booking form's hidden honeypot field is small on purpose.
- Calendar grids scroll sideways inside their own card, by design.
- `theme-color` follows the operating system, not the app theme.
- No real iOS device or notch test. Spacing was not audited against an 8pt grid screen by screen.

## For QA
Worth covering in `e2e/`: tab `aria-pressed` and names; the phone menu city picker; inline
account options on phones; "More page actions" on phones; card name opens the record while
the menu button does not; no page overflow at 320 (include the week calendar and board).

## For Backend
Nothing needed.
