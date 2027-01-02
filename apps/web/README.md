# apps/web

Owner: **frontend**. React 19 + TypeScript + Vite 8 + Tailwind v4 + shadcn/ui (radix base) + TanStack Query/Table + React Hook Form + Zod + React Router.

```bash
pnpm --filter @dispatchly/web dev        # http://localhost:5173 (MSW mock API on in dev when VITE_API_URL is unset)
pnpm --filter @dispatchly/web typecheck
pnpm --filter @dispatchly/web build
pnpm --filter @dispatchly/web test
```

## Layout
```
src/api/          typed api.* module, fetch client, query-key factory, web-local view types
src/mocks/        MSW handlers + fictional fixtures, persisted to localStorage (dispatchly.mock-db.v5-crm)
src/lib/          nav + role access map, demo session, theme, formatting, shared clock
src/components/   shell (sidebar, top bar, ⌘K, breadcrumbs, role switcher), states, table, status pills
src/routes/       one lazily loaded screen per route
```

## Mock API
- Runs in the browser through MSW. It acts as the persona chosen in the role switcher
  (`x-demo-persona` header) and enforces role and city scoping itself, like the real API must.
- **Mock scenario** (role switcher or ⌘K): live data, empty, server error, slow network. Use it to
  see every screen's loading, empty and error states.

### The mock flag (`VITE_USE_MOCKS`)
One flag decides whether the mock layer, `public/mockServiceWorker.js` and the demo request headers
(`x-demo-persona`, `x-mock-scenario`) exist. It is opt-in: a production build never has them unless asked.

| `VITE_USE_MOCKS` | `vite dev` | `vite build` |
|---|---|---|
| unset | on if `VITE_API_URL` is also unset, otherwise off | off |
| `true` | on | on (a demo build) |
| `false` | off | off |

- Off: no MSW code in the bundle, `dist/mockServiceWorker.js` is removed, and the demo headers are never sent.
  The real API ignores them anyway, and its CORS policy does not allow them.
- `VITE_USE_MOCKS=true` together with a `VITE_API_URL` fails the build and the dev server on purpose.
- Resolved once in `vite.config.ts` into the build constant `__USE_MOCKS__`.
- Check a production build: `pnpm --filter @dispatchly/web build`, then
  `grep -l "setupWorker\|x-demo-persona" apps/web/dist/assets/*.js` finds nothing and `apps/web/dist/mockServiceWorker.js` does not exist.
- Switching to the real API: set `VITE_API_URL` and leave `VITE_USE_MOCKS` unset or `false`.

## Real API mode
- Connected today: sign-in, the public booking form (`/book`), Inquiries and Customers. Other screens say
  "Not connected yet" (their endpoints do not exist).
- Tokens (access and refresh) are held in memory only, so a reload means signing in again. Nothing from the
  server goes into `localStorage` or `sessionStorage`.
- The API must list the web origin in its CORS allow list.
- `/book` has no public catalogue endpoint to read, so a build is configured with:

```
VITE_WIDGET_KEY=wk_...                         # the widget key of the company (public by design)
VITE_WIDGET_CITIES="Santa Aurelia=<uuid>,..."  # name=id pairs
VITE_WIDGET_SERVICES="Deep clean=<uuid>,..."
```

Without them `/book` says online booking is not set up yet.

## Demo mode
The screens use the same contract (`packages/shared`) in both modes. In the demo, `src/mocks/contract.ts`
answers it under `/api/v1`, and `src/mocks/routing.ts` stands in for the routing engine. The reply-time
timer runs for inquiries sent through `/book`, or on demand with "Practice: skip to the end of the reply time".

A first visit opens `/start` (demo builds only): a guided story, or one click to be the owner, a city manager, a
cleaner or a customer. The steps are in `src/lib/demo-story.ts`; the strip that shows them is `shell/story-bar.tsx`.

## Design
Rules: `roles/frontend/DESIGN-DIRECTION.md`. Three colours only (ink, paper, one accent), tokens in `src/index.css`.
