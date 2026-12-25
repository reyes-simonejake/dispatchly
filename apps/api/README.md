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

### Phase 3 endpoints (full list and shapes: `/docs`)

| Area | Paths | Roles |
|---|---|---|
| Quotes | `GET/POST /quotes`, `GET /quotes/:id`, `POST /quotes/:id/send` | ADMIN, CITY_MANAGER, STAFF (own leads) |
| Public quote (no login, token in the URL, rate limited) | `GET /public/quotes/:token`, `POST .../accept`, `POST .../decline` | public |
| Booking | `POST /bookings` (accepted quote to booking + job + crew) | ADMIN, CITY_MANAGER |
| Schedule | `GET /schedule/check`, `GET /schedule/crew-suggestions` | ADMIN, CITY_MANAGER |
| Jobs (managers) | `GET /jobs`, `GET /jobs/:id`, `POST /jobs/:id/{assignments,reschedule,transition,cancel,reopen}`, `DELETE /jobs/:id/assignments/:userId` | ADMIN, CITY_MANAGER |
| Crew | `GET /crew/jobs/today`, `GET /crew/jobs`, `GET /crew/jobs/:id`, `POST .../start`, `POST .../finish`, `PATCH .../checklist/:itemId`, `PUT .../notes` | STAFF, SUBCONTRACTOR |
| Photos | `GET/POST /jobs/:jobId/photos`, `POST .../:photoId/confirm`, `GET .../:photoId/url` | all four roles (RLS decides which jobs) |

A crew conflict (double booking, time off, outside working hours) is `409` with `code: "schedule_conflict"`, `conflicts[]` and
`overrideAllowed`. A manager repeats the SAME request with `override: { reason }` (5 to 500 characters): the API records the override
(`schedule_overrides` and an `OVERRIDE` audit row) and runs the statement again. STAFF and SUBCONTRACTOR can never override.

## Photo storage

Photos are metadata in `job_photos` and bytes behind the `StoragePort` interface (`src/photos/storage.port.ts`). The API never accepts
a client key: the key is built on the server as `jobs/<companyId>/<jobId>/<photoId>.<ext>`. Signed URLs cover ONE key, last at most 5
minutes (`clampUrlTtl`) and are issued only after the photo row was read as the caller (RLS). Type (JPEG, PNG, WebP, HEIC) and size
(1 byte to 10 MiB) are checked on announce, on upload and again on the stored bytes (magic-byte sniff) before the photo is `READY`.

Default driver `local`: files under `STORAGE_LOCAL_DIR`, served by this API on `PUT/GET /storage/local/:token` (HMAC-signed, expiring
tokens; not in OpenAPI). For a hosted deployment add an S3-compatible adapter (Cloudflare R2, Backblaze B2, Supabase Storage or MinIO
all have free tiers):

1. Implement `StoragePort` (`signUpload`, `signDownload`, `stat`, `readHead`, `remove`) with presigned `PUT` / `GET` URLs scoped to the
   one key, `Content-Type` and `Content-Length` bound into the signature, expiry from `expiresInSec`.
2. Add the driver name to `STORAGE_DRIVER` in `src/config/env.ts` and the bucket settings as env vars (secrets only in the host's secret store).
3. Switch the `STORAGE_PORT` provider in `src/photos/photos.module.ts` on `config.STORAGE_DRIVER`. Nothing else changes. Keep the bucket private.

## What `POST /quotes/:id/send` does (and does not)

1. DRAFT to SENT: stamps `sentAt` and `validUntil` (`validDays`, default 14, max 60). The price is frozen from then on (a database rule).
2. Issues the customer link: the response carries `publicToken`; the link is `<web origin>/quote/<publicToken>`. The token is a bearer secret: never log it.
3. Moves an early-stage lead (NEW, ASSIGNED, CONTACTED) to QUOTED and adds a lead event.
4. **Logs one message, queued, nothing is delivered.** It enqueues a `quote-message` job on the `quote-jobs` queue; the worker writes ONE row to the
   `messages` log (`kind QUOTE_SENT`, `provider demo-log`, status SENT) as SYSTEM, addressed to the customer (e-mail when they have one, else SMS to their
   phone, else a SKIPPED row saying why). The recipient is stored masked (`te***@example.test`, `*** *** 0001`). No e-mail or SMS leaves the system (free tier, demo mode).
5. The logged text does **not** contain the link (the messages table forbids secrets). Staff must copy the link from the quote and share it themselves.
   So the UI can truthfully say: "The quote is sent. We noted it in the message log. Copy the link and send it to the customer."
6. Idempotent and best effort: one row per quote (dedupe key `quote-sent:<quoteId>`, a retry cannot log it twice); if Redis is down the send still succeeds and only the log row is missing (warned, ids only).
   A second send of the same quote is 409 `quote_invalid_transition`. The worker needs `QUEUE_WORKER_ENABLED=true`; without it the job waits in Redis.

## Custom (non-price-list) lines

Already supported: a line of `{ description, unitPriceMinor, qty }` instead of `{ priceItemId, qty }`. **Managers only** (ADMIN, CITY_MANAGER);
STAFF get 403 `quote_needs_manager` (as for a discount); crew have no quotes routes. The line is stored with `priceItemId: null`, appears on the customer page like any other,
and a quote made only of custom lines has `service: null` unless `serviceId` is given with at least one price-list line (422 `quote_service_needs_price_item`).

## Quote expiry

`quote-jobs` BullMQ queue, one repeating `quote-sweep` per company every 5 minutes (calls `app_quotes_expire_due`). A public page also
reads a past-due SENT quote as EXPIRED before the sweep runs, and the database refuses to accept it.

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
| `STORAGE_DRIVER` | no | `local` | Photo store. Only `local` ships (see Photo storage) |
| `STORAGE_LOCAL_DIR` | no | `.data/photos` | Directory of the local photo store. Keep it outside any web-served folder |
| `STORAGE_SIGNING_SECRET` | in production | random per process | HMAC key of the signed local URLs. Required in production. Must differ from the JWT secrets |
| `STORAGE_ALLOW_LOCAL_IN_PRODUCTION` | no | `false` | In production the local store is refused (photos on the container disk, unencrypted, no backup, one instance only) unless this is `true`. Only for a single-instance demo with fictional photos (SEC-37) |
| `PORT` | no | `3000` | |
| `OPENAPI_ENABLED` | no | `true` only in development | Set `true` to serve `/docs` elsewhere |
| `STRIPE_SECRET_KEY` | for card payments | | Test key only (`sk_test_`/`rk_test_`); anything else refuses to boot. Both Stripe keys empty = payments off (503 `payments_unavailable`), cash and bank still work. Cards must be enabled in the Stripe dashboard. |
| `STRIPE_WEBHOOK_SECRET` | with the key above | | `whsec_...`, one per endpoint (`POST /webhooks/stripe`) |
| `STRIPE_WEBHOOK_TOLERANCE_SECONDS` | no | `300` | 1 to 600 |
| `PAYMENT_RETURN_URL` | when payments are on | | Absolute https URL (http for localhost), no query or fragment. Base of the public thank-you and cancelled pages. |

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
