# Frontend report: QA and security fixes (2026-12-07)

Branch `web/qa-and-security-fixes`. Scope: `apps/web/**` plus this report and one handoff. No visual, copy or palette change.

## 1. Job started early snapped back (mock)
- **Before:** `advanceLive` set every `IN_PROGRESS` job with a future start back to `SCHEDULED` on each request, so a user start or a board move was undone on the next refetch.
- **After:** that branch is gone from `src/mocks/live.ts`. The seed quirk it covered (plan says "in progress" for 09:00 and 11:00 jobs, but the seed may run before then) is now repaired once in `createSeed` (`src/mocks/fixtures.ts`). The live layer still starts jobs at their start time and finishes them at their end time.
- **Proof:** QA tests "starting a job persists across a reload" and "a job moved to Cleaning now stays there after a reload" pass with `.fixme` removed (see Verification).

## 2. Accessibility
- **aria-required-attr:** `data-table.tsx`. Each resize separator now always has `aria-valuenow` (set width, else the measured header width via a ResizeObserver, else 160), `aria-valuemin` 72 and `aria-valuemax` 640. Resizing is clamped to the same range. Keyboard resize with the arrow keys is unchanged.
- **label-content-name-mismatch:**
  - Avatar initials and the "9+" badge are now drawn with CSS (`::after { content: attr(data-initials) }`), so they are not text in the page. This fixed the account menu initials, the bell badge and the "Looked after by" buttons without touching their labels (voice control says the name or "Updates", which is what is read).
  - Account menu label is `Signed in as <name> <title>. Open your menu`, so it now contains the visible name and title. A space between the two spans keeps the visible text contiguous. The `Signed in as <name>` prefix is kept because QA's smoke tests match on it.
- **definition-list / dlitem:** `routes/dashboard.tsx` `KpiTile`. Each tile is a `div` holding exactly one `dt` (icon, label, info tip) and one `dd` (the link, value, context, change chip). Looks identical.
- **Proof:** all 8 strict axe tests pass (light and dark, Dashboard, Inquiries, Invoices, Today) with `.fixme` removed and no rule ignored.

## 3. SEC-09 mock layer and demo headers
- **Before:** mocks started unless `VITE_USE_MOCKS=false`; `x-demo-persona` was always sent; `mockServiceWorker.js` always shipped.
- **After:** opt-in, resolved once in `vite.config.ts` into the build constant `__USE_MOCKS__` (so unused code is removed from the bundle).
  - unset: on in `vite dev` when `VITE_API_URL` is unset, off in every build.
  - `true`: on. `false`: off.
  - `true` with a `VITE_API_URL`: fails loudly.
  - Off builds delete `dist/mockServiceWorker.js` (plugin in `vite.config.ts`).
  - Persona and scenario headers are sent only when `__USE_MOCKS__`.
  - Documented in `apps/web/README.md`.
- **Proof (real output):**
  - `pnpm build` (no flag): `dist/mockServiceWorker.js` does not exist; `grep -l "setupWorker\|x-demo-persona" dist/assets/*.js` finds nothing (exit 1).
  - `VITE_USE_MOCKS=true pnpm exec vite build`: worker script and `x-demo-persona` present.
  - `VITE_USE_MOCKS=true VITE_API_URL=https://api.example.test`: `Error: VITE_USE_MOCKS=true cannot be combined with VITE_API_URL ...`.
- **Not done (not in my brief):** the persistent "Demo data" badge security suggested. Say if you want it.

## 4. SEC-12 CSV formula guard
- `src/lib/csv.ts`: new exported `csvCell`; the guard is `/^\s*[=+\-@\t\r]/` (covers `=`, `+`, `-`, `@`, TAB, CR and leading whitespace, including newline).
- Test: `src/lib/csv.test.ts` (Vitest, 11 cases). The web app already had a `test` script and a Vitest config, so no devops wiring is needed.
- Not done: moving the function to `packages/shared` (I do not own it). Backend should reuse the same regex for the server export.
- Known side effect, unchanged: negative numbers are prefixed too (`'-5`), because numbers are stringified first.

## Verification
- `pnpm --filter @dispatchly/web typecheck`: clean. `lint`: 0 errors (existing fast-refresh warnings only). `build`: ok. `test`: 11 passed.
- QA's Playwright suite, run from a copy of `e2e/` outside the repo with every `test.fixme` changed to `test`, against my dev server (`BASE_URL=http://localhost:5300`): **88 passed, 0 failed**. QA's own files were not touched.
- Not verified: manual screen reader or voice-control use; focus order; visual check in a browser (Playwright MCP not used, as instructed). The Vite dev server crashed once (a Node trap, not an app error) and was restarted.

## Skills
`react-patterns` (avoid setState in effects: the width measurement uses a ResizeObserver instead), `typescript-react-reviewer` (checked the diff for effect misuse, hook order, no `any`), `web-design-guidelines` (labels, ARIA ranges, definition list markup).
