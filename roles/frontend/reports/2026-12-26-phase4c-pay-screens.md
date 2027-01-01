# frontend: Phase 4c commission and staff pay screens

**Status:** done in demo mode. The real client is written but has not been run against a real API.
**Skills used (in order):** react-patterns, tailwind-v4-shadcn, tanstack-query-best-practices, typescript-react-reviewer, frontend-design, impeccable, ui-ux-pro-max, web-design-guidelines, dataviz

| Skill | What it changed |
|---|---|
| tanstack-query-best-practices | Keys under `[persona, "pay"]`; no optimistic money changes; infinite query for My pay |
| typescript-react-reviewer | Self-review: forms keyed per target, no effects for derived state, one `signed` helper moved out of a component file |
| frontend-design | The pay slip (tear-off line, lime bar under the payout), the half-month day ruler |
| impeccable | Kept the existing visual system; `detect --changed` returns `[]` |
| ui-ux-pro-max | Confirm dialog before approve, mark paid and remove; success messages |
| web-design-guidelines | Labels on icon buttons, inline field errors, tabular numbers, filter state in the URL |
| dataviz | One labelled bar (paid, to be paid, needs approval) in three colours |

**MCPs used:** none. context7, playwright and shadcn failed to connect. Existing shadcn components were reused; screenshots came from a script using the repo's Playwright.

**Files changed:** `apps/web` only: `routes/pay-*.tsx`, `routes/my-pay.tsx`, `components/pay/`, `api/phase4c.ts`, `mocks/{pay-engine,phase4c}.ts`, `lib/pay-words.ts`, plus small edits to the client, queries, router, navigation, rail, status labels, link button and job sheet.

**Verified:**

| Check | Result |
|---|---|
| `pnpm typecheck` (web) | pass |
| `pnpm lint` (web) | pass, exit 0; warnings only (`only-export-components` and similar) |
| `pnpm test` (web) | 161 of 161 passed, 20 files |
| `pnpm build` (web) | pass; the existing over-500 kB chunk warning |
| `pnpm contrast` | 68 pairs, 0 failing |
| `impeccable detect --changed` | `[]` |
| Demo end-to-end suite | 247 passed, 3 skipped, **6 failed**: all are the new nav items in QA's fixtures (see handoff to qa) |

Screens looked at in a browser at 1280px and 360px, light and dark, with empty, loading, error, refused and changed-total states. No screen reader pass, and the printed page was checked on screen only.

**Demo data note:** the first pay request fills demo pay history. It adds helpers to past jobs, one refund, and one crew change.

**Contract changes:** none. `JobPayout` is declared locally until the backend branch merges.

**Needs from other roles:**
- backend: `handoffs/2026-12-26-frontend-to-backend-phase4c-screens.md`.
- qa: `handoffs/2026-12-26-frontend-to-qa-phase4c-screens.md`. CI end-to-end stays red until the nav fixtures are updated.

**Risks / open questions:**
- Until the backend merges, these screens show an error state against the real API. Merge the backend first.
- The approve flow against the real API, including `pay_run_changed`, is untested.
- The rail now packs tighter on windows under 820px tall, so ten items fit.
