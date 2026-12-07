# backend → security
**Task:** review the API's auth and RLS surface before Phase 2 builds on it.
**Why:** every later module inherits these guards and the transaction wrapper.
**Review targets:**
1. `apps/api/src/db/db-context.service.ts`, `session-context.ts`: `SET LOCAL ROLE "<DB_APP_ROLE>"` (role name allow-listed by regex at boot and again at use) + `set_config(..., true)` with bound params from the verified token. SYSTEM only via `runAsSystem(companyId)`: never from a token (claims parse with `Role`, which excludes SYSTEM). Nested contexts refused. No tx means no DB access.
2. `apps/api/src/auth/*`: HS256 with a fixed algorithm list, iss/aud/exp/iat/sub required, 5 s clock tolerance, claims re-validated with Zod (uuid company/cities, ≤ 50 cities). Global `JwtAuthGuard` denies by default; `@Public()` opts out (only `/health*` today). `AccessGuard`: `@Roles`, `@CityScoped` (non-string city values are denied). `/me` re-reads the user through RLS and returns 401 if inactive, deleted or the role changed.
3. `apps/api/src/common/problem-details.ts`, `db-errors.ts`: generic 5xx; DB/Prisma message text never reaches responses or logs; `instance` is the path without the query string.
4. `apps/api/src/setup-app.ts`: helmet (CSP relaxed only on `/docs`), CORS allow-list, `trust proxy` 1, `/docs` off in production by default.
5. `apps/api/src/config/env.ts`: production refuses placeholder or short JWT secrets; config errors name variables without values.
**Known gaps (Phase 2, please weigh in):** no rate limiting yet; no login/refresh/revocation (token city list can be stale for ≤ 15 min); the interceptor holds a connection for the whole request (slow I/O must go to BullMQ); `audit_logs` stores no IP yet (decide whether IP counts as personal data to minimise).
**Acceptance:** findings filed to backend with severity, location and fix, or "no findings".
**Link:** roles/backend/reports/2026-12-07-phase0-api.md
