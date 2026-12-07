# apps/api

Owner: **backend**. NestJS 12 (ESM) + Prisma 6 + Zod 4 (contract in `packages/shared`).

## Run

```sh
cp .env.example .env                       # repo root; see "Environment" below for the API variables
pnpm services:up                           # Postgres + Redis (Docker)
pnpm --filter @dispatchly/db migrate:deploy
pnpm --filter @dispatchly/db seed
pnpm --filter @dispatchly/api dev          # builds, then watches; http://localhost:3000, docs at /docs
```

| Script | What |
|---|---|
| `build` | `prisma generate` (reads `../../prisma/schema.prisma`) then `tsc` to `dist/` |
| `dev` | build, then `tsc --watch` + `node --watch dist/main.js` (loads `../../.env` if present) |
| `start` | `node dist/main.js` |
| `typecheck` / `lint` | `tsc --noEmit` / `oxlint` |
| `test` | unit + HTTP tests (Vitest + SWC). No Postgres, Redis or Docker needed |
| `test:integration` | RLS tests against a migrated Postgres at `DATABASE_URL` (`test/integration/*.int.test.ts`) |

## Endpoints (Phase 0)

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/health` | public | `HealthResponse` (liveness; never touches the DB) |
| GET | `/health/ready` | public | `ReadinessResponse`; 503 when the DB (as the app role) does not answer |
| GET | `/me` | bearer | `Session` |
| GET | `/docs`, `/docs/openapi.json` | public | Swagger UI / OpenAPI 3.0 (off in production unless `OPENAPI_ENABLED=true`) |

Every error is `application/problem+json` (`ProblemDetails` in `packages/shared`).

## Request pipeline

`JwtAuthGuard` (global, deny by default, `@Public()` opts out) → `AccessGuard` (`@Roles`, `@CityScoped`) →
`TenantTransactionInterceptor` (one transaction per authenticated request: `SET LOCAL ROLE dispatchly_app`, then
`set_config('app.company_id'|'app.user_id'|'app.role'|'app.city_ids', …, true)` from the verified token) →
`StandardSchemaValidationPipe` (`@Body({ schema })` with shared Zod schemas) → handler → `ProblemDetailsFilter`.

Feature code reaches the database only through `DbContextService` (`db.tx` inside a request, `db.runAsSystem(companyId, fn)`
for webhooks/workers/public intake). `AuditService.record()` writes in the same transaction.

## Environment

| Variable | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | | Login that is `dispatchly_app` or a member of it (see db handoff) |
| `DB_APP_ROLE` | no | `dispatchly_app` | Role assumed with `SET LOCAL ROLE` in every transaction |
| `DB_TX_TIMEOUT_MS` | no | `10000` | Max duration of one request transaction |
| `JWT_ACCESS_SECRET` | yes | | ≥ 32 random chars in production; placeholders refused |
| `JWT_ISSUER` / `JWT_AUDIENCE` | no | `dispatchly-api` / `dispatchly-web` | |
| `JWT_ACCESS_TTL_SECONDS` | no | `900` | |
| `CORS_ORIGINS` | no | empty | Comma-separated origins |
| `PORT` | no | `3000` | |
| `NODE_ENV` | no | `development` | |
| `OPENAPI_ENABLED` | no | on unless production | |
