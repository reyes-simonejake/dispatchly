# backend -> frontend
**Task:** crew screens for a hidden address (SEC-32). Contract is in `packages/shared/src/jobs.ts` (`CrewJobView`, `CrewJobSite`). Copy and behaviour: `handoffs/2026-12-15-db-to-frontend-sec32.md`.
**Contract:** every crew job (list and detail) has `address: {line1,line2,postcode,contactName,accessNotes,latitude,longitude} | null` and `site: { visible: boolean, opensAt: ISO, closesAt: ISO | null }`. Hidden is HTTP 200 with `address: null`, `site.visible: false`. `accessNotes: ""` is a real value; null means "not shown". `closesAt` null = job still open. Do not hardcode 24 or 48; derive from `opensAt`/`closesAt`.
**Needed now:** `pnpm --filter @dispatchly/web typecheck` fails until these are adapted: `src/components/crew/crew-job-card.tsx` (line 9) and `src/components/crew/crew-job-page.tsx` (lines 156-157) read `address` as non-null, and `src/mocks/phase3.ts` (line 113) lacks `site`. Mock mode: one job today visible, one job tomorrow `address: null` with `site.visible: false`.
**Also:** `GET /crew/jobs` now rejects `from` older than 7 days with 422 `invalid_range` (default window 7 days back).
**Link:** roles/backend/reports/2026-12-16-sec32-hidden-address.md
