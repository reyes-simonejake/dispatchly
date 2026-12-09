# Vivid palette: Aqua Jewel + Coral Glow (2026-12-10)

Branch `web/vivid-palette`, based on `main`. Feedback on the shipped Lagoon + Apricot palette: too dull, wanted interactive, premium, trendy colour, without copying the inspo (no black + lime, no cool blue-grey) and without the generic AI look (no purple-to-blue gradient, no default Tailwind blue/indigo). Mock/demo mode is unchanged; the production build holds no mock layer (checked: `vite build` output has no `mockServiceWorker` or msw).

## What changed

**Colour**
- Primary: jewel aqua gradient `#28DCC2 > #0CC2AB > #00A596` with deep ink text `#02241F` (never white on it). Flat mark colour `#007A6F` (3:1 on canvas). Dark: `#5AF2DA > #2EE6C8 > #14C4AC`.
- Ink (selected pills, segmented tabs): deep teal gradient `#087F72 > #045048`, white text.
- Secondary: coral glow gradient `#FFA067 > #FF6A4D`, text `#3B1005`, text-safe `#952E07`. Used on the notification badge, the hero KPI icon, the now-line and the hatched second series.
- Glow tint: mint wash `#D2F6EE` (hover and selected washes). No other hues.
- Canvas: aurora (mint glow top right, coral-apricot glow bottom left, a faint aqua centre) plus a fixed SVG grain film, under frosted glass. Dark is deep navy-teal `#04141A` with a teal aurora and an ember glow.
- Status set stays semantic, slightly crisper (hairline inset ring on chips, same icon + word rule). Charts: `#00A396 #F0603A #2F7FD6 #B88300 #C2449A` light, `#10B098 #EA6A42 #4A8AEA #C09418 #C852A8` dark, validated with the dataviz validator (all five checks pass in both modes, on `#FFFFFF` and `#0C2227`). Second series stays hatched.

**Depth** (key surfaces only): primary button, nav pill, ink fills (`bg-ink` is now a gradient everywhere), the hero KPI tile and the "People waiting" card (`featured`: gradient hairline + wash), chart fill (aqua top to bottom), avatar rings, one gradient hero number (`text-gradient`, ink fallback, both ends AA).

**Interaction** (`apps/web/src/index.css`, "Interaction layer", plus component classes)
- Buttons lift 1px, brighten and grow their tinted glow; press settles and dims; outline and ghost get a mint wash, aqua border and aqua text.
- Table rows: mint wash plus a 3px aqua edge on the first cell; selected rows keep a solid edge.
- KPI tiles and job cards lift 3px (spring), the shadow turns into a tinted glow, an aqua-to-coral gradient hairline fades in.
- Rail, crew tab bar, mobile nav: a gradient pill springs in behind the icon; the icon scales on hover and shrinks on press. Segmented tabs already slide an indicator; it is now the ink gradient with glow.
- Checkbox: aqua border on hover, check pops with a spring, checked state glows.
- Chart: hovering or arrowing to a bar dims the others to 40% (already there) and now glows the active bar; legend and tooltip swatches use the gradient.
- Numbers that change flash a mint wash (`AnimatedNumber`).
- Focus ring: a two-tone ring (aqua halo from the component, plus a solid ink line in light or white line in dark, 3px offset).
- Calendar blocks: booked blocks wash mint on hover; the cleaning-now block has the ink gradient and glow.
- Reduced motion: every colour, glow and wash change stays; lift, scale, spring and pop are dropped. Measured with `reducedMotion: reduce`: button `translate: none` and KPI `translate: none`, glow shadow still changes.

**Tokens added** (existing names kept): `--primary-hi/-mid/-lo`, `--secondary-hi/-lo`, `--ink-hi/-lo`, `--primary-gradient` (+ `-hover`), `--secondary-gradient`, `--ink-gradient`, `--text-gradient` (+ `-end`), `--edge-gradient`, `--hero-wash`, `--avatar-ring`, `--glow-primary` (+ `-hover`), `--glow-secondary`, `--glow-ink`, `--glow-card`, `--hover-wash`, `--press-wash`, `--edge-hover`, `--spring`, `--ring-outer`, `--grain-opacity`. Utilities: `fill-primary`, `fill-secondary`, `fill-ink`, `surface-interactive`, `featured`, `text-gradient`, `nav-pill`.

## Variants tried, and why this one
Looked at in the browser on the dashboard (`screenshots/vivid-palette/varA-light.png`, `varB-light.png`):
- **A, emerald-aqua + coral (chosen).** Warm-leaning jewel tone, distinct from the leaf-green "done" status, pairs naturally with coral, reads as fresh and clean for a cleaning company, and glows well in dark.
- **B, cyan-aqua + rose-coral.** Brighter, but it drifted toward the cool, blue-leaning fintech look the user ruled out, and cyan sits close to default Tailwind cyan/sky.
- A third, a pure emerald, was dropped without a render: it collides with the semantic "done" green.
Design-lead critique after iteration: the first pass still read pale because the active nav and primary CTA were the old dark ink and the aurora was faint. Fixed by moving the primary CTA and active nav to the jewel gradient (ink kept for selected segments as a deep anchor), strengthening the aurora and adding the featured hairline. Remaining honest critique: on light, large white cards still cover most of the aurora, so the colour lives at the edges and in the controls; dark is the stronger of the two.

## Contrast (WCAG 2.x, `node apps/web/scripts/contrast.mjs`), 0 failures
The script now also checks: text on every gradient endpoint (primary, ink, secondary hi/mid/lo), both ends of the gradient text, accent and secondary text on the hover and selected washes and on the worst point of the aurora, and the two-tone focus line (3:1). Two token fixes came from it (status dots at 3:1 on cards, `ink-subtle` and `secondary-strong` darkened); chart-4 gold was darkened by the dataviz validator step.

| Mode | Foreground | Background | Min | Ratio | Result |
|---|---|---|---|---|---|
| light | foreground | card | 4.5 | 15.46 | pass |
| light | ink-muted | card | 4.5 | 7.48 | pass |
| light | foreground | canvas | 4.5 | 9.66 | pass |
| light | ink-muted | canvas | 4.5 | 4.67 | pass |
| light | foreground | glass (64%) | 4.5 | 13.03 | pass |
| light | ink-muted | glass (64%) | 4.5 | 6.30 | pass |
| light | foreground | glass-strong (86%) | 4.5 | 14.48 | pass |
| light | ink-muted | glass-strong (86%) | 4.5 | 7.00 | pass |
| light | foreground | popover | 4.5 | 14.92 | pass |
| light | ink-muted | popover | 4.5 | 7.21 | pass |
| light | foreground | muted | 4.5 | 12.82 | pass |
| light | ink-muted | muted | 4.5 | 6.20 | pass |
| light | foreground | row-bg | 4.5 | 15.24 | pass |
| light | ink-muted | row-bg | 4.5 | 7.37 | pass |
| light | foreground | row-hover | 4.5 | 14.31 | pass |
| light | ink-muted | row-hover | 4.5 | 6.92 | pass |
| light | foreground | row-selected | 4.5 | 13.34 | pass |
| light | ink-muted | row-selected | 4.5 | 6.45 | pass |
| light | foreground | accent-soft | 4.5 | 13.37 | pass |
| light | ink-muted | accent-soft | 4.5 | 6.47 | pass |
| light | ink-subtle | card | 4.5 | 5.80 | pass |
| light | ink-subtle | glass-strong (86%) | 4.5 | 5.43 | pass |
| light | ink-subtle | muted | 4.5 | 4.81 | pass |
| light | ink-subtle | row-bg | 4.5 | 5.72 | pass |
| light | accent-strong | card | 4.5 | 6.59 | pass |
| light | accent-strong | glass-strong (86%) | 4.5 | 6.17 | pass |
| light | accent-strong | accent-soft | 4.5 | 5.70 | pass |
| light | accent-strong | row-selected | 4.5 | 5.69 | pass |
| light | primary-foreground | primary-hi (gradient stop) | 4.5 | 9.50 | pass |
| light | primary-foreground | primary-mid (gradient stop) | 4.5 | 7.31 | pass |
| light | primary-foreground | primary-lo (gradient stop) | 4.5 | 5.35 | pass |
| light | ink-foreground | ink (gradient stop) | 4.5 | 6.95 | pass |
| light | ink-foreground | ink-hi (gradient stop) | 4.5 | 4.90 | pass |
| light | ink-foreground | ink-lo (gradient stop) | 4.5 | 9.35 | pass |
| light | secondary-foreground | secondary (gradient stop) | 4.5 | 6.48 | pass |
| light | secondary-foreground | secondary-hi (gradient stop) | 4.5 | 8.30 | pass |
| light | secondary-foreground | secondary-lo (gradient stop) | 4.5 | 5.88 | pass |
| light | foreground | card | 4.5 | 15.46 | pass |
| light | foreground | glass-strong (86%) | 4.5 | 14.48 | pass |
| light | text-gradient-end | card | 4.5 | 6.59 | pass |
| light | text-gradient-end | glass-strong (86%) | 4.5 | 6.17 | pass |
| light | accent-strong | row-hover | 4.5 | 6.10 | pass |
| light | secondary-strong | canvas | 4.5 | 4.91 | pass |
| light | secondary-strong | glass-strong (86%) | 4.5 | 7.36 | pass |
| light | status-progress | row-selected | 4.5 | 5.69 | pass |
| light | ring-outer | card | 3 | 9.60 | pass |
| light | ring-outer | canvas | 3 | 5.99 | pass |
| light | foreground | secondary-soft | 4.5 | 13.13 | pass |
| light | secondary-strong | card | 4.5 | 7.86 | pass |
| light | secondary-strong | secondary-soft | 4.5 | 6.67 | pass |
| light | destructive-foreground | destructive (fill) | 4.5 | 5.90 | pass |
| light | destructive | card | 4.5 | 5.90 | pass |
| light | destructive | destructive-soft | 4.5 | 4.79 | pass |
| light | sidebar-foreground | sidebar | 4.5 | 10.27 | pass |
| light | status-late | status-late-soft (chip) | 4.5 | 5.84 | pass |
| light | status-late | card | 4.5 | 7.19 | pass |
| light | status-late | glass-strong (86%) | 4.5 | 6.73 | pass |
| light | status-late-dot | card | 3 | 3.84 | pass |
| light | status-risk | status-risk-soft (chip) | 4.5 | 6.55 | pass |
| light | status-risk | card | 4.5 | 7.77 | pass |
| light | status-risk | glass-strong (86%) | 4.5 | 7.27 | pass |
| light | status-risk-dot | card | 3 | 3.40 | pass |
| light | status-done | status-done-soft (chip) | 4.5 | 6.03 | pass |
| light | status-done | card | 4.5 | 7.08 | pass |
| light | status-done | glass-strong (86%) | 4.5 | 6.63 | pass |
| light | status-done-dot | card | 3 | 4.18 | pass |
| light | status-progress | status-progress-soft (chip) | 4.5 | 5.61 | pass |
| light | status-progress | card | 4.5 | 6.59 | pass |
| light | status-progress | glass-strong (86%) | 4.5 | 6.17 | pass |
| light | status-progress-dot | card | 3 | 3.90 | pass |
| light | status-neutral | status-neutral-soft (chip) | 4.5 | 6.17 | pass |
| light | status-neutral | card | 4.5 | 7.48 | pass |
| light | status-neutral | glass-strong (86%) | 4.5 | 7.00 | pass |
| light | status-neutral-dot | card | 3 | 3.72 | pass |
| light | avatar-1-foreground | avatar-1 | 4.5 | 9.74 | pass |
| light | avatar-2-foreground | avatar-2 | 4.5 | 9.98 | pass |
| light | avatar-3-foreground | avatar-3 | 4.5 | 6.05 | pass |
| light | ring | card | 3 | 5.23 | pass |
| light | ring | canvas | 3 | 3.27 | pass |
| light | secondary-strong | canvas | 3 | 4.91 | pass |
| light | primary | card | 3 | 5.23 | pass |
| light | primary | canvas | 3 | 3.27 | pass |
| light | ink | canvas | 3 | 4.34 | pass |
| light | chart-1 | card | 3 | 3.14 | pass |
| light | chart-2 | card | 3 | 3.26 | pass |
| light | chart-3 | card | 3 | 4.10 | pass |
| light | chart-4 | card | 3 | 3.34 | pass |
| light | chart-5 | card | 3 | 4.58 | pass |
| light | chart-muted | card | 3 | 3.12 | pass |
| light | secondary-strong | card | 3 | 7.86 | pass |
| light | status-neutral-dot | card | 3 | 3.72 | pass |
| light | foreground (dark) | smoke panel | 4.5 | 10.02 | pass |
| light | ink-muted (dark) | smoke panel | 4.5 | 5.89 | pass |
| light | status-late (dark) | smoke panel | 4.5 | 6.03 | pass |
| light | primary (dark) | smoke panel | 3 | 6.97 | pass |
| light | foreground (light) | smoke-active row | 4.5 | 13.81 | pass |
| light | ink-muted (light) | smoke-active row | 4.5 | 6.68 | pass |
| dark | foreground | card | 4.5 | 14.98 | pass |
| dark | ink-muted | card | 4.5 | 8.80 | pass |
| dark | foreground | canvas | 4.5 | 10.10 | pass |
| dark | ink-muted | canvas | 4.5 | 5.94 | pass |
| dark | foreground | glass (64%) | 4.5 | 11.75 | pass |
| dark | ink-muted | glass (64%) | 4.5 | 6.91 | pass |
| dark | foreground | glass-strong (86%) | 4.5 | 14.38 | pass |
| dark | ink-muted | glass-strong (86%) | 4.5 | 8.46 | pass |
| dark | foreground | popover | 4.5 | 12.88 | pass |
| dark | ink-muted | popover | 4.5 | 7.58 | pass |
| dark | foreground | muted | 4.5 | 12.70 | pass |
| dark | ink-muted | muted | 4.5 | 7.47 | pass |
| dark | foreground | row-bg | 4.5 | 14.35 | pass |
| dark | ink-muted | row-bg | 4.5 | 8.44 | pass |
| dark | foreground | row-hover | 4.5 | 12.23 | pass |
| dark | ink-muted | row-hover | 4.5 | 7.19 | pass |
| dark | foreground | row-selected | 4.5 | 10.10 | pass |
| dark | ink-muted | row-selected | 4.5 | 5.94 | pass |
| dark | foreground | accent-soft | 4.5 | 10.84 | pass |
| dark | ink-muted | accent-soft | 4.5 | 6.37 | pass |
| dark | ink-subtle | card | 4.5 | 7.05 | pass |
| dark | ink-subtle | glass-strong (86%) | 4.5 | 6.77 | pass |
| dark | ink-subtle | muted | 4.5 | 5.98 | pass |
| dark | ink-subtle | row-bg | 4.5 | 6.75 | pass |
| dark | accent-strong | card | 4.5 | 12.39 | pass |
| dark | accent-strong | glass-strong (86%) | 4.5 | 11.90 | pass |
| dark | accent-strong | accent-soft | 4.5 | 8.97 | pass |
| dark | accent-strong | row-selected | 4.5 | 8.35 | pass |
| dark | primary-foreground | primary-hi (gradient stop) | 4.5 | 12.12 | pass |
| dark | primary-foreground | primary-mid (gradient stop) | 4.5 | 10.61 | pass |
| dark | primary-foreground | primary-lo (gradient stop) | 4.5 | 7.62 | pass |
| dark | ink-foreground | ink (gradient stop) | 4.5 | 10.61 | pass |
| dark | ink-foreground | ink-hi (gradient stop) | 4.5 | 12.12 | pass |
| dark | ink-foreground | ink-lo (gradient stop) | 4.5 | 8.52 | pass |
| dark | secondary-foreground | secondary (gradient stop) | 4.5 | 8.09 | pass |
| dark | secondary-foreground | secondary-hi (gradient stop) | 4.5 | 10.25 | pass |
| dark | secondary-foreground | secondary-lo (gradient stop) | 4.5 | 7.04 | pass |
| dark | foreground | card | 4.5 | 14.98 | pass |
| dark | foreground | glass-strong (86%) | 4.5 | 14.38 | pass |
| dark | text-gradient-end | card | 4.5 | 12.39 | pass |
| dark | text-gradient-end | glass-strong (86%) | 4.5 | 11.90 | pass |
| dark | accent-strong | row-hover | 4.5 | 10.11 | pass |
| dark | secondary-strong | canvas | 4.5 | 5.98 | pass |
| dark | secondary-strong | glass-strong (86%) | 4.5 | 8.52 | pass |
| dark | status-progress | row-selected | 4.5 | 8.35 | pass |
| dark | ring-outer | card | 3 | 16.49 | pass |
| dark | ring-outer | canvas | 3 | 11.11 | pass |
| dark | foreground | secondary-soft | 4.5 | 13.63 | pass |
| dark | secondary-strong | card | 4.5 | 8.87 | pass |
| dark | secondary-strong | secondary-soft | 4.5 | 8.07 | pass |
| dark | destructive-foreground | destructive (fill) | 4.5 | 8.59 | pass |
| dark | destructive | card | 4.5 | 8.10 | pass |
| dark | destructive | destructive-soft | 4.5 | 7.45 | pass |
| dark | sidebar-foreground | sidebar | 4.5 | 11.42 | pass |
| dark | status-late | status-late-soft (chip) | 4.5 | 8.29 | pass |
| dark | status-late | card | 4.5 | 9.01 | pass |
| dark | status-late | glass-strong (86%) | 4.5 | 8.66 | pass |
| dark | status-late-dot | card | 3 | 5.84 | pass |
| dark | status-risk | status-risk-soft (chip) | 4.5 | 9.58 | pass |
| dark | status-risk | card | 4.5 | 11.39 | pass |
| dark | status-risk | glass-strong (86%) | 4.5 | 10.94 | pass |
| dark | status-risk-dot | card | 3 | 9.14 | pass |
| dark | status-done | status-done-soft (chip) | 4.5 | 8.68 | pass |
| dark | status-done | card | 4.5 | 11.19 | pass |
| dark | status-done | glass-strong (86%) | 4.5 | 10.75 | pass |
| dark | status-done-dot | card | 3 | 8.70 | pass |
| dark | status-progress | status-progress-soft (chip) | 4.5 | 8.97 | pass |
| dark | status-progress | card | 4.5 | 12.39 | pass |
| dark | status-progress | glass-strong (86%) | 4.5 | 11.90 | pass |
| dark | status-progress-dot | card | 3 | 10.42 | pass |
| dark | status-neutral | status-neutral-soft (chip) | 4.5 | 8.02 | pass |
| dark | status-neutral | card | 4.5 | 9.79 | pass |
| dark | status-neutral | glass-strong (86%) | 4.5 | 9.40 | pass |
| dark | status-neutral-dot | card | 3 | 5.05 | pass |
| dark | avatar-1-foreground | avatar-1 | 4.5 | 8.97 | pass |
| dark | avatar-2-foreground | avatar-2 | 4.5 | 8.85 | pass |
| dark | avatar-3-foreground | avatar-3 | 4.5 | 11.79 | pass |
| dark | ring | card | 3 | 11.89 | pass |
| dark | ring | canvas | 3 | 8.02 | pass |
| dark | secondary-strong | canvas | 3 | 5.98 | pass |
| dark | primary | card | 3 | 10.42 | pass |
| dark | primary | canvas | 3 | 7.02 | pass |
| dark | ink | canvas | 3 | 7.02 | pass |
| dark | chart-1 | card | 3 | 6.03 | pass |
| dark | chart-2 | card | 3 | 5.21 | pass |
| dark | chart-3 | card | 3 | 4.80 | pass |
| dark | chart-4 | card | 3 | 5.88 | pass |
| dark | chart-5 | card | 3 | 4.10 | pass |
| dark | chart-muted | card | 3 | 4.16 | pass |
| dark | secondary-strong | card | 3 | 8.87 | pass |
| dark | status-neutral-dot | card | 3 | 5.05 | pass |
| dark | foreground (dark) | smoke panel | 4.5 | 12.04 | pass |
| dark | ink-muted (dark) | smoke panel | 4.5 | 7.08 | pass |
| dark | status-late (dark) | smoke panel | 4.5 | 7.25 | pass |
| dark | primary (dark) | smoke panel | 3 | 8.38 | pass |
| dark | foreground (light) | smoke-active row | 4.5 | 13.81 | pass |
| dark | ink-muted (light) | smoke-active row | 4.5 | 6.68 | pass |

## Verification
- `pnpm typecheck`, `pnpm lint` (0 errors, 2 pre-existing warnings), `pnpm test` (17 pass), `vite build` (no mock layer in output): pass.
- `E2E_PORT=5391 VITE_USE_MOCKS=true pnpm e2e`: 129 passed, 3 "expected to fail, but passed". Those three are QA `test.fail` markers for defects D2 to D4 (`data-modes.spec.ts` lines 143, 183, 202) that PR #31 already fixed on main; they are not caused by this change. **Handoff to QA:** remove the three `test.fail` markers.
- One real regression was caught by e2e and fixed: a focus-ring entry animation delayed the city menu items enough to flake `access.spec.ts` "city pill defaults to all cities" (2 of 3 fails). The animation is removed (commit "fix(web): drop the focus ring animation"). The test passes 4 of 4 after, and passes 4 of 4 on main.
- Browser: bulk before/after captures (Dashboard, Inquiries, Jobs board, Invoices, Today as crew, Calendar, empty dashboard and empty inquiries; light and dark; 1440 and 390 wide) were taken with a Playwright test-runner script against the dev server, because 64 captures through the MCP one call at a time is not practical. Hover, pressed, focus and chart-series states, the contrast spot checks (computed colours of the active nav icon) and the variant comparison were done with the Playwright MCP. The reduced-motion check used a script (`reducedMotion: reduce`).
- Screenshots: `roles/frontend/reports/screenshots/vivid-palette/` (`before-*` and `after-*` jpgs; `state-*` for row, KPI card, chart series and button hover, pressed, focus; `varA`, `varB`).

## Skills
The skill texts were loaded at the start of the task (react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable, ui-ux-pro-max, web-design-guidelines, dataviz). What each changed in practice:
- dataviz: ran `validate_palette.js` for both chart palettes; it moved chart-4 darker in light and the dark set into the 0.48 to 0.70 lightness band.
- tailwind-v4-shadcn: kept tokens at root (`:root` and `.dark`, no `@layer`), new colours via tokens, new behaviour as `@utility` classes, no `@apply` added, no config file.
- frontend-design and impeccable: the "spend boldness in one place" and craft-floor checks produced the featured-card limit (two), one gradient number, and the decision to keep ink as the quiet anchor.
- web-design-guidelines: focus ring visible and two-tone, `prefers-reduced-motion` honoured for every new motion, hover never the only affordance (nothing is hover-only).
- ui-ux-pro-max, react-patterns, tanstack-query, typescript-react-reviewer: no data or structure changes were needed; the reviewer pass caught the `className=` JSX slip and the `iconButtonClass` arity error before commit. The shadcn MCP was not used: no new primitive was added.

## Not done
- No Playwright visual snapshot update (QA owns `e2e/`; none exists for colour).
- Notification, command palette, popover and sheet states were not re-captured in dark; they inherit the tokens and the overlay rule.
- Avatar gradient ring is subtle at 24px and mostly visible on the 32 to 40px avatars.
- Grain is one fixed SVG film at 5% (light) and 7% (dark); not measured on low-end GPUs.
