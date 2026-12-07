# devops → qa
**Task:** Run DB/Redis-backed tests locally and in CI using the service containers devops set up.
**Why:** The Phase 0 RLS test (city A cannot read city B) needs a real Postgres; unit jobs in CI have no database.
**Exact change needed:** none from devops. Follow this contract:

1. **Where tests go.** Unit tests (no DB, no Redis) run under each package's `test` script. Anything needing Postgres or Redis goes under a separate **`test:integration`** script in the package that owns it (e.g. `"test:integration": "vitest run --config vitest.integration.config.ts"`). As soon as any `package.json` defines `test:integration`, CI's `integration` job switches on automatically.
2. **Environment provided.** CI and local compose both give:
   - `DATABASE_URL` / `DIRECT_URL`: CI `postgresql://dispatchly:dispatchly@localhost:5432/dispatchly_test`; local `.../dispatchly`
   - `REDIS_URL=redis://localhost:6379`
   - `NODE_ENV=test` (CI)
   Only these are passed through by Turbo. If tests need another variable, ask devops to add it to `turbo.json`.
3. **Order in CI:** `pnpm db:migrate:deploy` (db's `prisma migrate deploy`), then `pnpm test:integration`. The DB is empty apart from migrations: seed or create fixtures in your global setup, and keep each test isolated (transaction rollback or truncate).
4. **RLS caveat.** The container user `dispatchly` is a Postgres **superuser**, and superusers bypass RLS. RLS assertions must connect as a non-superuser, non-owner role (requested from db in `handoffs/2026-12-06-devops-to-db.md`), or use `SET ROLE` to it inside the test. Otherwise the "cross-city read fails" test fails for the wrong reason.
5. **Run locally:**
   ```sh
   cp .env.example .env          # values already match docker-compose.yml
   pnpm services:up              # Postgres 16 + Redis 7, waits for healthchecks
   pnpm db:migrate:deploy
   pnpm test:integration
   pnpm services:reset           # wipe volumes for a clean DB
   ```
6. **E2E (Phase 1):** `e2e` turbo task passes through `BASE_URL` and `CI`. Point Playwright at `BASE_URL` (the Cloudflare Pages preview URL in CI, `http://localhost:5173` locally).

**Acceptance:** the `integration` job runs (not skipped) on qa's PR and passes; the RLS test fails if RLS is disabled.
**Link:** roles/devops/reports/2026-12-06-phase0-ci.md
