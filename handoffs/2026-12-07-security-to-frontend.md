# security → frontend
**Task:** make the mock layer opt-in, stop sending demo headers to a real API, finish the CSV guard, and adopt the token storage plan.
**Why:** a build that forgets `VITE_USE_MOCKS=false` ships a persona switcher that looks like auth. The persona header is sent to the real API even with mocks off (confirmed by building both ways).
**Exact change needed:**
- **SEC-09 (Low)** `apps/web/src/main.tsx:10`, `src/api/client.ts:53-54`, `public/mockServiceWorker.js`:
  - start MSW only when `VITE_DEMO_MODE === "true"`, and fail loudly if demo mode is on with a real `VITE_API_URL`;
  - send `x-demo-persona`/`x-mock-scenario` only in demo mode;
  - ship `mockServiceWorker.js` only in demo builds;
  - show a persistent "Demo data" badge in demo mode.
- **SEC-12 (Low)** `src/lib/csv.ts:6`: change the regex to `/^[=+\-@\t\r]/`. Move the cell escaper to `@dispatchly/shared` (via backend) so the server export uses the same rule.
- **Token storage plan** (report section): access token in memory only, refresh in an HttpOnly cookie handled by the API. Once the real API is live, no server data goes in `localStorage`/`sessionStorage` (keep them for UI preferences only), and the query cache is not persisted.
- **SEC-15**: when a CSP is added, allow the inline theme script in `index.html` by sha256 hash.
**How to retest:** `vite build` without `VITE_DEMO_MODE=true`, then `grep -l "setupWorker\|x-demo-persona" dist/assets/*.js` finds nothing and `dist/mockServiceWorker.js` does not exist. Unit-test the CSV cell function with leading `\t=` and `\r=`.
**Acceptance:** both checks pass in CI, or with QA's test.
**Link:** roles/security/reports/2026-12-07-phase0-review.md
