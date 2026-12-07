# backend → qa
**Task:** take over and extend the API test suites; run the RLS integration test in CI.
**Why:** Phase 0 exit needs "RLS test proves cross-city reads fail"; it exists and needs to run on a real Postgres.
**Exact change needed / how to run:**
- Unit (no Docker): `pnpm --filter @dispatchly/shared test`, `pnpm --filter @dispatchly/api test` (Vitest 5 + unplugin-swc). HTTP tests boot the real `AppModule` with a fake Prisma (`apps/api/test/unit/fake-prisma.ts`).
- Integration: `pnpm services:up && pnpm --filter @dispatchly/db migrate:deploy && DATABASE_URL=... pnpm --filter @dispatchly/api test:integration`. Config: `apps/api/vitest.integration.config.ts`, files `test/integration/*.int.test.ts`, serial.
- **RLS test hook:** use `DbContextService.run(context, tx => ...)` (or `runAsSystem(companyId, ...)`). It does `SET LOCAL ROLE dispatchly_app` + the four `set_config` calls, so a superuser `DATABASE_URL` (compose, CI) still gets RLS. Build contexts with `contextFromPrincipal(...)` or plain `{ companyId, userId, role, cityIds }`. Fixtures are written with an owner `PrismaClient` (bypasses RLS) under a dedicated fixture company and deleted afterwards. Don't write audit rows outside a rolled-back transaction (append-only even for the owner).
- Verified on PGlite: 11/11 pass; with `SET LOCAL ROLE` removed, 5 isolation tests fail (the test cannot pass for the wrong reason).
**Cases to add (Phase 2):** a subcontractor UPDATE of a non-allowed job field must be rejected by the API (`CrewJobUpdateInput` is strict); JOB DONE with an open checklist → 409 `job_checklist_incomplete`; PAID without payment → 409 `job_payment_missing`; bad invoice totals → 422 `invoices_total_matches`; expired token → 401 `token_expired`; token with `role: SYSTEM` → 401; `@CityScoped` with an array-valued cityId → 403.
**Acceptance:** CI `integration` job green on the RLS suite; any new failing test filed back to backend.
**Link:** roles/backend/reports/2026-12-07-phase0-api.md
