# backend: security config fixes (SEC-06, SEC-10, SEC-13, SEC-14, SEC-15)
**Status:** done. Statement-timeout enforcement on a real Postgres server is not verified (see Risks).
**Skills used (in order):** nestjs-best-practices, nestjs-patterns, javascript-testing-patterns / vitest, owasp-security (final self-check).
**MCPs used:** Context7: Express `trust proxy` value types (boolean / hop count / subnet list, and the `true` warning), Prisma 6 interactive transaction `timeout`/`maxWait` semantics.
**Branch:** `backend/security-config-fixes` (not pushed, no PR).

## Per finding

### SEC-06 (Medium): config fails closed
- `apps/api/src/config/env.ts`
  - `NODE_ENV` is **required**: `development | test | production`, with no default. Unset or unknown refuses to boot.
  - `JWT_ACCESS_SECRET` is checked by the pure `weakSecretReason()` in **every** environment: ≥ 32 chars, no placeholder substrings (`change-me`, `changeme`, `change_me`, `replace-me`, `placeholder`, `your-secret`, `example`; case-insensitive), ≥ 10 distinct characters, max 512.
  - `OPENAPI_ENABLED` defaults to `true` only when `NODE_ENV=development`. `test` and `production` need an explicit `true`.
  - Empty env values (`FOO=`) count as unset. This fixes a latent bug: the committed `OPENAPI_ENABLED=` made the enum fail.
- Decision: I added **no local-dev opt-in** for weak secrets. Generating one takes a single `openssl` command, the error message gives that command, and any opt-in flag could itself be left on in a hosted environment. Local dev stays ergonomic: `NODE_ENV=development` + a generated secret gives `/docs` on by default (README "Minimal local .env").
- Proof: `test/unit/env.test.ts` ("loadConfig fails closed (SEC-06)", 7 tests, incl. the review's exact `{NODE_ENV: undefined, JWT_ACCESS_SECRET: "change-me"}`) and `test/unit/boot.test.ts` (5 tests: the real `AppModule` refuses to compile with unsafe env; production boot serves `/docs` → 404). A smoke run of the built `dist/main.js` with `NODE_ENV` unset and `change-me` exits 1 with:
  ```
  Error: Invalid environment configuration:
    - NODE_ENV: must be set to development, test or production
    - JWT_ACCESS_SECRET: must be at least 32 random characters (generate one with: openssl rand -base64 48)
  ```
  A production smoke run against PGlite returned `/health` 200, `/health/ready` 200, `/docs` 404, `/docs/openapi.json` 404 and `/me` 401.

### SEC-10 (Low): stale claims
- New `apps/api/src/auth/principal-validator.ts`:
  - pure `principalStaleReason(principal, issuedAt, current)`: rejects a missing user, an inactive user, a changed role, or a token city the user no longer has. A token with *fewer* cities is fine. It has a `sessionsValidAfter` seam: a token issued before it is revoked.
  - `PrincipalValidator` interface + `PRINCIPAL_VALIDATOR` token. `DbPrincipalValidator` does one primary-key read of the caller's own `users` row + `user_cities` through RLS.
- `TenantTransactionInterceptor` calls it **inside the request transaction, before the handler**, on every authenticated route. A stale token gets 401 `session_stale` with a generic detail. This is one extra indexed query per request and no extra connection or transaction.
- `AccessTokenService.verify()` now also returns `issuedAt`. `JwtAuthGuard` stores it on the request.
- `JWT_ACCESS_TTL_SECONDS`: default 900 → **600**, max 3600 → **900**.
- **Remaining gap:** an access token is still valid against a "log out everywhere", password reset or stolen-token report until it expires (≤ 15 min), because there is no `sessionsValidAfter`/token-version column yet (db handoff). Refresh rotation and family revocation are Phase 2. Also, `AccessGuard` runs before the interceptor, so a demoted user calling a route their old role allowed gets 401 from the interceptor, but a route their old role did not allow still answers 403. Both deny.
- Proof: `test/unit/http.test.ts` "stale token re-validation" (6 tests on a non-`/me` route), `test/unit/principal-validator.test.ts` (6), and `test/integration/rls.int.test.ts` "DbPrincipalValidator under RLS" (3; manager and subcontractor read their own row; demotion, deactivation and city removal are detected; a cross-company forged principal gets `user_missing`).

### SEC-13 (Low): pool exhaustion
- `packages/shared/src/common.ts`: `MAX_PAGE = 10_000`, `PageQuery.page.max(MAX_PAGE)`. `pageSize` was already ≤ 100.
- `DbContextService.run()` now also sets `statement_timeout` and `idle_in_transaction_session_timeout` = `DB_TX_TIMEOUT_MS` (bound parameters, transaction-local). Postgres therefore ends a runaway query itself: Prisma's client timeout does **not** stop a running statement (shown below).
- `DB_TX_TIMEOUT_MS`: range 1000-30000 (was ≤ 60000). It cannot be 0, so it cannot be disabled. It was already applied to `$transaction({ timeout })`; a test now pins that.
- `DbContextService.ping()` is single-flight: concurrent `/health/ready` calls share one probe, so the public route holds at most one pooled connection.
- Not done (Phase 2, as the review says): throttler per user and per IP.
- Proof: `schemas.test.ts` "bounds PageQuery.page", `db-context.test.ts` (bound SQL + values, single-flight, timeout range), integration "transaction timeouts" (`current_setting` = `10s` inside the transaction, not after it).

### SEC-14 (Info): raw SQL ban
- `apps/api/test/unit/raw-sql-ban.test.ts` scans every source file under `apps/api/src`. It fails on `$queryRawUnsafe`, `$executeRawUnsafe` (including bracket access) and `Prisma.raw(`. The only exception is the exact line `await tx.$executeRawUnsafe(roleSql);` in `db/db-context.service.ts` (the allow-listed `SET LOCAL ROLE`). It runs in the normal `test` task, so it runs in CI. The test also checks that the scanner flags every form and that the exception is narrow. I used a test rather than oxlint because oxlint has no rule that bans specific member calls with a per-file exception.

### SEC-15 (Info, backend part)
- `TRUST_PROXY` env: a hop count 0-5, or a comma-separated list of IPs/CIDRs plus `loopback`/`linklocal`/`uniquelocal`. Default `0` (`X-Forwarded-For` ignored). `true` and junk refuse to boot. `setup-app.ts` applies it instead of the hard-coded `1`.
- Proof: `env.test.ts` "TRUST_PROXY", `http.test.ts` (a spoofed `X-Forwarded-For` is ignored by default), `boot.test.ts` (`TRUST_PROXY=1` is applied; `true` refuses).
- Noted for db (their decision): `jobs.reference` reveals job volume.

## Verified
- `pnpm turbo run lint typecheck test build --filter=@dispatchly/shared --filter=@dispatchly/api --force`: `Tasks: 8 successful, 8 total` (0 cached). shared: 53 tests pass. api: 111 tests in 11 files pass. oxlint `Found 0 warnings and 0 errors` in both.
- `pnpm --filter @dispatchly/api test:integration` on a fresh PGlite (WASM Postgres) loaded with this worktree's 12 migrations: 15/15 pass (11 existing + 4 new).
- Ad hoc (not committed): `DB_TX_TIMEOUT_MS=1000` + `SELECT pg_sleep(3)` on PGlite returned Prisma's "Transaction already closed ... timeout 1000 ms, however 3003 ms passed" after **3011 ms**. Prisma's timeout alone does not stop a running query. PGlite did not cancel it either (it does not run Postgres's timer signals), so the `statement_timeout` cancellation itself is unverified here.

## Contract changes
- `packages/shared`: new `MAX_PAGE`; `PageQuery.page` is capped at it (requests above it get 400).
- New 401 problem `code: "session_stale"` on any authenticated route. The response shape is unchanged (ProblemDetails).
- `/docs` is no longer served by default when `NODE_ENV=test`.

## Needs from other roles
- devops: `.env.example`, CI and hosted env (`NODE_ENV` required, generated secret, `TRUST_PROXY=1` hosted, TTL 600, `/docs` 404 smoke). See `handoffs/2026-12-07-backend-to-devops-security-config.md`.
- db: `users.sessionsValidAfter`; keep own-row reads in RLS; FYI job reference. See `handoffs/2026-12-07-backend-to-db-security-config.md`.
- qa: regression list + the `pg_sleep` test on real Postgres. See `handoffs/2026-12-07-backend-to-qa-security-config.md`.
- frontend: handle `session_stale`, clamp to `MAX_PAGE`. See `handoffs/2026-12-07-backend-to-frontend-security-config.md`.

## Risks / open questions
- **Until devops updates `.env.example`, `cp .env.example .env && pnpm dev` refuses to boot** (`change-me`). This is intended; the error says how to fix it.
- `statement_timeout` cancellation is untested on a real server (no Docker here). The CI integration job runs real Postgres, so qa's `pg_sleep` test would close this.
- The per-request validator adds one primary-key query per authenticated request. If an RLS change ever hides a user's own row, every request gets 401 (fail closed).
- Out of scope and untouched: SEC-08 boot check and the stale `DATABASE_URL` comment in `env.ts` (SEC-08), and the throttler (Phase 2).
