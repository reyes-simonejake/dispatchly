# Restore the original inspo palette (2026-12-10)

**Decision (user, final):** every new palette was rejected (Lagoon + Apricot #28, Aqua + Coral #35, Sapphire + Champagne #37). The original ink / white / lime #C8F031 (dark #D4F55C) look with the cool #EDF0F5 canvas wash, frosted glass and smoked ink glass is back. Lime is a fill only, always with ink text.

## What changed
- `git revert` of the three palette commits of PR #28 (cef0df2, 88c914f, 6c9374f). It applied with no conflicts, so everything merged since stays: empty states and overflow fixes (#27), visual defects (#31), data modes, `LinkButton` outline default, jobs board and Today fixes. Checked: no teal, apricot, coral, sapphire or champagne remains in `apps/web/src`, and the only hex in a component is the existing ink hatch stripe in the revenue chart.
- The revert also removed the contrast checker. It is restored as `apps/web/scripts/contrast.mjs` (`pnpm --filter @dispatchly/web contrast`), rewritten for the original token set (no status-* or destructive-soft tokens exist in the lime system). 68 pairs, light and dark, glass composited over the worst canvas point, smoked panel included.
- One AA fix by shade, not concept: `--muted-foreground` light `#586070` to `#4F5766`. Muted text placed straight on the darkest wash point measured 4.34:1; now above 4.5:1. Glass and card pairings only got stronger.
- `DESIGN-DIRECTION.md`: colour rule section rewritten as the current Round 2 rule (ink, paper/glass, lime; no orange or teal), with a note that three palettes were tried and rejected on 2026-12-10 and must not be re-proposed. The Round 1 warm token table is marked superseded.

## Skills used
`impeccable` and `ui-ux-pro-max` framed the compare against the pre-#28 look (no new design decisions needed); `tailwind-v4-shadcn` for the token check in `index.css`; `web-design-guidelines` for the contrast pass; `react-patterns`, `tanstack-query-best-practices`, `frontend-design`, `dataviz` and `typescript-react-reviewer` found nothing to change because no component code was touched beyond the revert.

## Verification
- typecheck, lint (warnings unchanged), unit tests 17/17, `vite build`: pass. `dist` contains no mock worker or msw (SEC-09).
- `pnpm e2e` (E2E_PORT=5471): 129 pass including all axe checks. 3 fail with "Expected to fail, but passed": stale `test.fail` markers in `e2e/tests/data-modes.spec.ts` (lines 143, 183, 202) for defects fixed in #31. QA's PR #36 removes them. This is the only failure.
- Playwright MCP, Dashboard, Inquiries, Jobs board, Invoices, Today, Calendar, light and dark, 1440 and 390; empty states (Dashboard, Inquiries, Jobs, Invoices) in the same matrix. Lime chips, lime Paid/Unpaid chart stripes, smoked Invoices panel, glass cards and the empty-state art tile with a lime dot all match the original. Screenshots: `roles/frontend/reports/screenshots/restore-inspo/` (40 files).

## Not done / notes
- PRs #35 and #37 untouched (user will close them). No e2e changes needed for colour.
- Lime-on-ink pairs and the lime chart series are marks that always sit beside ink or a label; the checker documents this and does not score lime on white (1.3:1) because it is never used that way.
