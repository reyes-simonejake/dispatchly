# Dispatchly: design direction

> **Palette decision (user, 2026-12-10, third pass).** Aqua Jewel + Coral Glow (neon aqua gradients, coral gradient buttons, glows, aurora and grain) was rejected as generic AI-looking. Dispatchly now uses **Sapphire + Champagne**: a deep, rich blue primary, a navy ink, and a restrained warm gold-sand partner, on a clean cool-white canvas with crisp white cards. Mostly solid colour, one subtle tonal gradient on fills at most, no glows. Interaction (hover, focus, press) stays. Tokens live in `apps/web/src/index.css`; contrast is checked by `apps/web/scripts/contrast.mjs`.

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
- **Gradient/glass backgrounds as decoration** (Logistica, Fluxa frame). Ours is a flat, clean canvas with solid white cards; frost is for chrome only.
- **Perfect data.** Real names are long, lists have 300 rows, values are empty. Design for truncation, pagination, empty and error states.
- **Mouse-only interactions.** Everything reachable by keyboard; ⌘K for everything.

## The Dispatchly concept: "calm control room"

A light, quiet workspace where **only what needs action is coloured**. An owner glancing at the dashboard should see the one red overdue number and the one highlighted campaign, and nothing else shouting.

### Colour: Sapphire + Champagne

**Rationale.** An operations tool should feel trustworthy, exact and expensive. A deep blue does that, and navy with warm gold is the classic premium pairing. The earlier aqua and coral read as AI slop because of the *treatment*, not only the hue: neon gradients, coral-to-orange buttons, glows under everything, an aurora and grain on the canvas, gradient hairlines on every card, gradient text, mint tints everywhere. The fix is confidence and restraint: solid colour, crisp contrast, one tonal gradient at most. The primary is an ultramarine-leaning sapphire (`#2447D0`, hue 227), deliberately a little deeper and less bright than Tailwind blue-600/700 and short of indigo/purple drift. The partner is champagne gold-sand, kept small: one key mark, the notification badge, the now-line and the hatched second series.

**Variants compared in the browser** (`screenshots/premium-blue/variant-ice-partner-light-1440.png` vs `after-dashboard-light-1440.jpg`). A: gold-sand partner (chosen). B: ice-blue partner `#8DBCFF` (monochrome blue family). B was tidy but flat: the hatched second series and the badge lost their pop, and nothing separated "the one thing to look at" from the blue. A gives the dashboard a second voice without competing with the primary, and the hatched gold bars read in greyscale too.

**Roles**
| Role | Use | Never |
|---|---|---|
| **Primary** sapphire `#2447D0`, text white; tonal fill `#2C52DC` > `#203FBF` (dark `#6B8CFF`, text `#06103A`). Ramp `primary-50..950` (`#F1F5FF #E3EAFD #C8D6FB #9DB5F7 #6B8CEF #4268E2 #2447D0 #1C38A8 #172D85 #12236A #0B1642`) | Buttons, links, the key data point, focus, selected row edge, in-progress | Large washes, status meaning |
| **Ink** navy `#0F2A66`, white text (dark: the luminous primary with dark text) | Active nav, selected pills and tabs, inverse bars, the smoked invoice panel | Large fills outside the shell |
| **Secondary** champagne `#DDA843`, text `#2E1F02`; text-safe `#86580A`; soft `#F8ECCB` (dark `#E2B04E`, strong `#F0C97A`) | The one key mark on a featured card, notification badge, now-line, the hatched second series, warm avatars | Body text, status meaning, large areas |
| **Canvas** `#F2F5FB`; **card** `#FFFFFF` with a hairline `#DAE1EF` and a soft blue-tinted shadow; **muted** `#E8EDF7` | Page, cards, inputs and inactive pills | Gradients, aurora, grain, frosted cards |
| **Ink levels** `foreground #0B1B3F`, `ink-muted #42506F`, `ink-subtle #54627E` | Text | Pure black, grey below 4.5:1 |
| **Destructive** `#B42318` | Delete buttons, always behind a confirm dialog that names the item | Anything not destructive |

**Status set (semantic, icon + word, never colour alone).**
| Meaning | Token | Treatment |
|---|---|---|
| Late, breached, overdue | `status-late` (red `#A8201F` on `#FDE3E0`) | Soft red chip + alert icon + word |
| At risk, pending, unpaid | `status-risk` (**burnt orange** `#8A3B05` on `#FFE6D2`) | Soft orange chip + clock icon + word. Orange, not amber, so it can never be read as the gold secondary; gold never appears as a chip |
| Done, paid | `status-done` (green `#12662F` on `#DDF3E3`, a different hue from the blue) | Soft green chip + check icon + word |
| In progress | `status-progress` (`#1C38A8` on `#E3EAFD`) | Soft blue chip + timer icon + word |
| Neutral, closed, draft | `status-neutral` (grey) | Grey text + icon, no chip |
KPI deltas follow the same set. At most the top three late rows get the red chip.

**Charts.** Five hues built around the blue, validated with the dataviz validator (lightness band, chroma floor, CVD separation, 3:1 on the card): light `#2B58D6 #C28A12 #00A0B0 #C4405F #5A9E2A` (all checks pass; worst adjacent CVD dE 8.5), dark `#5B84F5 #BF8E26 #12A3B2 #E0657F #6BAE3E` (passes; one CVD pair, moss next to rose at dE 7.0, sits in the 6 to 8 band that is legal with secondary encoding, which the hatching and direct labels provide). Fixed order, never cycled. Series 1 is the primary blue, the second series is champagne gold with hatching (greyscale-safe) and is the one key series, others are `chart-muted`. Pointing at a bar or series dims the rest to 40%.

**Dark mode** is designed, not inverted: deep navy canvas `#070D1F`, card `#0E1936` one step lighter, muted `#162447`, borders `#22345F`; the primary is a luminous but not neon blue `#6B8CFF` with dark text; champagne is warmed (`#E2B04E`) for contrast; status chips on dark tints with light text.

**Gradient rules.** Fills are solid. The only gradients: a barely-there vertical tonal shift (about 6 to 8% lightness) on the primary, ink and secondary fills, and a quiet `--feature-tint` on the one or two featured tiles. Never: gradient text, gradient hairlines, aurora, grain, rainbow, purple.

**Shadow rules.** Blue-tinted, low opacity, offset downwards (`--shadow-primary`, `--shadow-secondary`, `--shadow-ink`, `--shadow-card`, `--card-shadow`). No halos, no coloured glow around anything. Frosted glass only on chrome (rail, top bar pills, popovers) and it falls back to a solid surface without `backdrop-filter` and under reduced transparency.

**Interaction rules.** All motion is 150 to 250ms ease-out; the lift and pop use `--spring`, nothing else bounces. Every colour change is kept under `prefers-reduced-motion`; lift, scale, spring and pop are dropped.
| Element | Hover | Press | Selected / focus |
|---|---|---|---|
| Primary / ink / gold button | Lifts 1px, brightens a step, shadow deepens | Settles, dims slightly | Two-tone focus ring (outer navy or white line, inner blue ring) |
| Outline / ghost button | Blue wash, blue border, blue text | Deeper wash | Same ring |
| Table row | Blue wash and a 3px blue edge on the first cell | n/a | Selected: deeper wash, solid edge |
| Card (KPI, job card) | Lifts 2px, shadow deepens, solid blue hairline fades in, wash | Lifts 1px | Ring |
| Rail / tab nav | Icon scales, wash | Icon shrinks | Solid sapphire pill springs in behind the icon |
| Segmented tabs | Text darkens | n/a | Navy pill slides to the selection |
| Checkbox | Blue border, wash | n/a | Check pops with a spring |
| Chart bar / series | Others dim to 40% | n/a | Same via keyboard |
| Number that changed | n/a | n/a | A soft blue flash behind it (colour only) |

**Removed and why.** Aurora and grain (decoration with no information, and they muddied contrast); coral-to-orange and aqua gradient buttons (the strongest AI tell); glow shadows (halos read as cheap); gradient hairlines on every card (noise); `text-gradient` (hard to read, a cliche); frosted white cards (dense data wants a crisp surface); mint tints. Tokens deleted: `canvas-wash`, `grain-opacity`, `glow-*`, `edge-gradient`, `hero-wash`, `avatar-ring`, `text-gradient(+end)`.

**Contrast.** Every pairing (text on primary and its hover stop, on secondary, tints, hover and press washes, the featured tint, the focus ring line, chart marks, status chips and dots) is computed by `node apps/web/scripts/contrast.mjs` (WCAG 2.x). Body text 4.5:1, large text and UI 3:1, both themes. Add a token, never a hex in a component.


### Tokens (hex values: see `apps/web/src/index.css`, the single source)
Primary: `primary`, `primary-foreground`, `primary-50..950`, `accent-strong` (primary as text), `accent-soft` (tint), `ink`, `ink-foreground`. Secondary: `secondary`, `secondary-foreground`, `secondary-strong`, `secondary-soft`. Surfaces: `canvas` (`background`), `surface` (`card`), `muted`, `accent` (hover), `border`, `input`, `ring`, `row-*`. Text: `foreground`, `ink-muted`, `ink-subtle`. Status: `status-{late,risk,done,progress,neutral}` with `-soft` and `-dot`. Charts: `chart-1..5`, `chart-muted`, `chart-grid`, `hatch-stripe`. Overlays: `scrim`, glass and smoke tokens. Tonal fills: `primary-gradient` (+ `-hover`), `secondary-gradient`, `ink-gradient`, `feature-tint`. Shadows and interaction: `shadow-primary` (+ `-hover`), `shadow-secondary`, `shadow-ink`, `shadow-card`, `card-shadow`, `card-edge`, `hover-wash`, `press-wash`, `edge-hover`, `spring`, `ring-outer`, `glass-shadow`, `elevation-pop`. Utilities: `fill-primary`, `fill-secondary`, `fill-ink`, `surface-interactive`, `featured`, `nav-pill`.

- **Radius:** cards 22px · inputs and buttons 12px · pills 999px.
- **Type:** Geist (or Inter) · display 40/44 light · H1 28 medium · KPI number 36 regular with tabular numerals · body 14 · label 12 medium. Units at 60% size, muted.
- **Elevation:** cards are solid white with a hairline and a soft shadow; interactive cards lift 2px and the shadow deepens on hover. Popovers, menus and dragged items use the pop shadow.
- **Motion:** 150–250ms ease-out for state changes and hover, a spring only for the button lift, card lift, nav pill and checkbox pop. Respect `prefers-reduced-motion` (colour only).

## Anti-slop rules (generic AI-looking UI is a failure)

Never ship any of these:
- Purple gradients, neon or luminous gradients, a rainbow, glows or halos, gradient text, gradient hairlines, an aurora or grain on the canvas, mint or neon tints. (Allowed: a barely-there tonal shift on primary, ink and secondary fills; frosted glass on chrome only, with a solid fallback.) No lime, no neon, no default Tailwind blue-500/indigo.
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
