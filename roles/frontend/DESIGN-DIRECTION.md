# Dispatchly: design direction

> **Palette decision (user, 2026-12-10, second pass).** The inspo-derived palette (black, lime, cool blue-grey) is retired, and the first original palette (muted Lagoon + Apricot) was judged too dull. Dispatchly now uses **Aqua Jewel + Coral Glow**: a luminous emerald-to-aqua primary with deep ink-teal text, a hot coral counterpart, a mint-and-apricot aurora under frosted glass, gradients and tinted glow on key surfaces only, and colour that answers the pointer. The old "three colours only" rule stays relaxed. Tokens live in `apps/web/src/index.css`; contrast (every gradient endpoint included) is checked by `apps/web/scripts/contrast.mjs`.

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
- **Gradient/glass backgrounds as decoration** (Logistica, Fluxa frame). Ours is an aurora that carries the palette, under glass that keeps text crisp.
- **Perfect data.** Real names are long, lists have 300 rows, values are empty. Design for truncation, pagination, empty and error states.
- **Mouse-only interactions.** Everything reachable by keyboard; ⌘K for everything.

## The Dispatchly concept: "calm control room"

A light, quiet workspace where **only what needs action is coloured**. An owner glancing at the dashboard should see the one red overdue number and the one highlighted campaign, and nothing else shouting.

### Colour: Aqua Jewel + Coral Glow

**Rationale.** Dispatchly runs cleaning crews: fresh, clean, warm. The first palette was correct but dull (a deep muted teal on near-flat stone, colour only in tiny chips, nothing reacting to the pointer). The fix is both hue and behaviour: a vivid emerald-aqua primary that glows (dark ink-teal text on it, never white), a hot coral counterpart for the one thing to look at, and surfaces that carry a little colour (an aurora canvas, mint-tinted hover washes, gradient hairlines on featured cards). It deliberately avoids the inspo look (no black + lime, no cool blue-grey) and the AI look (no purple-to-blue gradient, no default Tailwind blue/indigo). A cyan-leaning variant was tried and rejected: it drifted toward the cool fintech look and lost the warm pairing with coral.

**Roles**
| Role | Use | Never |
|---|---|---|
| **Primary** jewel aqua: gradient `#28DCC2` > `#0CC2AB` > `#00A596`, text `#02241F` (dark `#5AF2DA` > `#2EE6C8` > `#14C4AC`, same text). Flat mark `#007A6F` (dark `#2EE6C8`) | The main action (`fill-primary`), active nav pill, selection, the one key data point, chart fill | Large flat washes, status meaning, white text on it |
| **Ink** deep teal `#06655B` (gradient `#087F72` > `#045048`, white text; dark = the primary jewel) | Selected pills and segments, inverse bars, the "you are here" anchor | Body text colour |
| **Secondary** coral glow: gradient `#FFA067` > `#FF6A4D`, text `#3B1005`; text-safe `#952E07` (dark `#FFA98A`) | The notification badge, the hero KPI icon, the now-line, the second chart series (hatched), warm avatars | Small text on light surfaces unless `secondary-strong`, status meaning |
| **Mint wash** `accent-soft` `#D2F6EE` (dark `#0F3D3F`) | Hover and selected washes, "new" row flash, in-progress chip | A fourth hue |
| **Canvas** aurora: base `#E9F1EE`, mint glow top right, coral-apricot glow bottom left, grain; cards are frosted white | Page | Cool blue-grey, flat grey |
| **Ink levels** `foreground #0A2926`, `ink-muted #3F5A56`, `ink-subtle #4E6B66` | Text | Pure black, grey below 4.5:1 |
| **Destructive** `#C0281C` | Delete buttons, always behind a confirm dialog that names the item | Anything not destructive |

**Status set (semantic, a little crisper).** A dot or tinted chip with a hairline inset ring, always an icon and a word; colour is never the only signal.
| Meaning | Token | Treatment |
|---|---|---|
| Late, breached, overdue | `status-late` (coral red `#A8231A` on `#FFE1DB`) | Soft red chip + alert icon + word |
| At risk, pending, unpaid | `status-risk` (amber `#7A4600` on `#FFEAB8`) | Soft amber chip + clock icon + word |
| Done, paid | `status-done` (leaf green `#12662F` on `#D4F5DC`, clearly a different hue from the aqua) | Soft green chip + check icon + word |
| In progress | `status-progress` (`#00695F` on `#CDF5EC`) | Soft aqua chip + timer icon + word |
| Neutral, closed, draft | `status-neutral` (grey) | Grey text + icon, no chip |
KPI deltas follow the same set. At most the top three late rows get the red chip.

**Charts.** Five vivid, harmonious hues validated with the dataviz validator (lightness band, chroma floor, CVD separation, 3:1 on the card), light `#00A396 #F0603A #2F7FD6 #B88300 #C2449A`, dark `#10B098 #EA6A42 #4A8AEA #C09418 #C852A8`. Fixed order, never cycled. The primary series fills with a top-to-bottom aqua gradient; the second series is coral with hatching so it also reads in greyscale. Pointing at a bar or series dims the rest and glows the hovered one.

**Dark mode** is designed, not dimmed: deep navy-teal base (`#04141A`, card `#0C2227`), a teal aurora with a faint ember glow bottom left, luminous aqua primary with dark text, coral for warm accents. This is where the palette is at its best.

**Gradient rules.** Only on: the primary button and nav pill (`--primary-gradient`), ink fills (`--ink-gradient`, applied to every `bg-ink`), the coral badge (`--secondary-gradient`), the hero tile wash (`--hero-wash`), chart fills, avatar rings (`--avatar-ring`), and the hairline of featured and hovered cards (`--edge-gradient`). Gradient text (`text-gradient`) on one or two hero numbers per screen at most, with a plain ink fallback; both ends must pass 4.5:1. Text sits on a gradient only if the contrast script passes at every endpoint. No purple, no rainbow, no gradient on body surfaces or text blocks.

**Glow rules.** Tinted shadows only (`--glow-primary`, `--glow-secondary`, `--glow-ink`, `--glow-card`), on primary buttons, the active nav pill, the hovered or featured card and the hovered chart bar. Never on text, never neon outlines, never more than one glow colour per element.

**Interaction rules.** All motion is 150 to 250ms ease-out; the lift and pop use `--spring`, nothing else bounces. Every state also changes colour, so reduced motion keeps the feedback and drops only movement and scale.
| Element | Hover | Press | Selected / focus |
|---|---|---|---|
| Primary / ink / coral button | Lifts 1px, brightens, glow grows | Settles, dims slightly | Two-tone focus ring (aqua halo + ink or white line) |
| Outline / ghost button | Mint wash, aqua border, aqua text | Deeper wash | Same ring |
| Table row | Mint wash and a 3px aqua edge on the first cell | n/a | Selected: deeper wash, solid edge |
| Card (KPI, job card) | Lifts 3px, tinted glow, gradient hairline fades in, wash | Lifts 1px | Ring |
| Rail / tab nav | Icon scales, mint wash | Icon shrinks | Gradient pill springs in behind the icon |
| Segmented tabs | Text darkens | n/a | Pill slides to the selection (ink gradient + glow) |
| Checkbox | Aqua border, wash | n/a | Check pops with a spring |
| Chart bar / series | Others dim to 40%, hovered bar glows | n/a | Same via keyboard |
| Number that changed | n/a | n/a | A mint flash behind it (colour only) |

**Contrast.** Every pairing, every gradient endpoint, the hover washes and the focus ring line are computed by `node apps/web/scripts/contrast.mjs` (WCAG 2.x, glass composited over the worst point of the aurora). Body text 4.5:1, large text and UI 3:1, both themes. Add a token, never a hex in a component.

### Tokens (hex values: see `apps/web/src/index.css`, the single source)
Primary: `primary`, `primary-foreground`, `accent-strong` (primary as text), `accent-soft` (tint), `ink`, `ink-foreground`. Secondary: `secondary`, `secondary-foreground`, `secondary-strong`, `secondary-soft`. Surfaces: `canvas` (`background`), `surface` (`card`), `muted`, `accent` (hover), `border`, `input`, `ring`, `row-*`. Text: `foreground`, `ink-muted`, `ink-subtle`. Status: `status-{late,risk,done,progress,neutral}` with `-soft` and `-dot`. Charts: `chart-1..5`, `chart-muted`, `chart-grid`, `hatch-stripe`. Overlays: `scrim`, glass and smoke tokens. Gradients: `primary-gradient` (+ `-hover`), `secondary-gradient`, `ink-gradient`, `text-gradient`, `edge-gradient`, `hero-wash`, `avatar-ring`. Glow and interaction: `glow-primary` (+ `-hover`), `glow-secondary`, `glow-ink`, `glow-card`, `hover-wash`, `press-wash`, `edge-hover`, `spring`, `ring-outer`. Shadows: `glass-shadow`, `elevation-pop`, tinted with the primary hue. Utilities: `fill-primary`, `fill-secondary`, `fill-ink`, `surface-interactive`, `featured`, `text-gradient`, `nav-pill`.

- **Radius:** cards 22px · inputs and buttons 12px · pills 999px.
- **Type:** Geist (or Inter) · display 40/44 light · H1 28 medium · KPI number 36 regular with tabular numerals · body 14 · label 12 medium. Units at 60% size, muted.
- **Elevation:** cards sit flat on the glass; interactive cards lift 3px with a tinted glow on hover. Popovers, menus and dragged items use the pop shadow.
- **Motion:** 150–250ms ease-out for state changes and hover, a spring only for the button lift, card lift, nav pill and checkbox pop. Respect `prefers-reduced-motion` (colour only).

## Anti-slop rules (generic AI-looking UI is a failure)

Never ship any of these:
- Purple or blue gradients, a rainbow, neon borders, glows on text, gradient on body surfaces. (Allowed, with limits in the Gradient and Glow rules above: aqua and coral gradients on key surfaces, tinted shadows, gradient text on at most two hero numbers, frosted glass with a solid fallback.) No lime, no neon, no generic blue-500/indigo.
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
