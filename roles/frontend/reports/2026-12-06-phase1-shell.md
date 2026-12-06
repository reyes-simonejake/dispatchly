# frontend: Phase 1 app shell and mock API
**Status:** done (visual direction provisional on the accent colour; see Risks)

**Skills used (in order, each invoked with the Skill tool):**

| # | Skill | Invoked | What it changed |
|---|---|---|---|
| 1 | `ui-ux-pro-max` | yes | UX searches (status without colour, touch targets, empty states). Every status pill keeps icon + word; touch targets raised from 36px to 40px with 8px gaps; every empty state now has a real next action (a link to where the work starts). |
| 2 | `frontend-design` | yes | Spent the accent in one place per screen: on the crew Today view only the next actionable job gets the accent button, the rest are quiet grey. Replaced filler copy ("Here's how your business is doing") with a specific line ("2 leads are waiting past the first-reply time"). |
| 3 | `tailwind-v4-shadcn` | yes (loaded at scaffold, re-run in order) | 4-step token architecture (`:root`/`.dark` at root, `@theme inline`), no `tailwind.config`. Themed every primitive off shadcn defaults: inputs/selects filled and borderless at 40px, popover/menu/dialog shadows swapped for one `shadow-pop` token with no hairline rings, dialog and palette at 22px radius, outline buttons as white pills, `destructive` variant changed to ink, unused default components (card, alert, badge) deleted. |
| 4 | `react-patterns` + `tanstack-query-best-practices` | yes | Optimistic job status change with rollback (`onMutate`/context/`onSettled` invalidate); `AbortSignal` threaded from `queryFn` to `fetch`; `select` in reference-name cells so a cell re-renders only when its name changes; hierarchical key factory `[personaId, entity, filters]`; no-retry on 401/403. Effects only for external sync (theme class, beforeunload, keyboard). |
| 5 | `dataviz` | yes | Phase 1 has stat tiles only (no plots). Applied the stat-tile contract: sentence-case label, auto-compact value (£12.9K above £10,000), no invented deltas ("plot the data you have"). Brief overrides the skill on weight (36 regular) and on status hues (three-colour rule). |
| 6 | Playwright | yes, **via the `playwright` npm package, not the Playwright MCP** (MCP not connected in this session) | Found and fixed: nested `<main>` landmarks (SidebarInset rendered `<main>`); next-themes injecting a `<script>` that React 19.3 warns about (replaced with own provider + no-flash script); MSW warning on document requests (`onUnhandledFrame: "bypass"`); fixture job times generated in UTC so a crew member saw 22:00 jobs (now local hours); blurred dialog scrim (glass, banned). |
| 7 | `impeccable` (audit) | yes | Detector: 0 findings. Manual audit scores: a11y 3/4, performance 3/4, theming 4/4, responsive 3/4. Fixed: global `0.01ms` reduced-motion kill replaced with an intentional variant (keep fades, drop movement/zoom); themed browser surfaces (selection, caret, scrollbar, underline offset, focus outline). |
| 8 | `web-design-guidelines` | yes | Added `theme-color` metas, `touch-action: manipulation`, `scroll-padding-top` for the sticky bar, non-breaking `⌘ K`, `translate="no"` on the wordmark, unsaved-changes warning on Settings, submit no longer disabled before a request, calendar day kept in the URL (`?day=`). Not applied: Title Case (brief and `frontend-design` both mandate sentence case). |
| 9 | `typescript-react-reviewer` | yes | No critical findings (no index keys on dynamic lists, no state mutation, no conditional hooks, all effects cleaned up). Fixed: `as Theme`/`as MockScenario` casts replaced with type guards; added a root `errorElement` so a shell crash shows a recoverable error; moved `Date.now()` out of render into a `RelativeTime` component on the shared clock. |

**MCPs used:** none were available. The shadcn MCP, Playwright MCP and Context7 MCP were not connected in this session. Substitutes: `shadcn` CLI (`init`, `add`) for components; the `playwright` npm package (Chromium installed into the session scratchpad, not the repo) for browser checks; API shapes for React Router 8, MSW 3, TanStack Table 9 and @hookform/resolvers 7 read from the installed type definitions and TanStack Table's bundled skill docs instead of Context7.

**Design input:** `roles/frontend/DESIGN-DIRECTION.md` (copied into this worktree), written from the user's 8 reference shots. I also looked at the 8 images in the main worktree (not copied: one shows a real company's brand). The `dispatchly-inspo/` folders were all empty and were not used.

Applied from DESIGN-DIRECTION.md:
- **Colour rule: three colours.** Ink, paper, accent `#FF5B1F` only. Removed every green/amber/red token. Status: solid accent = act now (overdue, SLA breached), accent outline = at risk (SLA ≤ 15 min, unpaid), ink outline = normal (scheduled, in progress, new), grey fill + check = done/paid/booked, solid ink = selected/active (nav pill, crew tab, in-progress card ring). Error and permission states use ink/accent, never red. Destructive button variant is ink.
- **Tokens** from the table (canvas, surface, surface-muted, ink, ink-muted, line, accent, accent-soft) in light and dark, plus `accent-strong #C43D0A` for accent text.
- **Radius** 22px cards, 12px inputs/buttons, pills for nav, filters, status and the crew tab bar. **Elevation** none on cards; one `shadow-pop` for popovers/menus/dialogs.
- **Type** Geist, H1 28 medium, KPI 36 regular with tabular figures, units at 60% muted, body 14, labels 12 medium. Two weights only (400/500).
- **App shell** slim icon rail with tooltips (collapsible to labels), black pill for the active section, top bar with ⌘K search pill and theme button, greeting header on the dashboard with scope/period pills.
- **Anti-slop rules** no gradients/glass (removed the blurred scrim), Lucide only at 1.5 stroke, no emoji, empty states say why and give a next action, messy fictional data (uneven name lengths, a 30-character hyphenated name, missing emails, irregular times and amounts), 40px touch targets.
- **Quality checklist** tables collapse to cards below `md`, long names truncate, every screen has loading/empty/error/permission-denied, ⌘K reaches every screen the role can use.

Not yet applied (belongs to later phases): list → detail lead inbox, Gantt calendar, kanban job board, charts, needs-attention list, delta chips, avatars on assignments.

**Contrast (measured, WCAG 2.x):**

| Pair | Light | Dark |
|---|---|---|
| ink on canvas | 17.00 | 17.92 |
| ink-muted on white / surface | 6.41 | 6.99 |
| ink-muted on canvas | 5.77 | 7.56 |
| ink-muted on surface-muted | 5.42 | 6.36 |
| ink text on accent fill | 6.09 | 6.62 |
| accent text (`#C43D0A` light, `#FF6A33` dark) on surface | 5.23 | 6.33 |
| accent text on canvas | 4.70 | 6.85 |
| accent text on accent-soft | 4.61 | 4.91 |
| white on accent (not used anywhere) | 3.10 | n/a |
| accent `#FF5B1F` as text (not used anywhere) | 2.79 | n/a |

**Files changed:**
- `apps/web/**` (new): Vite + React 19 + TS scaffold, `components.json`, `index.html`, `public/mockServiceWorker.js`, `src/index.css` (tokens), `src/api/*` (typed `api.*`, client, query factory, view types, form schema), `src/mocks/*` (MSW handlers, fixtures, localStorage db), `src/lib/*` (nav/role access, session, theme, format, shared clock), `src/components/shell/*`, `src/components/states/states.tsx`, `src/components/{data-table,data-table-columns,status-badge,ref-names,relative-time,link-button,page-header}.tsx`, `src/components/ui/*` (shadcn, themed), `src/routes/*` (dashboard, today, leads, calendar, jobs, customers, invoices, staff, settings, not-found), `src/app/*` (providers, router, route elements), `README.md`.
- `pnpm-lock.yaml`
- `roles/frontend/DESIGN-DIRECTION.md` (copied from the main worktree, unchanged)
- `roles/frontend/reports/2026-12-06-phase1-shell.md` and `roles/frontend/reports/screenshots/2026-12-06-phase1-shell/*.png`

**What was built:**
- Shell: icon rail sidebar (collapsible, `⌘B`), top bar with breadcrumbs (city scope › screen), ⌘K / Ctrl+K command palette (go to, view as, theme, mock scenario), light/dark/system theme, skip link, crew bottom tab bar on phones.
- Role switcher (sidebar footer and ⌘K): Admin (all cities), City manager Ashmoor, City manager Wrenfield, Staff, Subcontractor. Nav, labels ("My jobs", "My schedule") and home screen change per role. Admin/manager → Dashboard; staff/subcontractor → phone-first Today view with Start/Finish job (persisted).
- Mock API (MSW, persisted to localStorage, reseeded daily, "Reset demo data"): scoping enforced server-side in the mock (manager sees only own city, crew only own jobs, subcontractor never receives `priceMinor`, 403 for disallowed endpoints). Swappable via `VITE_API_URL` / `VITE_USE_MOCKS=false`.
- Stub routes with loading, empty, error and permission-denied states, all reachable via the mock scenario switch and by deep-linking a forbidden route.
- Settings form: React Hook Form + Zod, inline field errors, unsaved-changes warning.

**Verified:**
- `pnpm install` OK. `pnpm --filter @dispatchly/web typecheck` clean. `build` OK (main chunk 596 kB / 187 kB gzip; screens lazy-loaded). `lint` (oxlint): 0 errors, 7 warnings (4 in shadcn-generated files, 3 for the standard provider+hook export pattern and one documented effect).
- Playwright (Chromium, headless) against `pnpm dev`:
  - Each role lands on its home: admin and manager `/dashboard`, staff and subcontractor `/today`; nav lists match the access map.
  - Permission-denied renders for subcontractor → `/leads` and manager → `/settings`.
  - Empty and error scenarios on Leads, loading (slow scenario) on Customers.
  - Dark mode on dashboard, leads, today.
  - 375px wide: no horizontal overflow on Today, Jobs, Leads, Dashboard (tables become cards).
  - Keyboard: Ctrl+K opens the palette, typing "customers" + Enter navigates; first Tab focuses "Skip to content".
  - Start job persists across reload (localStorage).
  - Subcontractor Jobs page contains no £ amounts.
  - Console: only the intentional 500 from the error scenario.
- Screenshots: `roles/frontend/reports/screenshots/2026-12-06-phase1-shell/` (light, dark, 375px, palette, states).

**Contract changes:** none (did not edit `packages/shared`).

**Needs from other roles:**
- **backend:** the contract has enums only. Please add Zod schemas + types to `packages/shared` for the entity shapes the web app uses today as web-local types in `apps/web/src/api/types.ts`: `City`, `Service`, `Lead` (with `slaDueAt`, `assigneeId`, `source`), `Customer`, `Job` (with `priceMinor` optional for subcontractors), `Invoice` + `InvoiceStatus` enum (`DRAFT | SENT | PAID | OVERDUE`), `StaffMember` (kind), `DashboardSummary`, `CompanySettings` and its update input (`apps/web/src/api/schemas.ts`), and a current-user/session shape. Endpoints the web app calls (paths in `apps/web/src/api/index.ts`): `GET /api/reference`, `/api/dashboard`, `/api/leads`, `/api/customers`, `/api/staff`, `/api/invoices`, `/api/jobs?from&to`, `PATCH /api/jobs/:id/status`, `GET|PUT /api/settings`. Errors as `{ status, title }` (problem-details style). Please confirm or correct these before Phase 2 so the mock matches.
- **qa:** smoke flows to cover: each persona's landing route and nav list; permission-denied on deep links; mock scenarios (empty/error/slow) via localStorage key `dispatchly.mock-scenario`; Start/Finish job persistence; subcontractor sees no prices; ⌘K navigation; 375px no-overflow.
- **security:** the demo persona travels as an `x-demo-persona` header that only the MSW mock reads. The real API must ignore it and use real auth. No tokens are stored yet; the token storage plan is still open.

**Risks / open questions:**
- **Accent is provisional** (`#FF5B1F` signal orange) until the user confirms; changing it is a token edit plus re-measuring the accent-text shade.
- Fixtures use invented cities (Ashmoor, Wrenfield, Kestrel Bay, Corvale) as instructed, while SPEC §7's demo story names real cities. The real seed (db role) decides; currency shown as GBP pending SPEC §10.
- Main bundle 596 kB (React, Radix, Router, Query); split vendor chunks in Phase 6 if needed.
- Library versions are newer than common docs (React Router 8, MSW 3, TanStack Table 9, Vite 8, shadcn 4); APIs were checked against installed types, not Context7.
- Desktop rail items are 36px (rail width), 40px in the mobile sheet. Status pills are not interactive.
- Phase 1 has no pagination or virtualisation; lists over 50 rows need it from Phase 2 (`web-design-guidelines`).
