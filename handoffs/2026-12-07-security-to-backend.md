# security → backend
**Task:** close the fail-open config, add a DB-login boot check, and build Phase 2 auth to the listed criteria.
**Why:** with `NODE_ENV` unset, the API accepts `JWT_ACCESS_SECRET=change-me`, so anyone can forge an ADMIN token. Phase 2 login/refresh needs agreed security criteria before it is built.
**Exact change needed:**
- **SEC-06 (Medium, fix before any hosted deploy)** `apps/api/src/config/env.ts:15, 41, 52-62`: enforce a JWT secret of at least 32 chars plus the placeholder deny-list in every environment. Make `NODE_ENV` required with no default. Default `OPENAPI_ENABLED` to false unless it is `"true"`.
- **SEC-08 (Low)**: at production boot, refuse to start if `session_user` is superuser or BYPASSRLS, or owns tables. Fix the stale comment at `env.ts:17` (the login is `dispatchly_api`; `dispatchly_app` is NOLOGIN).
- **SEC-10 (Low, Phase 2)**: per-request `tokenVersion`/`sessionsValidAfter` check inside the existing tx. Max TTL 900 s. Refresh re-reads role, active and `user_cities`. Revoke refresh families on deactivate or role change.
- **SEC-13 (Low)**: cap `PageQuery.page` (`packages/shared/src/common.ts:37`) or use keyset pagination. Add the throttler (per user + per IP), including `/health/ready`.
- **SEC-14 (Info)**: CI lint rule banning `$queryRawUnsafe`/`$executeRawUnsafe` outside `db/session-context.ts` and `db/db-context.service.ts`.
- **SEC-09 (backend part)**: never read `x-demo-persona`. Keep it out of CORS `allowedHeaders`.
- **SEC-15**: make `trust proxy` a config value.
- **SEC-01 matrix:** decide with db whether "coordinator" is STAFF or a new role. The RLS fix depends on it.
- **Phase 2 auth criteria** (report section "Phase 2 auth requirements"):
  - login: dummy-hash argon2id verify, generic error, rate limit and lockout, admin TOTP with replay protection;
  - refresh: opaque refresh token in an HttpOnly cookie, rotation with family revocation on reuse;
  - intake: widget intake validates `cityId`/`serviceId` inside `runAsSystem`.
**How to retest:** unit-test `loadConfig` with `{NODE_ENV: undefined, JWT_ACCESS_SECRET: "change-me"}`: it must throw, and `OPENAPI_ENABLED` must be false when unset. For the boot check, start the API with the owner URL and `NODE_ENV=production`: it must refuse.
**Acceptance:** tests above green, and the security gate on the Phase 2 login PR passes.
**Link:** roles/security/reports/2026-12-07-phase0-review.md
