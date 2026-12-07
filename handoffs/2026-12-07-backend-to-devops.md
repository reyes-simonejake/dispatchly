# backend → devops
**Task:** wire the API's environment, install allow-list and CI steps.
**Why:** the API refuses to boot without a valid environment, and CI's `integration` job now switches on (`apps/api` defines `test:integration`).
**Exact change needed:**
1. **`.env.example`** (keep your existing entries) add, with these safe placeholders:
   ```
   # Role assumed with SET LOCAL ROLE in every API transaction (RLS). Must be dispatchly_app or a role the login is a member of.
   DB_APP_ROLE=dispatchly_app
   DB_TX_TIMEOUT_MS=10000
   JWT_ISSUER=dispatchly-api
   JWT_AUDIENCE=dispatchly-web
   JWT_ACCESS_TTL_SECONDS=900
   # Swagger UI at /docs. Defaults to true outside production.
   OPENAPI_ENABLED=
   ```
   `JWT_ACCESS_SECRET` must be ≥ 32 random chars in production (the API refuses `change-me`). Locally `change-me` still boots. Hosted: `DATABASE_URL` should use the API login from the db handoff (`dispatchly_api`, member of `dispatchly_app`), not the owner.
2. **`pnpm-workspace.yaml`:** I added `allowBuilds` `'@swc/core': true` (Vitest needs SWC for Nest decorator metadata) and `'@scarf/scarf': false` (swagger-ui-dist telemetry). Without them `pnpm install` fails with `ERR_PNPM_IGNORED_BUILDS`. Please confirm or move it.
3. **turbo.json:** pass through `DATABASE_URL`, `DB_APP_ROLE` for `test:integration`; add `"test:integration": { "dependsOn": ["^build"], "cache": false }` if not present. `build` and `typecheck` of `@dispatchly/api` run `prisma generate` themselves (reading `prisma/schema.prisma`); add `prisma/schema.prisma` to their inputs if you scope inputs.
4. **CI integration job:** run `prisma migrate deploy` (`pnpm --filter @dispatchly/db migrate:deploy`) before `pnpm test:integration`. The root script `db:migrate:deploy` maps to a turbo task no package defines yet, so call the filter directly or ask db to add `db:migrate:deploy`. The CI login is a superuser, which is fine: the test switches to `dispatchly_app` with `SET LOCAL ROLE`.
5. **Deploy:** health check path `/health` (liveness) and `/health/ready` (readiness). Start command `node apps/api/dist/main.js` after `pnpm --filter @dispatchly/api build`.
**Acceptance:** fresh clone: `pnpm install` succeeds; CI `integration` job passes; deployed API answers `/health/ready` with 200.
**Link:** roles/backend/reports/2026-12-07-phase0-api.md
