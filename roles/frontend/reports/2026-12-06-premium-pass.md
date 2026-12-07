# frontend: Premium pass (shell, Dashboard, Leads, Invoices, then the other screens)
**Status:** done. Nothing is committed; all changes are in the `web/shell` working tree for review.

**Brief:** make the shell, Dashboard, Leads and Invoices look like the inspo set, following it closely as the coordinator asked. The shell, bento and table style come from the Finexy shot. Invoices follow the CRM shot: summary strip, filters row, segmented tabs and list → detail. Cards with avatars and list → detail follow the Deigo / Real Estate shots. Hard rules still applied: three colours (ink, paper, accent `#FF5B1F`), no real brands, logos or photos (initials avatars only), fictional data and WCAG AA. Later coordinator messages added: icon centring checked by measurement, one set of cell formats, spacing, motion and readability.

## Skills used (in order)

| # | Skill | What it changed |
|---|---|---|
| 1 | `ui-ux-pro-max` | Gave the table pattern: checkbox column with a bulk bar, cards below `md`, truncation with a way to see the full text, sorted bars with direct labels. Its glass/blue SaaS style suggestion was rejected because it breaks the brief. |
| 2 | `frontend-design` | Accent goes in one place per card: the Revenue tile, the top city bar, act-now statuses and the primary button. Copy is specific ("7 leads are past the first-reply target in all cities") with no filler. No tracked-out eyebrows, numbered markers or decorative gradients. |
| 3 | `impeccable` (shape, then detector) | Operate mode, so the inspo layouts were copied precisely rather than reinterpreted. `impeccable detect --json` reports **0 findings**, both with `--changed` and across all of `src`. |
| 4 | `tailwind-v4-shadcn` | Kept the 4-step token architecture. Added the `surface-tile`, `hatch-accent` and `nums` utilities and a `.theme-dark` subtree scope for the ink invoice panel. Added motion tokens in `@theme inline`: `--ease-out-soft`, `--duration-fast`/`--duration-base`, and the default transition duration and easing. shadcn primitives (checkbox, popover, dropdown, select, tooltip, sheet, button, toggle-group, chart) are restyled away from their defaults. |
| 5 | `react-patterns` + `tanstack-query-best-practices` | Query keys are `[personaId, entity, {city}]`. Each mutation invalidates the entities it affects: leads, dashboard, notifications, invoices, jobs. No server data is copied into local state; filtering and segment counts are derived in render. URL setters are stable (`useCallback`) so memoised column definitions don't rebuild. `useWatch` replaces `form.watch`. The impure `Date.now()` moved into a lazy `useState`. |
| 6 | `dataviz` | Paid/unpaid weekly bars are a stacked bar: ink for paid, hatched accent for unpaid (texture as secondary encoding), with a legend and 2px surface gaps. Revenue by city is monochrome with the top city in accent and direct labels. Each chart has a hover tooltip and an `aria-label` data summary. The validator results are below. |
| 7 | `web-design-guidelines` | Search placeholders end with "…". Dashboard tabs are in the URL (`?revenue=city`, `?table=sources`). Lost leads and inactive staff get an **Undo** toast instead of an immediate destructive change. Clearing invoice filters is a single URL write (three writes in a row had raced). |
| 8 | `typescript-react-reviewer` | No critical findings: no state mutation, no `useEffect` for derived state, no index keys on dynamic lists, `noUncheckedIndexedAccess` is on, and the one `any` (mixed column definitions) has a comment. Fixed: the ref read during render in Staff and the impure render call in Jobs. Follow-up: `invoices.tsx` (790 lines) should be split into files for the summary, list and detail. |

**MCPs used:**
- **shadcn MCP** (`@shadcn` registry): searched items and examples. Components were installed with the CLI from `apps/web`: checkbox, popover, toggle-group, toggle, chart.
- **Playwright MCP**: every screenshot, plus `browser_evaluate` measurements for icon centring, card gaps and horizontal overflow, and the console checks.
- **Context7**: not used. TanStack Table v9 APIs came from its bundled skill docs in `node_modules`, and Recharts from the shadcn chart source.

## Before / after per screen
Screenshots are in `roles/frontend/reports/screenshots/2026-12-06-premium-pass/`.

| Screen | Before | After |
|---|---|---|
| **Shell** | Loose rail and content centred at `max-w-6xl` (`before-*.png`). | Finexy shell: logo pill over the rail; three rail islands (theme, main nav with an ink active pill, settings and help); top bar with a city scope pill, ⌘K search, notifications popover and avatar menu. Content starts at x=104 on every page. Below 420px the logo collapses to its mark, so 375px has no horizontal scroll. |
| **Dashboard** | Four flat KPI cards and a list. | Finexy bento. **Left:** Open leads card with per-city tiles, First reply against target, Crew this week. **Middle:** 2×2 KPI tiles, Revenue filled with accent, each with a delta chip. **Right:** Revenue chart (by week stacked, by city with the top city highlighted). **Bottom:** Needs attention / Lead sources table in Recent Activities style. `final-dashboard-light.png`, `final-dashboard-dark.png`, `final-dashboard-alt.png`, `dashboard-v1/v2/v4.png`. |
| **Leads** | A pill on every row and no toolbar. | Shared DataTable: segments (All · New · At risk · Overdue · Closed) with counts, search, owner filter and column view menu. Sortable headers set `aria-sort`; checkbox column with an "Assign to…" bulk bar; `⋯` row menu; row click opens a detail sheet (`?open=`); Add lead form; CSV export. `leads-v1.png` → `final-leads.png`, `final-leads-detail.png`, `final-leads-bulk.png`, `final-leads-form-errors.png`. |
| **Invoices** | Plain table. | CRM layout. Summary strip (Overdue / Due in 30 days / Average time to get paid) with segmented bars, legend and avatar stacks; Collected card with city tiles and "Remind all overdue". Then an active-filters row and an ink list → detail panel with segmented tabs, a detail pane with amount tiles and an activity timeline, a bulk "Send reminder" bar and a Create invoice form. `invoices-v1/v2/v4.png` → `final-invoices.png`. |
| **Jobs / Customers / Staff** | Old ad-hoc tables. | Same DataTable and cell renderers. Jobs: segments Today/Upcoming/Done/Cancelled, crew filter, New job form, detail sheet. Customers: Repeat/New this month/Lapsed, lifetime value, Add customer form. Staff: segments by type, Add team member form, active/inactive toggle with Undo. `final-jobs.png`, `final-customers.png`, `final-staff.png`. |
| **Calendar** | Per-crew chip list. | Timeline: one row per crew member, 07:00–20:00 hour grid, job blocks (in progress ink, scheduled outlined, finished muted) and an accent line for the current time. Prev/next/Today controls. `final-calendar.png`. |
| **Today** | Unchanged layout. | Uses the new status vocabulary and the city scope; the address links to directions; column capped at `max-w-xl`. `today-crew-375.png`. |

**States** (via the mock scenario switch):

| State | Screenshots |
|---|---|
| Loading | `leads-loading.png`, `dashboard-loading.png`, `final-invoices-loading.png` |
| Empty | `leads-empty.png`, `dashboard-empty.png`, `final-invoices-empty.png` |
| Error | `final-leads-error.png`, `dashboard-error.png` |
| Denied | `invoices-denied.png`, `final-leads-denied.png` |
| Dark | `dashboard-dark.png`, `leads-dark.png`, `invoices-dark.png` |
| 375px | `dashboard-375.png`, `leads-375.png`, `invoices-375.png` |

## Cell formats (one set, `components/data-table/cells.tsx`)

| Cell | Format |
|---|---|
| ID | muted, small, tabular |
| Primary text | medium weight (identifying column only), truncated, tooltip only when it overflows |
| Secondary line | 12px muted |
| Money | right-aligned, tabular |
| Date | "17 Apr 2026, 03:45 PM", tabular |
| Person | initials avatar in ink tints + name |
| Status | dot + label; the accent chip is used only for act-now items |
| Actions | `⋯` icon button, right-aligned |

The dashboard tables use the same renderers.

## Spacing, motion, readability

**Spacing:**
- Cards have 20px padding on mobile and 24px from `sm`.
- Every bento gap measures 16px (vertical and horizontal) with `browser_evaluate`.
- Page sections are 24px apart; toolbar → table is 16px.

**Motion:**
- One ease-out `cubic-bezier(0.2, 0, 0, 1)` at 150–200ms, set as tokens.
- Content mounted in the page column fades in with a 4px lift. Under reduced motion it fades only.
- Segmented tabs have a sliding ink indicator. It moves with transform, but its width is also transitioned: a deliberate exception on one absolutely positioned element, which reflows nothing else.
- Skeletons match the size of the content they replace.

**Readability:**
- Body text is 14px with line-height 1.5; secondary text is 12–13px muted.
- Each card reads title → key number → supporting text.
- Prose is capped at 65ch.

**Icon centring:** 21 icon-only containers measured. The worst offset is **0.00px**.

## Contrast (new pairings, WCAG 2.x)

| Pair | Ratio |
|---|---|
| Avatar tints, light: ink on #ECECEA / ink on #D9D9D5 / white on #3A3A38 | 15.96 / 13.34 / 11.40 |
| Avatar tints, dark: #F5F5F4 on #2A2A2D / #F5F5F4 on #3D3D40 / ink on #D9D9D5 | 13.12 / 9.92 / 13.34 |
| Ink #111 on the accent KPI tile and chips (both themes now use `primary-foreground`) | 6.09 |
| White count on the ink segment chip (white/20) | 10.21 |
| accent-strong on accent-soft (worse-direction delta chip, light) | 4.54 |
| Muted text on the muted table header band | 5.42 |

**Fixed during the pass:** the accent tile's secondary text was `ink/70`. That measured 3.94 in light, and in dark it was 1.93, because `ink` flips to near-white. It now uses `primary-foreground` (#111) at full strength in both themes, confirmed by computed style.

**Dataviz validator:**
- Ink and accent fail the lightness-band and chroma checks. That is expected: the three-colour rule makes one series neutral ink.
- They pass CVD separation (ΔE 41.9 light, 28.4 dark), the normal-vision floor and contrast.
- The unpaid series also carries a hatch texture, a legend and tooltips.

## Verification
- `pnpm --filter @dispatchly/web typecheck`: pass.
- `lint`: 0 errors. Warnings are fast-refresh `only-export-components` and one existing `set-state-in-effect` in `lib/session.tsx`.
- `build`: pass. Vite warns that the main chunk is over 500 kB (605 kB); route splitting is a follow-up.
- Console: no errors on any screen in the live scenario. The error scenario logs the 500s it simulates.
- Keyboard: a focused row opens on Enter (`?open=` set), Esc closes the sheet, the checkboxes drive the bulk bar, and submitting the empty Add lead form shows the inline errors.
- 375px: no horizontal scroll on any screen. Two causes were fixed: the header width, and an sr-only span escaping the table's scroll container.

## Not done / follow-ups
- Settings got no layout polish beyond the shell (`final-settings` not captured; it renders inside the new shell).
- No sidebar collapse exists, so it has no transition.
- Split `invoices.tsx`; code-split routes to fix the chunk warning.
- Jobs "Cancel job" is immediate. It needs a confirm or undo once the API allows a cancelled job to be reopened.
- Notification and invoice activity are derived in the mock; a real event log is needed (see below).

## Backend needs (for `role-backend`; shapes are in `apps/web/src/api/types.ts` and `schemas.ts`)

**1. City scope.** Every list and aggregate takes `?cityId=`. Admins may pass any city; managers are pinned to their own city server-side.

**2. Dashboard aggregate:** `GET /api/dashboard/summary?cityId=&period=30d` returns `DashboardSummary`:
- `revenueMinor`, `jobsCompleted`, `leadToBooking`, `medianFirstResponseMinutes` (each `{current, previous}`)
- `openLeads`, `leadsBreachingSla`
- `revenueByCity[]`, `revenueByWeek[]` (paid/unpaid minor units)
- `leadSources[]` (channel, campaign, leads, booked, spendMinor, revenueMinor)
- `crewUtilisation[]` (bookedHours, availableHours)

**3. Needs-attention aggregate:** `GET /api/dashboard/attention` returns overdue-SLA leads, unassigned leads and overdue invoices, ranked. Today the client builds this from the full lead and invoice lists.

**4. Notifications:** `GET /api/notifications?cityId=` returns `AppNotification[]` (kind `SLA_BREACH | INVOICE_OVERDUE | JOB_DONE | LEAD_NEW`). `POST /api/notifications/read` takes `{ids?}`.

**5. Pagination, sort and filter for lists.** The client currently does these itself; at scale the API should take:
- `page`, `pageSize` (10/20/50), `sort=field.asc|desc`, `q`
- per entity: `status`/`segment`, `ownerId` (leads), `assigneeId` (jobs), `kind` (staff)
- a response of `{items, total}`, plus per-segment counts for the tab chips.

**6. Write endpoints the mock implements:**

| Entity | Endpoints |
|---|---|
| Leads | `POST /api/leads`, `POST /api/leads/assign {ids, assigneeId}`, `PATCH /api/leads/:id/status` |
| Customers | `POST /api/customers` |
| Staff | `POST /api/staff`, `PATCH /api/staff/:id/active` |
| Invoices | `POST /api/invoices`, `POST /api/invoices/remind {ids}` (returns `{updated, skipped}`), `POST /api/invoices/:id/paid`, `POST /api/invoices/:id/send` |
| Jobs | `POST /api/jobs`, `PATCH /api/jobs/:id/status` |

**7. New fields on existing types:**
- Lead: `phone`, `email`, `firstReplyAt`
- Customer: `lifetimeValueMinor`, `lastJobAt`
- Invoice: `paidAt`, `jobReference`, `lastReminderAt`
- StaffMember: `phone`, `weeklyHours`
- An invoice event log, for the activity timeline.

---

# Round 2 (2026-12-07): glass, lime, sizing, legibility, live

**Status:** done apart from the items under "Not done". Nothing committed. **No browser testing this round** (user instruction). Everything was reasoned in code and verified with typecheck, lint, build, the Impeccable detector, the dataviz palette validator and a contrast script.

**Skills applied:**
- `impeccable`: context load, craft floor; detector `--changed` returned `[]`.
- `frontend-design` and `ui-ux-pro-max`: one lime emphasis per card, fewer words, no eyebrows.
- `tailwind-v4-shadcn`: tokens only, `@theme inline`, a `.theme-light`/`.theme-dark` subtree scope, container queries.
- `dataviz`: validator run (below).
- `react-patterns` and `tanstack-query-best-practices`: derived state only; live data stays in Query with `refetchInterval`.
- `web-design-guidelines`: no live region on the ticking indicator, a focusable `<time>` with its tooltip.
- `typescript-react-reviewer`: final pass; no critical findings.

**MCPs:** none needed. The shadcn primitives in use (Tooltip, Sheet, Chart, Popover) were already installed, and no new components were added.

## Tokens

### Accent
All changes are in `apps/web/src/index.css`. Nothing in the components is hard-coded; grep finds no `#FF5B1F`, `#C43D0A`, `#FF6A33`, `#FF7A47` or orange utilities.

| Token | Light | Dark | Role |
|---|---|---|---|
| `--brand` / `--primary` / `--chart-1` | `#C8F031` | `#D4F55C` | lime fill |
| `--brand-foreground` | `#111111` | `#111111` | text and icons on lime |
| `--brand-soft` / `--accent-soft` | `#EDF8C4` | `#2A3214` | lime wash: at-risk chips, new-row highlight, top-city tile |
| `--brand-strong` / `--accent-strong` | `#111111` | `#F5F5F4` | "emphasis text", which is now ink because lime can't be text |
| `--destructive` | ink | ink | form errors are ink + medium weight + a lime dot |

### New utilities
- `dot-accent` is a lime fill with an inset 70%-ink ring. It is how lime marks a thing next to ink text: late cities, the top city legend, the overdue 22+ bucket, an unread notification, the calendar "now" head and the live dot. The ring is 6.6:1 on white, so the mark meets the 3:1 rule for meaningful graphics.
- `hatch-accent` is now lime with 28% ink stripes.

### Palette
The palette moved from warm to cool:

| Token | Light | Dark |
|---|---|---|
| canvas | `#EDF0F5` | `#0B0E14` |
| muted | `#EBEEF3` | `#1D222B` |
| muted text | `#586070` | `#AAB1BE` |
| border | `#E1E5EC` | n/a |

Avatar tints are cool too.

### Glass

| Token | Light | Dark |
|---|---|---|
| `--canvas-wash` | two large soft radial "blobs" (cool blue-grey) on a vertical gradient, `background-attachment: fixed` | deep blue-black version |
| `--glass-bg` (rail, top-bar pills, live pill) | white 64% | `rgb(28 32 41 / .62)` |
| `--glass-bg-strong` (`surface-card`: every card and table card) | white 86% | `rgb(22 26 34 / .88)` |
| `--glass-border` / `--glass-edge` | 1px bright inner edge, top-left | 8% white |
| `--glass-blur` | `blur(20px) saturate(160%)` | `saturate(140%)` |
| `--glass-shadow` | soft, large, low-opacity slate | deeper |
| `--smoke-bg` (Invoices list panel) | ink 86% | `rgb(6 8 12 / .74)` |
| `--popover` (popovers, menus, selects, sheets, dialogs, the ⌘K palette) | white 88% + blur | n/a |

- **Theme scope:** the smoke tokens are set per page theme (`:root` / `.dark`), not per subtree, so the `.theme-dark` panel keeps the right smoke in light mode.
- **Fallbacks:** under `@supports not (backdrop-filter)` or `prefers-reduced-transparency: reduce`, every glass and popover token becomes `var(--card)`, and smoke becomes solid `#1B1D22`.
- **Blur layers stay few.** Rows sit on an opaque `--row-bg`, so table rows are never blurred. The blurred layers are the rail islands, the top-bar pills, the cards and any open overlay.

### Contrast
Ratios were computed by script (WCAG 2.x). The worst-case backdrop is the darkest point of the wash, `#C7D5EA`.

| Pair | Ratio |
|---|---|
| muted `#586070` on glass 64% (→ `#EBF0F7`) | 5.52 |
| ink on the same | 15.48 |
| muted on glass-strong 86% (→ `#F7F9FC`) | 5.99 |
| muted on a muted tile / header band `#EBEEF3` | 5.44 |
| muted on a row `#FCFDFE` | 6.21 |
| ink `#111` on lime `#C8F031` | 14.35 |
| ink on dark lime `#D4F55C` | 15.30 |
| ink on lime wash `#EDF8C4` | 15.89 |
| `#F5F5F4` on dark lime wash | 12.30 |
| lime on white (why lime is never text) | 1.32 |
| smoked panel over the canvas (→ `#32353A`): `#F5F5F4` | 11.28 |
| smoked panel: muted `#AAB1BE` | 5.71 |
| detail pane (white 6% on smoke): muted | 4.75 |
| dark muted on dark card | 8.08 |
| dark muted on dark row | 8.00 |
| dot ring (ink 70%) on white | 6.57 |

### Dataviz validator, ink + lime
- **Light:** CVD ΔE 71.4 and normal-vision ΔE 71.6 pass. Lightness band and chroma are "fail" by design, because one series is neutral ink under the three-colour rule. Lime vs a white surface is a **WARN (1.32)**. The relief is a legend, a hover tooltip, the `aria-label` data summary, the ink-stripe texture on the unpaid series and an ink outline on the highlighted city bar.
- **Dark:** contrast passes. Tritan ΔE is 5.7, so the hatch texture is the secondary encoding.

## Per screen

### Shell (`app-shell.tsx`, `live-indicator.tsx`)
- The frame is `max-w-[1728px]`, so content tops out at 1600px, centred.
- Gutters are symmetric: 24px | rail 56 | 24 | content | 24. The old extra `lg:pr-6` on the right is gone.
- The header is 72px.
- `html { overflow-x: clip }` stops anything from widening the page; wide tables scroll inside their card.
- The live pill has a ringed lime dot and is not a live region, so screen readers don't hear it every 20s.
- Overlay scrims are cool slate.

### Status (`status.tsx`)
- Every status has its own Lucide icon:

| Statuses | Icon |
|---|---|
| Scheduled | CalendarClock |
| In progress | Timer |
| Done | CircleCheck |
| Paid | BadgeCheck |
| Cancelled / Lost | CircleSlash |
| New | Inbox |
| Assigned | UserCheck |
| Contacted | PhoneCall |
| Quoted | FileText |
| Booked | CalendarCheck |
| Draft | FilePen |
| Unpaid | Clock |
| Overdue | AlertCircle |

- The old identical dots are gone.
- Tones:
  - act now: solid lime chip
  - at risk: lime-wash chip
  - normal: ink
  - done or closed: muted
- Labels are `nowrap` with tabular figures, so countdowns tick without shifting.

### Dashboard
- **Bento:** 3 columns at 1440px and up (ratios 0.9 / 1.1 / 1.25), 2 columns from 1024 to 1439, 1 column below 1024. The Open-leads card is now `h-full`, so the row has no ragged bottom.
- **KPI grid:** uses container queries. It is 4 across when its area is at least 50rem (1024–1439, so the bento clears 768px-tall screens), 2×2 in the 3-column layout, and 1 column in narrow containers. The icon disc hides below a 12rem tile, so labels never truncate.
- **ⓘ tooltips:** every KPI's ⓘ now names the comparison period ("The chip compares with the previous 30 days"). Delta chips say better or worse; worse is ink on lime wash.
- **Open leads:** the "late" count per city is ink + lime dot (it used to be orange text).
- **Crew:** a row over 100% gets an "Over · 112%" lime chip. The bars are all ink.
- **Charts:** the unpaid series is lime with ink stripes; the top city bar is lime with an ink outline; the legend uses `dot-accent`.
- **Live indicator:** shows in the page header below 1280px, and in the top bar at 1280px and up.

### Invoices
- **Summary:**
  - Each column has an ⓘ, a shorter title ("Due in 30 days", "Time to get paid"), and a "N customers ›" pill in place of the anonymous avatar stacks. The pill switches the list to Overdue, Unpaid or Paid and scrolls to it.
  - Legends are a vertical list (swatch, label, amount), no longer crammed into three columns.
  - Overdue age buckets read grey → ink → lime (22+ days), so only the oldest is lime.
  - The Collected top city is a lime-wash tile with a dot, not a solid lime tile.
  - Money counts up to new values.
- **Filters:** the "Active filters 0" label is gone. The button reads "Clear filters (n)" and only shows when filters are set.
- **List → detail:**
  - The panel is smoked glass (`glass-smoke`).
  - The selected row is a light glass pill (`.theme-light` scope, so its text uses light tokens).
  - The detail pane is a white-6% glass inset.
  - Activity times are relative ("Yesterday, 21:29"), with the full timestamp on hover or focus.
  - The overdue event is ink + a lime dot.
- **Below 1280px:** the side pane hides and a row opens a Sheet with the **same** detail body (amount tiles, activity, actions), not the old reduced list.

### Leads, Jobs, Customers and Staff
- Columns have priorities:
  - priority 2 hides when the table card is under 820px wide (a 1024px window)
  - priority 3 hides under 1040px
  - at 1280px and up, every column shows
  - the View menu can turn any column back on
- Status, first-reply and date columns got fixed rem widths so they never clip or wrap.
- Leads: only the **three most overdue** leads get the solid lime "late" chip; the rest get the lime-wash chip.

### Calendar and Notifications
- The calendar's "now" line is ink, with a ringed lime head.
- The unread mark in notifications is `dot-accent`.

### Forms
- `FieldError` is ink, medium weight, with a lime dot.
- The primary button's hover darkens lime toward ink instead of fading it.

## Finished, kept or removed from the half-built round-2 pieces

| Piece | Outcome |
|---|---|
| `AnimatedNumber` | finished; now also used on Invoices |
| `InfoTip` | kept and used across Dashboard and Invoices |
| `LiveIndicator` | finished (ringed dot, no live region, header placement) |
| `mocks/live.ts` + `refetchInterval` | kept: a new lead every 45–90s, jobs flip to in progress or done on the clock, SLA countdowns tick on the 15s clock |

Nothing broken or unused was found to delete.

## Verification
- `typecheck`: pass.
- `lint`: 0 errors. The warnings are the existing fast-refresh notices and the one `set-state-in-effect` in `session.tsx`.
- `build`: pass. The 607 kB main-chunk warning is unchanged.
- `impeccable detect --changed`: `[]`.

## Not done
- **No visual check this round**, by instruction. Things to eyeball first:
  - KPI tiles at 1024px (4 across, roughly 200px each)
  - the selected invoice pill in dark mode (it is deliberately light, as in the CRM shot)
  - the hatch density on the unpaid bars
- The Needs-attention mini table has no sticky first column and doesn't use the fresh-row highlight (DataTable tables do).
- Leads mobile cards still give every late lead the solid chip; only the desktop table limits it to the top three.
- Route code-splitting for the chunk warning; splitting `invoices.tsx` (now about 830 lines).
- Settings has had no layout polish.

---

# Round 3 (2026-12-07): calendar, peso, tab motion, theme reveal, plain language

**Status:** done. Not committed.

**Verification:**
- `typecheck`: pass.
- `lint`: 0 errors (same warnings as before).
- `build`: pass.
- `impeccable detect --changed`: `[]`.
- **One** headless run with `playwright-core` under a 60s hard limit (perl `alarm`, because macOS has no `timeout`). It loaded `/calendar` at 1440×900 and 1280×720; both screenshots were taken and reviewed. No Playwright MCP was used.

## 1. Calendar (`routes/calendar.tsx`, rewritten)

**Bugs found:**

| Bug | Effect |
|---|---|
| The "now" line used `row-span-full` on a grid with only implicit rows | It resolved to a single row, so the line sat only inside the 40px hour header |
| Overlapping jobs for one person were absolutely positioned at the same `inset-y` | They covered each other |
| The cleaner column and hour header weren't sticky | Scrolling sideways lost the names |
| Hour labels were offset to the right of their lines, and there was no closing 8 PM line | Labels and lines didn't read together |
| The day switcher used 40px pill controls | It didn't match the 36px list toolbars |
| Blocks showed no status icon or service | Blocks were hard to read |
| Seeded "In progress" jobs could start after the current time | Visible in the screenshot. `mocks/live.ts` now moves those back to Booked |

**Now:**
- **One scale for everything.** Labels, hour lines, blocks and the now line share the same 13-hour scale inside the same 1rem inset. Labels are centred on their line (the first is left-aligned, the closing 8 PM right-aligned).
- **Lanes:** overlapping jobs stack in separate lanes (greedy assignment), and the row grows to fit.
- **Blocks:** each shows the status icon, the customer, then service · start time. Blocks under an hour show the icon and name only. Every block has a tooltip with the full details, plus an `aria-label`.
- **Scrolling:** the card scrolls on its own (`overflow-auto`, `max-h` = viewport − 15rem, minimum width 65rem). The header row and cleaner column are sticky, with the corner cell above both, so the page never scrolls sideways.
- **Now line:** an absolute overlay below the header that spans every row.
- **Toolbar:** a day row with 36px controls, "Today, Monday, December 7" style labels, a "Back to today" button that appears only off today, and a legend with each status icon.
- **Styling:** the same glass card, `--row-bg` rows and muted header band as the tables.
- **States:** loading skeleton, empty and error are kept.

The screenshot showed alignment, lanes, the sticky column and the now line correct at 1440px and 1280px. At 1280px the track fits without a horizontal scrollbar.

## 2. Philippine peso
- **Formatting:** all of it now lives in `lib/format.ts` (en-PH, PHP, 12-hour clock).

  | Helper | Example |
  |---|---|
  | `formatMoney` | ₱1,284.50 |
  | `formatMoneyWhole` | ₱12,940 |
  | `formatMoneyKpi` | ₱12.9K |
  | `formatMoneyAxis` | chart axes and bar labels |
  | `formatTime` | 9:30 AM |
  | `formatHour` | 7 AM |
  | `moneyForCsv` + `CSV_CURRENCY` | CSV headers read "Total (PHP)" |
  | `formatInteger` | plain whole numbers |
  | `VAT_RATE = 0.12` | VAT |

- **Cleanup:** a grep finds no `£`, `GBP` or `en-GB` in `src`. The settings currency is now `"PHP"`. Form limits and examples are in pesos, and placeholders have no commas so they parse.
- **Invoice details:** VAT is 12%, and the subtotal is total ÷ 1.12.
- **Mock prices:** each job's price is a random point in its service's range (before VAT, in centavos), rounded to ₱50 plus an uneven extra:

  | Service | Range |
  |---|---|
  | Regular clean | ₱1,200–2,500 |
  | Deep clean | ₱3,500–7,000 |
  | End of tenancy | ₱6,000–12,000 |
  | Office clean | ₱4,000–15,000 |
  | Carpet care | ₱1,800–4,500 |
  | Window clean | ₱1,000–3,000 |

  Ad spend was rescaled to ₱3.5K–18.4K. The mock DB storage key was bumped to `v4-php`, so old pound data reseeds.
- **Dates:** they follow en-PH order ("Dec 7, 2026") and a 12-hour clock.

## 3. Tab motion: `components/common/switch-panel.tsx`
- **One shared component** for all tabs:
  - dashboard By week / By city
  - dashboard Needs you now / Where they found us
  - every DataTable segment (new `panelKey` / `panelOrder` props: Leads, Jobs, Customers, Staff)
  - the Invoice tabs
- **On switch:** the new content fades in and slides 12px from the side you moved towards (a plain crossfade when the order is unknown), at 200ms ease-out. Only transform and opacity animate. The wrapper's height follows the content with a 200ms transition, so nothing below jumps. The first mount doesn't animate, so it doesn't double up with the route's own enter animation.
- **Charts:** height isn't animated in the chart card (`animateHeight={false}`), because that card stretches to its row.
- **Indicator:** the sliding ink indicator in `SegmentTabs` already animated position and width; it is kept.
- **Reduced motion:** instant swap, no height animation.

## 4. Theme switch (`lib/theme.tsx`, `rail.tsx`, `index.css`)
- **With View Transitions:** `document.startViewTransition`. Inside the callback, React (`flushSync`) and the `<html>` class update synchronously. Then `::view-transition-new(root)` is revealed by a `clip-path` circle growing from the centre of the pressed toggle to the farthest corner, over 450ms with `cubic-bezier(0.2,0,0,1)`. The default crossfade is turned off.
- **Without the API:** `.theme-fading` on `<html>` crossfades colours for 200ms.
- **Reduced motion, or a choice that resolves to the current look:** instant.
- **No flash on load:** the inline script in `index.html` already applies the class before first paint. The `theme-color` metas now use the cool canvas colours.

## 5. Plain language
Every screen, the shell, the states and the mock messages were rewritten.

| Before | After |
|---|---|
| Leads (nav, page) | Inquiries |
| Staff | Team |
| Admin / Staff / Subcontractor (roles) | Owner / Cleaner / Partner team |
| Leads waiting for a reply | People waiting for a reply |
| 3 past the 15 m reply target | 3 waited more than 15 min |
| Reply to late leads | Reply to the 3 waiting longest |
| Revenue / Jobs completed / Leads that booked | Money earned / Jobs finished / People who booked |
| "The middle (median) time between a lead arriving…" | "How long a new customer usually waits for your first reply. Aim for under 15 minutes; shorter is better." |
| 12% worse vs previous 30 days | 12% worse than the month before |
| Crew booked this week | How busy your team is this week |
| Revenue trend | Money coming in |
| Needs attention / Lead sources | Needs you now / Where customers found us |
| Ref · What to do · Why it's here · Waiting since | No. · What to do · Why · Since |
| Reply 3 h 1 m late / Needs an owner / Payment 12 days late | Waiting 3 h 1 m / No one on it / 12 days late paying |
| Chase Ana Cruz | Remind Ana Cruz to pay |
| Source / Campaign / Spend per booking / Revenue | How they found us / Ad / Ad cost per booking / Earned |
| Google Ads / Meta Ads / Referral / Website | Google ad / Facebook or Instagram ad / Friend or family / Found our website |
| Owner (lead column) / Unassigned | Looked after by / No one yet |
| Received / First reply | Asked / Reply |
| 42 m to reply / 3 h 1 m late | Reply in 42 m / Waiting 3 h 1 m |
| At risk / Overdue / Closed (lead tabs) | Reply soon / Waiting too long / Done |
| Contacted / Quoted / Lost | Replied / Price sent / Didn't book |
| Scheduled / In progress / Done (jobs) | Booked / Cleaning now / Finished |
| Draft / Overdue (invoices) | Not sent / Late |
| Overdue / Due in 30 days / Average time to get paid | Late payments / Coming in soon / Days to get paid |
| Remind all overdue | Remind all late payers |
| Lifetime value | Total spent |
| Covers / Active / Inactive | Cleanings they do / Working / Not working now |
| Export / Exported 12 leads | Download list / Downloaded 12 inquiries |
| View (columns) / Rows per page | Columns / Per page |
| No leads match these filters | No inquiries match your search |
| "This screen could not load" + the raw error | "We couldn't load your invoices" + "Something went wrong on our side. Check your internet connection and try again." |
| Request failed with status 500. | Something went wrong on our side. |
| Lead not found. | We couldn't find that customer. Someone may have removed them. |
| You don't have access to leads … switch role from the menu | You can't open the Inquiries page. You're signed in as …. This page is for other roles. If you need it, ask the business owner. |
| Mock scenario: Server error / Live data / Empty / Slow network | Practice view: Can't connect / Normal day / Brand new business / Slow internet |
| Command palette, "Go to, switch role, change theme…" | Search, "Type a page, a name or 'dark'…" |
| Notifications / Unread | Updates / New |
| New lead: X … First reply due within 15 minutes | New inquiry: X. Just asked about a cleaning. Reply within 15 minutes. |
| JB-1040 finished. Ready to invoice. | Job done for X. … You can send the bill now. |
| First-reply time (minutes) | Reply-time goal (minutes) |

Also fixed: the bulk bar's naive "inquiries" → "inquirie" singular. It now reads "3 selected".

## Not done
- Lead phone numbers in the mock are still UK-style. The brief didn't ask for a change, but a PH format would be more consistent.
- Code-splitting for the 607 kB chunk; splitting `invoices.tsx`.
- Needs-attention mini table: no sticky first column and no new-row highlight.

## Round 4: interactivity

Everything below saves to the practice data (MSW, localStorage). Changes show up straight away and roll back if the server says no. Destructive and bulk actions show an Undo toast for 6 s; press Alt+T to reach it from the keyboard. Motion respects `prefers-reduced-motion`. The approved look, palette, glass and copy style are unchanged.

| Where | Interaction | Mouse | Keyboard |
|---|---|---|---|
| Dashboard | Date range (7/30/90 days, this month), kept in the URL; old figures fade while new ones load | Segmented tabs | Tab + arrows |
| Dashboard | KPI tiles open the filtered list behind them | Click tile | Tab, Enter |
| Dashboard | Money chart: crosshair, live readout, legend toggles (both series can't be hidden at once); a week opens done jobs for that week; a city sets the city scope (admin, with Undo) | Hover / click bar | Tab into chart, arrows, Enter |
| Jobs | Board view (`?view=board`): drag cards between Booked, Cleaning now, Finished and Paid, with a confirm step for Paid; per-column counts and totals; Undo | Drag | Space to pick up, arrows, Space to drop, Esc to cancel, Enter to open |
| Jobs | Week filter chip from a dashboard drill-down | Click × | Tab, Enter |
| Calendar | Day and week views; drag to move a job, drag its edge to change the length (15-minute steps); clash outline and "Double-booked" chip; Undo | Drag | Space/M to start, arrows to move, Shift+arrows to change length, Enter to save, Esc to cancel |
| Calendar | Quick-book from an empty slot (RHF form) | Click or drag an empty slot | "+" on each cleaner row |
| Tables | Move between rows, open, select, row menu; `/` jumps to search | Click / right-click | j/k or arrows, Enter, x, Shift+F10 or Menu key, `/` |
| Tables | Resizable columns (saved), double-click to reset; Roomy/Compact density; sticky header; saved views (built-in and your own) | Drag handle | Focus the handle, arrows |
| Inquiries | Inline "looked after by" and status pickers; hover card on the name; quick actions on hover (Call, Message, Give); right-click menu with a "Give to" submenu | Hover / click / right-click | Tab, Enter; Shift+F10 |
| Inquiry detail | Reply box with editable saved templates, Send morphs to Sent; timeline of replies, hand-overs and status changes; hand over; previous/next record | Click | ⌘Enter sends, j/k between records |
| Invoices | Record a payment (all, half or any amount), part-paid bar, Undo; copy number and pay link with a check morph; reminder success state; print preview; right-click menu | Click / right-click | Tab, Enter, j/k on list |
| Customers | Tags (add, remove with Undo, suggestions); notes; one timeline of jobs, bills, inquiries and notes with filter tabs | Click | Enter adds a tag, ⌘Enter saves a note, j/k between records |
| Cleaner Today | Hold to start and finish (1.2 s, countdown when motion is reduced), Undo; checklist with a drawn tick; photo preview; "Running late" 10/20/30 min | Press and hold | Hold Space or Enter |
| Global | ⌘K actions: Add an inquiry, Book a job, Assign (unassigned inquiries), find a customer or inquiry by name or phone, Switch to light/dark mode, Keyboard shortcuts, Show me around | Search pill / Help menu | ⌘K or Ctrl K |
| Global | Shortcuts sheet | Help menu, "Keyboard shortcuts" | `?` |
| Global | Updates: mark one or all as read (optimistic), click to jump to the record | Bell | Tab, Enter |
| Global | First-visit tour (4 steps: pages, search, updates, help). Starts once for managers on desktop; reopen with Help, "Show me around" | Next / Back / Skip | Enter, Esc to skip |
| Global | Buttons press to 0.98 scale; empty states fade in | | |

Added: shadcn `hover-card` and `context-menu`; `@dnd-kit/core`, `@dnd-kit/sortable` and `@dnd-kit/utilities`.

Fixed during this pass:
- An infinite render loop in DataTable caused by an unstable callback ref.
- A duplicate `Summary` left over in `invoices/summary.tsx`.
- A generic-inference error that only failed in the build.

Checks: typecheck, oxlint (only the known fast-refresh warnings), `pnpm build` and the Impeccable detector (`[]`) all pass. Headless screenshots of the dashboard, board, calendar, inquiries and invoices show no console errors.

### Backend API needs (Round 4)
- `GET /dashboard/summary?range=7d|30d|90d|month`
- `PATCH /jobs/:id/schedule` `{startsAt, endsAt, assigneeId}`. Rules: at least 15 min; the cleaner must be active and in the job's city. Optional `endsAt` on CreateJob.
- `POST /invoices/:id/payments` `{amountMinor}` and its undo, plus `paidMinor` on Invoice.
- `PATCH /customers/:id/tags` and `POST /customers/:id/notes`
- `POST /leads/:id/reply`, plus a lead `events[]` history (assigned, replied, status, note)
- Company name readable by city managers (it's admin-only today, so we fall back to "Your company")
- Storage for the cleaner checklist and job photos (local only today)
- A "running late" message to the customer

### Not done (Round 4)
- `routes/leads.tsx` (~570 lines) could be split further.
- The Today checklist and photos are local only until the API above exists.
