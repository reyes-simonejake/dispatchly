# e2e

Owner: **qa**. Playwright tests that run the web app against its in-browser mock API (MSW). No database or API server is needed yet.

```bash
pnpm install
pnpm --filter @dispatchly/e2e browsers:install   # Chromium, into Playwright's default cache (once)
pnpm e2e                                          # root: turbo runs the e2e task
pnpm --filter @dispatchly/e2e e2e                 # same, without turbo
pnpm --filter @dispatchly/e2e e2e -- tests/smoke.spec.ts --headed
```

- Playwright starts the web app itself on port **5199** (`E2E_PORT` to change) and reuses a running one outside CI.
- `BASE_URL=https://... pnpm e2e` skips the local server and tests that URL (CI preview).
- Time is frozen to 2026-12-07 11:30 Asia/Manila in every test (`fixtures/test.ts`), because the mock moves jobs with the real clock.

## Layout
```
playwright.config.ts   Chromium, webServer, list reporter locally, html on CI, trace on first retry
fixtures/personas.ts   the five demo personas, their expected nav and denied routes, localStorage seeding
fixtures/test.ts       `test` with `persona`, `scenario` and `theme` options: test.use({ persona: "staff" })
tests/smoke.spec.ts    each persona lands on the right home screen with the right nav
tests/access.spec.ts   permission-denied deep links, no pricing for partner teams, city scoping
tests/flows.spec.ts    mock scenarios, command palette, Today hold-to-finish, jobs board, 375px, skip link
tests/a11y.spec.ts     axe on Dashboard, Inquiries, Invoices and Today, light and dark
```

A test that exposes a real bug is marked `test.fail` (it passes while the bug exists and turns red the day it is fixed) with the reason and a handoff in `handoffs/`. Open: D1 to D4 in `handoffs/2026-12-10-qa-to-frontend-visual-defects.md`. Run with a free port: `E2E_PORT=5391 VITE_USE_MOCKS=true pnpm e2e`.
