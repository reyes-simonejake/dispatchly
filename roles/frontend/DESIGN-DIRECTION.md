# Dispatchly: design direction

> **Round 2 overrides (user decision, 2026-12-07).** Where this document conflicts, these win:
> - **Accent is lime `#C8F031`** (dark `#D4F55C`), not orange. Lime is a fill only, always with ink `#111` text or icons on it; never text on a light surface. Emphasis text is ink plus a lime dot or chip.
> - **Frosted glass is in** (CRM reference): a cool blue-grey canvas wash, white glass cards and chrome, smoked ink glass for the Invoices list panel. Tokens and fallbacks live in `apps/web/src/index.css`.
> - The three-colour rule still holds: ink, paper/glass, lime.

Source: the 8 reference shots in `roles/frontend/inspo/`. This turns them into rules. **Take the qualities, never copy a shot.** One reference uses a real company's brand (the invoices shot); nothing of its branding may appear in Dispatchly.

## What the references have in common (why they feel premium)

1. **Quiet canvas, white islands.** Light grey page (#F3F3F1-ish), white cards with large radius (20–24px), no borders, almost no shadow. Space does the separating, not lines.
2. **One accent, used three ways only:** the single primary action, the current selection, and the one data point you should look at. Everything else is greyscale. (Finexy/Fluxa orange, Cargo lime, Deigo red.)
3. **Black as the second accent.** Active nav pill, selected list row, dark list panel: near-black carries "you are here" without adding a colour.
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

### Colour rule: three colours for the whole system (user decision, non-negotiable)

The entire product uses **three colours** (current, Round 2, restored 2026-12-10):
1. **Ink:** near-black `#18181A` / `#111111` (and its cool grey tints). Dark mode ink is `#F5F5F4`.
2. **Paper:** white, frosted glass and the cool blue-grey canvas wash (`#EDF0F5` base, dark `#0B0E14`). Smoked ink glass for the Invoices list panel.
3. **Accent:** lime `#C8F031` (dark `#D4F55C`). A fill only, always with ink text or icons on it. Never text on a light surface (1.3:1 on white). Emphasis text is ink plus a lime dot or chip.

No green, amber, red, blue, purple, teal or orange anywhere: not for status, charts, avatars, badges or illustrations. Greys are cool tints of ink, not extra colours. Where this document still says "accent text" or "orange" below, read: ink text plus a lime fill, dot or chip.

> **Rejected palettes, final (user decision, 2026-12-10).** Three alternatives were tried and the user rejected all of them: Lagoon + Apricot (teal and orange, PR #28), Aqua + Coral (PR #35) and Sapphire + Champagne (PR #37). Do not re-propose a new palette or accent. The ink / paper / lime glass look is the product's identity. Contrast fixes adjust a shade, never the palette concept. Tokens and the checker: `apps/web/src/index.css`, `pnpm --filter @dispatchly/web contrast`.

**How status works without status colours** (also better for accessibility, because colour is never the only signal):
| Meaning | Treatment |
|---|---|
| Needs action now (overdue, SLA breached, error, failed payment) | **Solid lime** fill with ink text + icon + word ("Overdue") |
| At risk / pending (SLA under 15 min, unpaid, waiting) | **Accent outline** or accent dot + word |
| Normal / in progress | **Ink** outline pill + word |
| Done / paid / complete | **Muted grey** fill + check icon + word |
| Selected / active | **Solid ink** (black pill, black row) |
| Destructive action (delete) | Ink button with a confirm dialog that names the item. Not a red button. |

**Charts:** ink and grey tints for every series; the accent marks only the one value that matters (current city, best campaign, today). Second series uses hatching or a lighter grey, never a new hue.

### Tokens
_The values below are the Round 1 warm set and are superseded by Round 2 (lime, cool canvas). The live tokens are in `apps/web/src/index.css`; the table is kept for the non-colour rules._

| Token | Light | Dark |
|---|---|---|
| canvas | `#F3F3F1` | `#0C0C0D` |
| surface (cards) | `#FFFFFF` | `#161618` |
| surface-muted (inputs, inactive pills) | `#ECECEA` | `#1F1F22` |
| ink (text, active pill, selected row) | `#111111` | `#F5F5F4` |
| ink-muted | `#5F5F5C` (AA on white) | `#A1A1A0` |
| line (only where a divider is unavoidable) | `#E4E4E1` | `#2A2A2D` |
| **accent** | `#FF5B1F` | `#FF6A33` |
| accent-soft (tinted chip backgrounds) | accent at 12% | accent at 18% |

Check accent text contrast: `#FF5B1F` on white is below AA for small text, so accent **text** uses a darker accent shade (e.g. `#C43D0A`) or sits on a solid accent fill with white/ink text at a size and weight that passes. Verify every pairing with a contrast checker and record the ratios in the report.

- **Radius:** cards 22px · inputs and buttons 12px · pills 999px.
- **Type:** Geist (or Inter) · display 40/44 light · H1 28 medium · KPI number 36 regular with tabular numerals · body 14 · label 12 medium. Units at 60% size, muted.
- **Elevation:** none on cards; one soft shadow only for popovers, menus and dragged items.
- **Motion:** 150–200ms ease-out; only for state changes (row selected, card dragged, number updated).

### Accent options (user to choose)
1. **Signal orange** (recommended): urgency and "dispatch", warm, matches 3 of 8 references. Works as both "act now" and brand.
2. **Electric lime:** fresh and distinctive, strongest with black panels. Weaker for "overdue" urgency.

(Red is no longer an option: with a three-colour system the accent also carries urgency, and orange does that without reading as an error screen.)

## Anti-slop rules (generic AI-looking UI is a failure)

Never ship any of these:
- Purple/blue gradients, gradient text, glows, glassmorphism, neon borders.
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
5. **`dataviz`**: every chart and KPI tile, using the three-colour chart rule.
6. **Playwright MCP**: screenshot light, dark and 375px; look at them.
7. **`impeccable`** (critique/audit): fix what it finds, especially anything on the anti-slop list.
8. **`web-design-guidelines`**: accessibility audit; record contrast ratios.
9. **`typescript-react-reviewer`**: final code review.

The report includes, per skill: invoked yes/no, the one or two most important things it changed, and the screenshots from step 6.

## Screen by screen

| Screen | Borrow from | How it looks in Dispatchly |
|---|---|---|
| **App shell** | Deigo, Finexy (icon rail); Truck&Co (pill nav) | Slim left rail with icons + tooltips (collapsible to labels), top bar with search/⌘K, city switcher pill, notifications, avatar. Black pill marks the active section. |
| **Owner dashboard** | Finexy, Fluxa | Greeting + date/city filter pills. Row of 4 KPI tiles (revenue, jobs, lead→booking %, avg first-response) with delta chips. Bento: revenue by city (monochrome bars, current city highlighted), "Needs attention" list (SLA breaches, overdue invoices, unassigned jobs), campaign ROAS table, crew utilisation. |
| **Lead inbox** | Invoices shot, Real-estate contacts, Deigo cards | Left list: pill filters with counts (`New 12`, `At risk 3`), each lead a compact row with name, service, city, source chip and **SLA countdown** (turns amber, then red). Selected row inverts to black. Right pane: contact header, routing reason ("Auto-assigned to Sam in 12s: city + capacity"), timeline, one accent CTA ("Send quote"). |
| **Calendar / dispatch** | Truck&Co Gantt | Rows = crew members (avatar + name), horizontal time axis, job blocks coloured by status, a thin accent **now-line**, conflicts outlined in danger red, day/week toggle pill, zoom +/-. |
| **Job board** | Deigo order cards | Kanban columns with compact white cards: job ID, status pill, time, address, crew avatar, quick call/message icons. Selected card gets an accent outline. |
| **Invoices** | Invoices shot, Finexy table | Summary strip: Overdue · Due in 30 days · Avg days to get paid, with thin progress bars. Filter row. List with status pills; detail pane with line items and one accent "Send payment link". |
| **Customer profile** | Real-estate contacts, Deigo | Header with name, tags, lifetime value, phone/email quick actions; tabs; unified timeline (calls, SMS, jobs, invoices, reviews). |
| **Crew mobile view** | Fluxa big numbers, Finexy buttons | Today's jobs as large cards, one accent "Start job" / "Complete" button, checklist with large tap targets, photo upload tile. |
| **Settings / rules** | Cargo loading options list | Clean rule rows (routing rules, commission tiers) with inline edit, drag to reorder priority. |
| **Public booking form** | Finexy/Fluxa calm | Short 3-step form on a white card: service, address and time, contact. One accent button. Trust row (reviews, insured). |

## Quality checklist (every screen, before it is "done")
- [ ] Only the primary action, the selection and the one key data point use the accent
- [ ] Numbers use tabular figures; units are small and muted
- [ ] Loading (skeleton), empty (helpful message + action), error, permission-denied states exist
- [ ] Body text passes AA in both themes; focus rings visible
- [ ] Works at 375px wide; tables collapse to cards
- [ ] Long names truncate with a tooltip; nothing overflows
- [ ] Keyboard: every action reachable; ⌘K finds every screen
