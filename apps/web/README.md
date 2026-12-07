# apps/web

Owner: **frontend**. React 19 + TypeScript + Vite 8 + Tailwind v4 + shadcn/ui (radix base) + TanStack Query/Table + React Hook Form + Zod + React Router.

```bash
pnpm --filter @dispatchly/web dev        # http://localhost:5173 (MSW mock API on by default)
pnpm --filter @dispatchly/web typecheck
pnpm --filter @dispatchly/web build
```

## Layout
```
src/api/          typed api.* module, fetch client, query-key factory, web-local view types
src/mocks/        MSW handlers + fictional fixtures, persisted to localStorage (dispatchly.mock-db.v2)
src/lib/          nav + role access map, demo session, theme, formatting, shared clock
src/components/   shell (sidebar, top bar, ⌘K, breadcrumbs, role switcher), states, table, status pills
src/routes/       one lazily loaded screen per route
```

## Mock API
- Runs in the browser through MSW. It acts as the persona chosen in the role switcher
  (`x-demo-persona` header) and enforces role and city scoping itself, like the real API must.
- **Mock scenario** (role switcher or ⌘K): live data, empty, server error, slow network. Use it to
  see every screen's loading, empty and error states.
- Switching to the real API: set `VITE_API_URL` and `VITE_USE_MOCKS=false`, then replace the demo
  persona header with real auth in `src/api/client.ts`. Screens do not change.

## Design
Rules: `roles/frontend/DESIGN-DIRECTION.md`. Three colours only (ink, paper, one accent), tokens in `src/index.css`.
