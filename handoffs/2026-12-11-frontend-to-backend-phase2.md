# frontend → backend

**Task:** the endpoints and changes the web app still needs after wiring Phase 2.
**Why:** the screens below work in the demo, and are hidden or degraded against the real API because nothing serves them.
**Requests, most useful first:**
1. `GET /reference` (signed in): cities, services and assignable people in the caller's scope. Today the web derives the names from `GET /leads?pageSize=100`, so a city, service or person with no recent inquiry is missing from filters and "Choose someone else".
2. Public widget catalogue, e.g. `GET /public/widgets/:widgetKey` returning the company's cities and services. Today `/book` needs `VITE_WIDGET_CITIES` / `VITE_WIDGET_SERVICES` ("Name=uuid" pairs) at build time.
3. Refresh token as an HttpOnly, SameSite cookie (security token plan). Tokens are memory-only today, so every reload signs the user out.
4. Add `Retry-After` to `Access-Control-Expose-Headers`, so the booking form can say how long to wait.
5. Lead status change (for example "didn't book"), reply message, and manual "Add inquiry".
6. Customer tags, notifications (including the manager's SLA breach notice), and a live push channel (the inbox polls every 10 s).
**Please confirm:** the web origin is in the API's CORS allow list for the deployed preview.
**Acceptance:** types and Zod schemas in `packages/shared`; frontend swaps them in.
