# Premium blue: Sapphire + Champagne (2026-12-10)

Branch `web/premium-blue`, based on `main`. **Supersedes PR #35** (`web/vivid-palette`, Aqua Jewel + Coral Glow): this branch contains #35's commits (its interaction layer is kept) and recolours and de-slops them on top, so #35 can be closed. Mock/demo mode unchanged; `vite build` output has no `mockServiceWorker` or msw string (SEC-09).

## User feedback and the diagnosis
"So AI slop" about aqua + coral. The slop was the treatment as much as the hue: luminous aqua gradients, coral-to-orange gradient buttons, glow shadows everywhere, an aurora and grain on the canvas, gradient hairlines on every card, gradient text, mint tints. All removed.

## Chosen palette
| Role | Light | Dark |
|---|---|---|
| Primary (sapphire) | `#2447D0`, text white; tonal fill `#2C52DC` > `#203FBF`; ramp 50-950 `#F1F5FF #E3EAFD #C8D6FB #9DB5F7 #6B8CEF #4268E2 #2447D0 #1C38A8 #172D85 #12236A #0B1642` | `#6B8CFF`, text `#06103A` |
| Ink (navy) | `#0F2A66`, white text | `#6B8CFF` |
| Secondary (champagne) | `#DDA843`, text `#2E1F02`, text-safe `#86580A`, soft `#F8ECCB` | `#E2B04E`, strong `#F0C97A`, soft `#2E2410` |
| Canvas / card / muted / border | `#F2F5FB` / `#FFFFFF` / `#E8EDF7` / `#DAE1EF` | `#070D1F` / `#0E1936` / `#162447` / `#22345F` |
| Text | `#0B1B3F`, `#42506F`, `#54627E` | `#E8EEFF`, `#A4B2D6`, `#90A0C8` |
| Status late / at risk / done / progress / neutral | text `#A8201F #8A3B05 #12662F #1C38A8 #42506F` on `#FDE3E0 #FFE6D2 #DDF3E3 #E3EAFD #E8EDF7` | light text on dark tints |
| Charts 1-5 | `#2B58D6 #C28A12 #00A0B0 #C4405F #5A9E2A` | `#5B84F5 #BF8E26 #12A3B2 #E0657F #6BAE3E` |

**Why this and not the other partner.** Compared in the browser: A gold-sand (`variant`: dashboard after) vs B ice blue `#8DBCFF` (`variant-ice-partner-light-1440.png`). B was a tidy monochrome but flat; the hatched second series and the badge lost their pop and nothing separated "the one thing to look at". Gold gives a second, understated voice, reads in greyscale through hatching, and navy plus gold is the premium pairing. The primary is hue 227, deeper and less bright than Tailwind blue-600/700, short of indigo. **At risk vs gold:** at-risk is now burnt orange (`#8A3B05` on `#FFE6D2`, dot `#D9570F`), and gold never appears as a status chip, so the two cannot be confused (both still carry icon + word).

## What changed
- `apps/web/src/index.css`: full token rewrite (light and dark), ramp `primary-50..950`; canvas is flat, cards solid white with hairline and soft blue-tinted shadow (no backdrop blur), frost only on chrome with solid fallbacks; gradients reduced to a ~6-8% tonal shift on primary, ink and secondary fills plus a `--feature-tint` on the one or two featured tiles; `featured` now has a solid hairline and a short champagne mark at the top edge; `surface-interactive` hairline is a solid blue edge. Removed tokens: `canvas-wash`, `grain-opacity`, `glow-*` (renamed `shadow-*`), `edge-gradient`, `hero-wash`, `avatar-ring`, `text-gradient(+end)`. Fixed a latent bug: `--ink-gradient` and `--secondary-gradient` were not redefined in `.theme-dark`, so the selected tab in the dark Invoices panel kept the light navy (invisible); caught in the screenshots.
- Components: `--glow-*` references renamed to `--shadow-*` (button, checkbox, calendar block, tab toolbar, job board); the dashboard hero number is plain ink (no gradient text).
- Interaction layer kept (button lift and brighten, row wash and edge, nav pill spring, tab pill slide, two-tone focus ring, chart dim-others, springy checkbox, number flash), all respecting `prefers-reduced-motion`; glow halos replaced by tonal shadow changes.
- `apps/web/scripts/contrast.mjs`: no canvas wash to composite; now also covers the primary hover stops, hover and press washes over a card, the featured tint, text on secondary-soft and primary-lo. 212 pairs, 0 failing.
- `roles/frontend/DESIGN-DIRECTION.md`: palette, rationale, variants, removed list, shadow and interaction rules.

## Verification
- typecheck, lint (existing warnings only), unit tests (17), `vite build` pass; built `dist` has no msw strings.
- `pnpm e2e` (`E2E_PORT=5393`): 129 passed, 3 failed. The 3 are `data-modes.spec.ts` lines 143, 183, 202: "Expected to fail, but passed" (`test.fixme`-style annotations on defects that PR #31 already fixed). Not caused by this change. **Handoff to QA:** flip those three (branch `qa/flip-fixed-defects` exists).
- Screenshots, `roles/frontend/reports/screenshots/premium-blue/`: before (the vivid branch run on a separate port, since 5321 was not serving) and after for Dashboard, Inquiries, Jobs board, Invoices, Today, Calendar, empty Dashboard and empty Inquiries, light and dark, 1440 and 390 (bulk by a throwaway Playwright runner script; the MCP browser was used for the dashboard light, dark and the ice variant). States: button hover and pressed, row hover, focus ring, KPI hover.
- Today is permission-gated for the owner persona, so its shots show the gate (unchanged behaviour).
- Critique loop: first pass was clean but the champagne barely appeared, so the featured tile got a short gold mark; dark Invoices showed an invisible selected tab (fixed above). Honest remaining critique: light mode is deliberately quiet; the colour lives in controls, the chart and the navy panel.
- Skills: `ui-ux-pro-max`, `frontend-design` (palette plan and partner comparison), `tailwind-v4-shadcn` (token architecture, `@theme inline` mapping kept), `react-patterns`, `tanstack-query-best-practices` (no data code touched), `dataviz` (validator on both chart palettes), `impeccable` (the de-slop diagnosis), `web-design-guidelines` (contrast, focus), `typescript-react-reviewer` (diff review: renames only, no logic change).

## Not done
Hex values in two Invoices smoked-panel inset highlights (`rgb(255 255 255 / x)`) remain in components, unchanged from before. No visual regression goldens exist to update.

## Contrast table (`node apps/web/scripts/contrast.mjs --md`), 212 pairs, 0 failing
| Mode | Foreground | Background | Min | Ratio | Result |
|---|---|---|---|---|---|
| light | foreground | card | 4.5 | 16.90 | pass |
| light | ink-muted | card | 4.5 | 8.05 | pass |
| light | foreground | canvas | 4.5 | 15.47 | pass |
| light | ink-muted | canvas | 4.5 | 7.37 | pass |
| light | foreground | glass (72%) | 4.5 | 16.46 | pass |
| light | ink-muted | glass (72%) | 4.5 | 7.84 | pass |
| light | foreground | glass-strong (92%) | 4.5 | 16.76 | pass |
| light | ink-muted | glass-strong (92%) | 4.5 | 7.99 | pass |
| light | foreground | popover | 4.5 | 16.76 | pass |
| light | ink-muted | popover | 4.5 | 7.99 | pass |
| light | foreground | muted | 4.5 | 14.39 | pass |
| light | ink-muted | muted | 4.5 | 6.86 | pass |
| light | foreground | row-bg | 4.5 | 16.47 | pass |
| light | ink-muted | row-bg | 4.5 | 7.85 | pass |
| light | foreground | row-hover | 4.5 | 15.21 | pass |
| light | ink-muted | row-hover | 4.5 | 7.24 | pass |
| light | foreground | row-selected | 4.5 | 13.90 | pass |
| light | ink-muted | row-selected | 4.5 | 6.62 | pass |
| light | foreground | accent-soft | 4.5 | 14.04 | pass |
| light | ink-muted | accent-soft | 4.5 | 6.69 | pass |
| light | ink-subtle | card | 4.5 | 6.13 | pass |
| light | ink-subtle | glass-strong (92%) | 4.5 | 6.08 | pass |
| light | ink-subtle | muted | 4.5 | 5.22 | pass |
| light | ink-subtle | row-bg | 4.5 | 5.98 | pass |
| light | accent-strong | card | 4.5 | 9.63 | pass |
| light | accent-strong | glass-strong (92%) | 4.5 | 9.56 | pass |
| light | accent-strong | accent-soft | 4.5 | 8.00 | pass |
| light | accent-strong | row-selected | 4.5 | 7.92 | pass |
| light | primary-foreground | primary-hi (gradient stop) | 4.5 | 6.27 | pass |
| light | primary-foreground | primary-mid (gradient stop) | 4.5 | 7.03 | pass |
| light | primary-foreground | primary-lo (gradient stop) | 4.5 | 8.32 | pass |
| light | ink-foreground | ink (gradient stop) | 4.5 | 13.61 | pass |
| light | ink-foreground | ink-hi (gradient stop) | 4.5 | 12.38 | pass |
| light | ink-foreground | ink-lo (gradient stop) | 4.5 | 14.85 | pass |
| light | secondary-foreground | secondary (gradient stop) | 4.5 | 7.43 | pass |
| light | secondary-foreground | secondary-hi (gradient stop) | 4.5 | 8.35 | pass |
| light | secondary-foreground | secondary-lo (gradient stop) | 4.5 | 6.82 | pass |
| light | primary-foreground | primary hover stop 1 | 4.5 | 5.26 | pass |
| light | primary-foreground | primary hover stop 2 | 4.5 | 6.97 | pass |
| light | foreground | hover-wash on card | 4.5 | 15.39 | pass |
| light | ink-muted | hover-wash on card | 4.5 | 7.33 | pass |
| light | accent-strong | hover-wash on card | 4.5 | 8.77 | pass |
| light | foreground | press-wash on card | 4.5 | 13.96 | pass |
| light | ink-muted | press-wash on card | 4.5 | 6.65 | pass |
| light | accent-strong | press-wash on card | 4.5 | 7.96 | pass |
| light | foreground | primary-50 (featured tint) | 4.5 | 15.49 | pass |
| light | ink-muted | primary-50 (featured tint) | 4.5 | 7.38 | pass |
| light | accent-strong | primary-50 (featured tint) | 4.5 | 8.83 | pass |
| light | ink-muted | secondary-soft | 4.5 | 6.84 | pass |
| light | primary-foreground | primary-lo (button pressed) | 4.5 | 8.32 | pass |
| light | accent-strong | row-hover | 4.5 | 8.67 | pass |
| light | secondary-strong | canvas | 4.5 | 5.63 | pass |
| light | secondary-strong | glass-strong (92%) | 4.5 | 6.10 | pass |
| light | status-progress | row-selected | 4.5 | 7.92 | pass |
| light | ring-outer | card | 3 | 13.61 | pass |
| light | ring-outer | canvas | 3 | 12.46 | pass |
| light | foreground | secondary-soft | 4.5 | 14.36 | pass |
| light | secondary-strong | card | 4.5 | 6.15 | pass |
| light | secondary-strong | secondary-soft | 4.5 | 5.23 | pass |
| light | destructive-foreground | destructive (fill) | 4.5 | 6.57 | pass |
| light | destructive | card | 4.5 | 6.57 | pass |
| light | destructive | destructive-soft | 4.5 | 5.45 | pass |
| light | sidebar-foreground | sidebar | 4.5 | 11.26 | pass |
| light | status-late | status-late-soft (chip) | 4.5 | 5.96 | pass |
| light | status-late | card | 4.5 | 7.26 | pass |
| light | status-late | glass-strong (92%) | 4.5 | 7.21 | pass |
| light | status-late-dot | card | 3 | 4.36 | pass |
| light | status-risk | status-risk-soft (chip) | 4.5 | 6.46 | pass |
| light | status-risk | card | 4.5 | 7.75 | pass |
| light | status-risk | glass-strong (92%) | 4.5 | 7.69 | pass |
| light | status-risk-dot | card | 3 | 3.95 | pass |
| light | status-done | status-done-soft (chip) | 4.5 | 6.07 | pass |
| light | status-done | card | 4.5 | 7.08 | pass |
| light | status-done | glass-strong (92%) | 4.5 | 7.02 | pass |
| light | status-done-dot | card | 3 | 3.64 | pass |
| light | status-progress | status-progress-soft (chip) | 4.5 | 8.00 | pass |
| light | status-progress | card | 4.5 | 9.63 | pass |
| light | status-progress | glass-strong (92%) | 4.5 | 9.56 | pass |
| light | status-progress-dot | card | 3 | 5.52 | pass |
| light | status-neutral | status-neutral-soft (chip) | 4.5 | 6.86 | pass |
| light | status-neutral | card | 4.5 | 8.05 | pass |
| light | status-neutral | glass-strong (92%) | 4.5 | 7.99 | pass |
| light | status-neutral-dot | card | 3 | 3.86 | pass |
| light | avatar-1-foreground | avatar-1 | 4.5 | 9.55 | pass |
| light | avatar-2-foreground | avatar-2 | 4.5 | 9.49 | pass |
| light | avatar-3-foreground | avatar-3 | 4.5 | 13.61 | pass |
| light | ring | card | 3 | 7.27 | pass |
| light | ring | canvas | 3 | 6.66 | pass |
| light | secondary-strong | canvas | 3 | 5.63 | pass |
| light | primary | card | 3 | 7.27 | pass |
| light | primary | canvas | 3 | 6.66 | pass |
| light | ink | canvas | 3 | 12.46 | pass |
| light | chart-1 | card | 3 | 6.05 | pass |
| light | chart-2 | card | 3 | 3.03 | pass |
| light | chart-3 | card | 3 | 3.16 | pass |
| light | chart-4 | card | 3 | 4.95 | pass |
| light | chart-5 | card | 3 | 3.30 | pass |
| light | chart-muted | card | 3 | 3.06 | pass |
| light | secondary-strong | card | 3 | 6.15 | pass |
| light | status-neutral-dot | card | 3 | 3.86 | pass |
| light | foreground (dark) | smoke panel | 4.5 | 11.79 | pass |
| light | ink-muted (dark) | smoke panel | 4.5 | 6.46 | pass |
| light | status-late (dark) | smoke panel | 4.5 | 7.40 | pass |
| light | primary (dark) | smoke panel | 3 | 4.44 | pass |
| light | foreground (light) | smoke-active row | 4.5 | 14.42 | pass |
| light | ink-muted (light) | smoke-active row | 4.5 | 6.87 | pass |
| dark | foreground | card | 4.5 | 14.95 | pass |
| dark | ink-muted | card | 4.5 | 8.19 | pass |
| dark | foreground | canvas | 4.5 | 16.67 | pass |
| dark | ink-muted | canvas | 4.5 | 9.13 | pass |
| dark | foreground | glass (72%) | 4.5 | 15.43 | pass |
| dark | ink-muted | glass (72%) | 4.5 | 8.45 | pass |
| dark | foreground | glass-strong (92%) | 4.5 | 15.12 | pass |
| dark | ink-muted | glass-strong (92%) | 4.5 | 8.28 | pass |
| dark | foreground | popover | 4.5 | 15.08 | pass |
| dark | ink-muted | popover | 4.5 | 8.26 | pass |
| dark | foreground | muted | 4.5 | 13.14 | pass |
| dark | ink-muted | muted | 4.5 | 7.20 | pass |
| dark | foreground | row-bg | 4.5 | 14.60 | pass |
| dark | ink-muted | row-bg | 4.5 | 8.00 | pass |
| dark | foreground | row-hover | 4.5 | 13.04 | pass |
| dark | ink-muted | row-hover | 4.5 | 7.14 | pass |
| dark | foreground | row-selected | 4.5 | 11.38 | pass |
| dark | ink-muted | row-selected | 4.5 | 6.23 | pass |
| dark | foreground | accent-soft | 4.5 | 12.41 | pass |
| dark | ink-muted | accent-soft | 4.5 | 6.80 | pass |
| dark | ink-subtle | card | 4.5 | 6.65 | pass |
| dark | ink-subtle | glass-strong (92%) | 4.5 | 6.72 | pass |
| dark | ink-subtle | muted | 4.5 | 5.84 | pass |
| dark | ink-subtle | row-bg | 4.5 | 6.49 | pass |
| dark | accent-strong | card | 4.5 | 8.97 | pass |
| dark | accent-strong | glass-strong (92%) | 4.5 | 9.07 | pass |
| dark | accent-strong | accent-soft | 4.5 | 7.44 | pass |
| dark | accent-strong | row-selected | 4.5 | 6.82 | pass |
| dark | primary-foreground | primary-hi (gradient stop) | 4.5 | 6.99 | pass |
| dark | primary-foreground | primary-mid (gradient stop) | 4.5 | 5.97 | pass |
| dark | primary-foreground | primary-lo (gradient stop) | 4.5 | 4.94 | pass |
| dark | ink-foreground | ink (gradient stop) | 4.5 | 5.97 | pass |
| dark | ink-foreground | ink-hi (gradient stop) | 4.5 | 6.99 | pass |
| dark | ink-foreground | ink-lo (gradient stop) | 4.5 | 4.94 | pass |
| dark | secondary-foreground | secondary (gradient stop) | 4.5 | 8.57 | pass |
| dark | secondary-foreground | secondary-hi (gradient stop) | 4.5 | 9.74 | pass |
| dark | secondary-foreground | secondary-lo (gradient stop) | 4.5 | 7.58 | pass |
| dark | primary-foreground | primary hover stop 1 | 4.5 | 7.93 | pass |
| dark | primary-foreground | primary hover stop 2 | 4.5 | 5.49 | pass |
| dark | foreground | hover-wash on card | 4.5 | 13.23 | pass |
| dark | ink-muted | hover-wash on card | 4.5 | 7.25 | pass |
| dark | accent-strong | hover-wash on card | 4.5 | 7.94 | pass |
| dark | foreground | press-wash on card | 4.5 | 11.82 | pass |
| dark | ink-muted | press-wash on card | 4.5 | 6.47 | pass |
| dark | accent-strong | press-wash on card | 4.5 | 7.09 | pass |
| dark | foreground | primary-50 (featured tint) | 4.5 | 14.52 | pass |
| dark | ink-muted | primary-50 (featured tint) | 4.5 | 7.95 | pass |
| dark | accent-strong | primary-50 (featured tint) | 4.5 | 8.71 | pass |
| dark | ink-muted | secondary-soft | 4.5 | 7.21 | pass |
| dark | primary-foreground | primary-lo (button pressed) | 4.5 | 4.94 | pass |
| dark | accent-strong | row-hover | 4.5 | 7.82 | pass |
| dark | secondary-strong | canvas | 4.5 | 12.28 | pass |
| dark | secondary-strong | glass-strong (92%) | 4.5 | 11.14 | pass |
| dark | status-progress | row-selected | 4.5 | 7.12 | pass |
| dark | ring-outer | card | 3 | 17.34 | pass |
| dark | ring-outer | canvas | 3 | 19.33 | pass |
| dark | foreground | secondary-soft | 4.5 | 13.16 | pass |
| dark | secondary-strong | card | 4.5 | 11.02 | pass |
| dark | secondary-strong | secondary-soft | 4.5 | 9.70 | pass |
| dark | destructive-foreground | destructive (fill) | 4.5 | 8.62 | pass |
| dark | destructive | card | 4.5 | 8.55 | pass |
| dark | destructive | destructive-soft | 4.5 | 7.51 | pass |
| dark | sidebar-foreground | sidebar | 4.5 | 11.19 | pass |
| dark | status-late | status-late-soft (chip) | 4.5 | 8.24 | pass |
| dark | status-late | card | 4.5 | 9.38 | pass |
| dark | status-late | glass-strong (92%) | 4.5 | 9.49 | pass |
| dark | status-late-dot | card | 3 | 6.17 | pass |
| dark | status-risk | status-risk-soft (chip) | 4.5 | 8.97 | pass |
| dark | status-risk | card | 4.5 | 10.37 | pass |
| dark | status-risk | glass-strong (92%) | 4.5 | 10.49 | pass |
| dark | status-risk-dot | card | 3 | 7.08 | pass |
| dark | status-done | status-done-soft (chip) | 4.5 | 8.68 | pass |
| dark | status-done | card | 4.5 | 11.77 | pass |
| dark | status-done | glass-strong (92%) | 4.5 | 11.91 | pass |
| dark | status-done-dot | card | 3 | 9.15 | pass |
| dark | status-progress | status-progress-soft (chip) | 4.5 | 7.76 | pass |
| dark | status-progress | card | 4.5 | 9.35 | pass |
| dark | status-progress | glass-strong (92%) | 4.5 | 9.46 | pass |
| dark | status-progress-dot | card | 3 | 5.63 | pass |
| dark | status-neutral | status-neutral-soft (chip) | 4.5 | 7.83 | pass |
| dark | status-neutral | card | 4.5 | 9.53 | pass |
| dark | status-neutral | glass-strong (92%) | 4.5 | 9.63 | pass |
| dark | status-neutral-dot | card | 3 | 5.03 | pass |
| dark | avatar-1-foreground | avatar-1 | 4.5 | 9.85 | pass |
| dark | avatar-2-foreground | avatar-2 | 4.5 | 8.61 | pass |
| dark | avatar-3-foreground | avatar-3 | 4.5 | 11.41 | pass |
| dark | ring | card | 3 | 7.67 | pass |
| dark | ring | canvas | 3 | 8.55 | pass |
| dark | secondary-strong | canvas | 3 | 12.28 | pass |
| dark | primary | card | 3 | 5.63 | pass |
| dark | primary | canvas | 3 | 6.28 | pass |
| dark | ink | canvas | 3 | 6.28 | pass |
| dark | chart-1 | card | 3 | 5.01 | pass |
| dark | chart-2 | card | 3 | 5.87 | pass |
| dark | chart-3 | card | 3 | 5.70 | pass |
| dark | chart-4 | card | 3 | 5.23 | pass |
| dark | chart-5 | card | 3 | 6.40 | pass |
| dark | chart-muted | card | 3 | 3.54 | pass |
| dark | secondary-strong | card | 3 | 11.02 | pass |
| dark | status-neutral-dot | card | 3 | 5.03 | pass |
| dark | foreground (dark) | smoke panel | 4.5 | 14.00 | pass |
| dark | ink-muted (dark) | smoke panel | 4.5 | 7.67 | pass |
| dark | status-late (dark) | smoke panel | 4.5 | 8.78 | pass |
| dark | primary (dark) | smoke panel | 3 | 5.27 | pass |
| dark | foreground (light) | smoke-active row | 4.5 | 14.42 | pass |
| dark | ink-muted (light) | smoke-active row | 4.5 | 6.87 | pass |
