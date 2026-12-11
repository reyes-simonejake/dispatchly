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
| `test:integration` | `test/integration/*.int.test.ts` against a migrated Postgres at `DATABASE_URL` (owner, for fixtures) and a Redis 7 at `REDIS_URL`. `API_DATABASE_URL` (optional) runs the API under test as `dispatchly_api`. `SKIP_REDIS_TESTS=true` only where Redis cannot run (use `pnpm --filter`, turbo does not pass it) |

## Endpoints (Phase 0)

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/health` | public | `HealthResponse` (liveness; never touches the DB) |
| GET | `/health/ready` | public | `ReadinessResponse`; 503 when the DB (as the app role) does not answer. Single-flight: concurrent calls share one probe |
| GET | `/me` | bearer | `Session` |
| GET | `/docs`, `/docs/openapi.json` | public | Swagger UI / OpenAPI 3.0 (on by default only when `NODE_ENV=development`; elsewhere only with `OPENAPI_ENABLED=true`) |

Every error is `application/problem+json` (`ProblemDetails` in `packages/shared`).

## Request pipeline

`JwtAuthGuard` (global, deny by default, `@Public()` opts out) → `AccessGuard` (`@Roles`, `@CityScoped`) →
`TenantTransactionInterceptor` (one transaction per authenticated request: `SET LOCAL ROLE dispatchly_app`, then
`set_config('app.company_id'|'app.user_id'|'app.role'|'app.city_ids', …, true)` from the verified token, plus
`statement_timeout` / `idle_in_transaction_session_timeout` = `DB_TX_TIMEOUT_MS`; then `PrincipalValidator` re-reads the
caller's role, `active` flag and cities in that transaction and answers 401 `session_stale` if the token no longer matches) →
`StandardSchemaValidationPipe` (`@Body({ schema })` with shared Zod schemas) → handler → `ProblemDetailsFilter`.

Feature code reaches the database only through `DbContextService` (`db.tx` inside a request, `db.runAsSystem(companyId, fn)`
for webhooks/workers/public intake). `AuditService.record()` writes in the same transaction.

## Request rules

- Bodies are `application/json` only; anything else is 415 (SEC-25).
- Public intake: 5 stored leads per hour per network address (IPv6: per /64), plus the company ceiling below.

## Environment

The config fails closed (SEC-06): a missing `NODE_ENV`, a weak `JWT_ACCESS_SECRET` or an invalid value stops the
process at boot with the variable names (never the values). Empty values (`FOO=`) count as unset.

| Variable | Required | Default | Notes |
|---|---|---|---|
| `NODE_ENV` | **yes** | none | `development`, `test` or `production`. Anything else (or unset) refuses to boot |
| `DATABASE_URL` | yes | | `postgres://` URL. Login should be `dispatchly_api`. In production a superuser, BYPASSRLS or table-owner login (or one that can become one) refuses to boot (SEC-08) |
| `JWT_ACCESS_SECRET` | yes | | In EVERY environment: ≥ 32 chars, ≥ 10 distinct chars, no placeholder (`change-me`, `example`, ...). `openssl rand -base64 48` |
| `DB_APP_ROLE` | no | `dispatchly_app` | Role assumed with `SET LOCAL ROLE` in every transaction |
| `DB_TX_TIMEOUT_MS` | no | `10000` | 1000-30000. Prisma tx timeout and Postgres statement/idle-in-tx timeout. Cannot be disabled |
| `TOTP_ENCRYPTION_KEY` | no | unset | Base64 of 32 random bytes (`openssl rand -base64 32`); weak values stop boot. Unset: accounts with 2FA cannot sign in |
| `QUEUE_PREFIX` | no | `bull` | BullMQ key prefix; rate-limit counters live under `<prefix>:rl:` |
| `RATE_LIMIT_STORE` | no | `redis` | `redis`: every instance shares one count. `memory`: per process (tests, one local instance). With Redis down, limits count per instance, and public lead intake answers 503 + Retry-After |
| `JWT_ISSUER` / `JWT_AUDIENCE` | no | `dispatchly-api` / `dispatchly-web` | |
| `JWT_ACCESS_TTL_SECONDS` | no | `600` | 60-900 |
| `CORS_ORIGINS` | no | empty | Comma-separated origins |
| `TRUST_PROXY` | in production | `0` elsewhere | Express `trust proxy`: hop count 0-5 or proxy IPs/CIDRs (`loopback`, `uniquelocal`, ...). `true` is refused. Hosted behind one platform proxy: `1` |
| `INTAKE_COMPANY_MAX_PER_HOUR` | no | `200` | 1-10000. Stored website-form leads per company per hour, all addresses together (shared in Redis; public intake closes with 503 if Redis is down) |
| `SESSION_MAX_DAYS` | no | `30` | 1-90. A login ends this long after it started, however often it rotates |
| `PORT` | no | `3000` | |
| `OPENAPI_ENABLED` | no | `true` only in development | Set `true` to serve `/docs` elsewhere |

Minimal local `.env` for the API:

```sh
NODE_ENV=development
DATABASE_URL=postgresql://dispatchly:dispatchly@localhost:5432/dispatchly
JWT_ACCESS_SECRET=<output of: openssl rand -base64 48>
```

## Security guards in tests

- `test/unit/raw-sql-ban.test.ts` fails on `$queryRawUnsafe`, `$executeRawUnsafe` or `Prisma.raw` anywhere in `src/`
  except the allow-listed `SET LOCAL ROLE` line in `db/db-context.service.ts` (SEC-14). Use tagged templates.
- `test/unit/boot.test.ts` proves the app refuses to boot with unsafe env combinations (SEC-06).
