# Dispatchly: design direction

> **Palette decision (user, 2026-12-10).** The inspo-derived palette (black, lime, cool blue-grey) is retired. Dispatchly now has its own palette: a deep **lagoon teal** primary and a warm **apricot** secondary on a warm stone canvas, with a muted status set. The old "three colours only" rule is relaxed. Tokens live in `apps/web/src/index.css`; contrast is checked by `apps/web/scripts/contrast.mjs`.

Source: the 8 reference shots in `roles/frontend/inspo/`. They inform structure and craft only (layout, spacing, hierarchy); **their colours are not used.** **Take the qualities, never copy a shot.** One reference uses a real company's brand (the invoices shot); nothing of its branding may appear in Dispatchly.

## What the references have in common (why they feel premium)

1. **Quiet canvas, white islands.** Light grey page (#F3F3F1-ish), white cards with large radius (20–24px), no borders, almost no shadow. Space does the separating, not lines.
2. **One accent, used three ways only:** the single primary action, the current selection, and the one data point you should look at. Everything else is greyscale. (In Dispatchly the accent is the primary teal.)
3. **A deep tone carries "you are here".** Active nav pill, selected list row, dark list panel: a deep primary (ink) marks the current place.
4. **Big, light numbers.** KPIs at 32–48px in a regular/light weight, units small and muted (`2,893 km`, `97 %`). Deltas as tiny tinted chips (`+3.45%`).
5. **Pills everywhere.** Nav, filters, status chips, segmented tabs with counts (`Unpaid 5`). Fully rounded, consistent height.
6. **Charts that tell one story.** Monochrome bars with one highlighted bar and a callout label; hatched pattern for the secondary series; almost no axes or gridlines.
7. **List → detail.** A compact list on the left (with a strongly highlighted selected item) and a rich detail pane on the right. It appears in 5 of 8 shots.
8. **Human touch.** Avatars on people and assignments; a greeting header ("Good morning, Alex").
9. **Generous but disciplined spacing:** an 8pt grid, consistent card padding (20–24px), aligned baselines.

## What we will NOT copy (Dribbble shots cheat)

- **Low-contrast grey text** (Cargo, Logistica). We must pass WCAG AA: body text ≥ 4.5:1.
- **Decorative hero renders** (3D trucks, containers, buildings). We have no product image to show; real data is the hero.
- **Gradient/glass backgrounds** (Logistica, Fluxa frame). Calm solid canvas only.
- **Perfect data.** Real names are long, lists have 300 rows, values are empty. Design for truncation, pagination, empty and error states.
- **Mouse-only interactions.** Everything reachable by keyboard; ⌘K for everything.

## The Dispatchly concept: "calm control room"

A light, quiet workspace where **only what needs action is coloured**. An owner glancing at the dashboard should see the one red overdue number and the one highlighted campaign, and nothing else shouting.

### Colour: Lagoon + Apricot

**Rationale.** Dispatchly runs cleaning crews: the feeling is fresh, trustworthy and clean, with a little warmth. Deep lagoon teal reads as clean water and calm competence without being the default SaaS blue, and it is not in any of the reference shots. Apricot is its warm complement: the colour of a sunlit room, used sparingly so the teal stays the voice of the product. The canvas is a warm stone with a green-grey undertone, cards are near-white, and text is a deep tint of the primary hue (`#112B29`), never pure black.

**Roles**
| Role | Use | Never |
|---|---|---|
| **Primary** teal `#0E6B66` (dark `#46B8AD`) | The main action, selection, active nav (deeper `ink` `#0B4541`), the one key data point, focus ring | Large washes, status meaning |
| **Secondary** apricot `#F4D9BF`, strong `#A9541C` (dark `#E5A47A`) | Secondary buttons, the now-line, the second chart series (hatched), warm avatars, highlights | Body text on the soft fill without the `secondary-foreground` ink, status meaning |
| **Canvas / surfaces** stone `#EEEDE7`, card `#FFFFFF`, muted `#E6E8E1` | Page, cards, inputs and inactive pills | Cool blue-grey, pure white page |
| **Ink levels** `foreground #112B29`, `ink-muted #475C59`, `ink-subtle #556966` | Text, supporting text, hints and placeholders | Pure black, grey below 4.5:1 |
| **Destructive** `#B0342A` | Delete buttons, always behind a confirm dialog that names the item | Anything that is not destructive |

**Status set.** A muted set used only as a dot or a small tinted chip, always with an icon and a word. Colour is never the only signal, and a status is never a large fill.
| Meaning | Token | Treatment |
|---|---|---|
| Late, breached, overdue | `status-late` (coral red) | Soft red chip + alert icon + word ("Late", "Waiting 4 m") |
| At risk, pending, unpaid | `status-risk` (amber) | Soft amber chip + clock icon + word |
| Done, paid | `status-done` (leaf green, a different hue from the teal) | Soft green chip + check icon + word |
| In progress | `status-progress` (primary tint) | Soft teal chip + timer icon + word |
| Neutral, closed, draft | `status-neutral` (grey) | Grey text + icon, no chip |
| Selected / active | `ink` (deep primary) | Solid pill or row |
KPI deltas follow the same set (better = done chip, worse = late chip). At most the top three late rows in a list get the red chip; the rest read quieter.

**Charts.** Five desaturated hues, validated with the dataviz validator for lightness band, chroma floor, colour-blind separation and 3:1 against the card, light and dark:
`chart-1` teal `#008E82`, `chart-2` clay `#CC6B3C`, `chart-3` slate blue `#4A74B8`, `chart-4` ochre `#A68A00`, `chart-5` plum `#A0508F` (dark: `#1FA89B #DD7A48 #5E91E0 #B49718 #B86AA8`).
- Assign hues in this fixed order, never cycled. 4 cities use chart-1..4. 6 services use chart-1..5 and fold the sixth into "Other" (grey `chart-muted`) or small multiples.
- A highlighted bar is `primary`; the rest are `chart-muted`. The second series is the clay hue with hatching, so it also reads in greyscale.
- Status colours are never reused as series colours.

**Dark mode** is designed, not inverted: deep teal-black canvas (`#0A1413`), card `#111E1D`, text `#E6EFED`, primary lifted to `#46B8AD` with dark text, status chips on dark tinted backgrounds with light text. Same hues, adjusted for contrast.

**Contrast.** Every pairing is computed by `node apps/web/scripts/contrast.mjs` (WCAG 2.x, glass composited over the worst point of the canvas wash). Body text 4.5:1, large text and UI 3:1, in both themes. A failing pair is fixed by changing the shade. Add a token, never a hex, in a component.

### Tokens (hex values: see `apps/web/src/index.css`, the single source)
Primary: `primary`, `primary-foreground`, `accent-strong` (primary as text), `accent-soft` (tint), `ink`, `ink-foreground`. Secondary: `secondary`, `secondary-foreground`, `secondary-strong`, `secondary-soft`. Surfaces: `canvas` (`background`), `surface` (`card`), `muted`, `accent` (hover), `border`, `input`, `ring`, `row-*`. Text: `foreground`, `ink-muted`, `ink-subtle`. Status: `status-{late,risk,done,progress,neutral}` with `-soft` and `-dot`. Charts: `chart-1..5`, `chart-muted`, `chart-grid`, `hatch-stripe`. Overlays: `scrim`, glass and smoke tokens. Shadows: `glass-shadow`, `elevation-pop`, both tinted with the primary hue.

- **Radius:** cards 22px · inputs and buttons 12px · pills 999px.
- **Type:** Geist (or Inter) · display 40/44 light · H1 28 medium · KPI number 36 regular with tabular numerals · body 14 · label 12 medium. Units at 60% size, muted.
- **Elevation:** none on cards; one soft shadow only for popovers, menus and dragged items.
- **Motion:** 150–200ms ease-out; only for state changes (row selected, card dragged, number updated).

## Anti-slop rules (generic AI-looking UI is a failure)

Never ship any of these:
- Purple/blue gradients, gradient text, glows, neon borders. (A very quiet frosted-glass surface with a solid fallback is allowed; see `index.css`.) No lime, no neon, no generic blue-500/indigo.
- Default shadcn look left untouched (default radius, default slate palette, default card shadow). Every primitive is themed to our tokens.
- Emoji as icons or decoration. One icon set only (Lucide), one stroke width (1.5), one size scale.
- Three identical feature cards in a row with an icon in a coloured circle.
- Placeholder copy: "Welcome to your dashboard", "Lorem ipsum", "Insert description", "Analytics overview", "Unlock insights". Copy is specific to the job ("3 leads breach SLA in the next 15 min").
- Fake-perfect data: round numbers, all names the same length, every row complete. Mocks use realistic, messy, fictional data.
- Random spacing values, mixed radii, more than 2 font weights per screen, centred body text, decorative dividers between everything.
- Charts with a legend of 6 colours, 3D charts, pie charts with more than 3 slices.
- Hover-only actions, invisible focus states, tiny tap targets (< 40px on touch).
- Empty states that just say "No data". Every empty state says why and gives the next action.

## Skills: mandatory and evidenced

Skills must actually be invoked (with the Skill tool), in this order, and the report must show what each one changed. Listing a skill without invoking it does not count.

1. **`ui-ux-pro-max`**: before building a screen: layout, hierarchy, which states exist.
2. **`frontend-design`**: give the screen its point of view inside these rules.
3. **`tailwind-v4-shadcn`** + **shadcn MCP**: theme every primitive to the tokens; nothing left on defaults.
4. **`react-patterns`** + **`tanstack-query-best-practices`**: structure and data.
5. **`dataviz`**: every chart and KPI tile, using the chart palette above.
6. **Playwright MCP**: screenshot light, dark and 375px; look at them.
7. **`impeccable`** (critique/audit): fix what it finds, especially anything on the anti-slop list.
8. **`web-design-guidelines`**: accessibility audit; record contrast ratios.
9. **`typescript-react-reviewer`**: final code review.

The report includes, per skill: invoked yes/no, the one or two most important things it changed, and the screenshots from step 6.

## Screen by screen

| Screen | Borrow from | How it looks in Dispatchly |
|---|---|---|
| **App shell** | Deigo, Finexy (icon rail); Truck&Co (pill nav) | Slim left rail with icons + tooltips (collapsible to labels), top bar with search/⌘K, city switcher pill, notifications, avatar. A deep-teal pill marks the active section. |
| **Owner dashboard** | Finexy, Fluxa | Greeting + date/city filter pills. Row of 4 KPI tiles (revenue, jobs, lead→booking %, avg first-response) with delta chips. Bento: revenue by city (monochrome bars, current city highlighted), "Needs attention" list (SLA breaches, overdue invoices, unassigned jobs), campaign ROAS table, crew utilisation. |
| **Lead inbox** | Invoices shot, Real-estate contacts, Deigo cards | Left list: pill filters with counts (`New 12`, `At risk 3`), each lead a compact row with name, service, city, source chip and **SLA countdown** (turns amber, then red, with an icon and a word). Selected row takes the primary tint. Right pane: contact header, routing reason ("Auto-assigned to Sam in 12s: city + capacity"), timeline, one accent CTA ("Send quote"). |
| **Calendar / dispatch** | Truck&Co Gantt | Rows = crew members (avatar + name), horizontal time axis, job blocks coloured by status, a thin apricot **now-line**, conflicts get the red chip "Double-booked", day/week toggle pill, zoom +/-. |
| **Job board** | Deigo order cards | Kanban columns with compact white cards: job ID, status pill, time, address, crew avatar, quick call/message icons. Selected card gets an accent outline. |
| **Invoices** | Invoices shot, Finexy table | Summary strip: Overdue · Due in 30 days · Avg days to get paid, with thin progress bars. Filter row. List with status pills; detail pane with line items and one accent "Send payment link". |
| **Customer profile** | Real-estate contacts, Deigo | Header with name, tags, lifetime value, phone/email quick actions; tabs; unified timeline (calls, SMS, jobs, invoices, reviews). |
| **Crew mobile view** | Fluxa big numbers, Finexy buttons | Today's jobs as large cards, one accent "Start job" / "Complete" button, checklist with large tap targets, photo upload tile. |
| **Settings / rules** | Cargo loading options list | Clean rule rows (routing rules, commission tiers) with inline edit, drag to reorder priority. |
| **Public booking form** | Finexy/Fluxa calm | Short 3-step form on a white card: service, address and time, contact. One accent button. Trust row (reviews, insured). |

## Quality checklist (every screen, before it is "done")
- [ ] Only the primary action, the selection and the one key data point use the primary; status uses the status set with an icon and a word
- [ ] Numbers use tabular figures; units are small and muted
- [ ] Loading (skeleton), empty (helpful message + action), error, permission-denied states exist
- [ ] Body text passes AA in both themes; focus rings visible
- [ ] Works at 375px wide; tables collapse to cards
- [ ] Long names truncate with a tooltip; nothing overflows
- [ ] Keyboard: every action reachable; ⌘K finds every screen
