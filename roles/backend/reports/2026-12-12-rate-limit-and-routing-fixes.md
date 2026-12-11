# backend: shared rate limiter and routing fixes

**Status:** done (B2, B3, shared limiter, B4); one follow-up for db (precise device wait)
**Skills used (in order):** `nestjs-best-practices`, `nestjs-patterns`, `bullmq-specialist` (Redis connection rules), `javascript-testing-patterns`, `owasp-security`
**MCPs used:** none (ioredis `defineCommand` and NestJS APIs already used in this repo)
**Branch:** `backend/rate-limit-and-routing-fixes` (PR on `main`)
**Inputs:** `handoffs/2026-12-12-qa-to-backend-real-api.md` (qa branch), `handoffs/2026-12-12-devops-to-backend-shared-rate-limit.md` (devops/load-balancer branch)

## What changed

| Item | Fix |
|---|---|
| B2 | `clampDecidedInMs` caps the routing decision time at the INT4 maximum (2,147,483,647 ms) in `insertDecision`. No schema change. The sweep log now names the cause (last line of the error, never the echoed query). The `it.fails` test is a normal test |
| B3 | A device that used its 5 per hour now gets `Retry-After` with the real seconds left (a counter that mirrors the database count says how long; fallback 600 s). `Retry-After` is exposed in CORS (already merged in #43; tested on the 429) |
| Shared limiter | Every application limit is counted in Redis (see below) |
| B4 (a) | The form's automatic "Lead received from the website form." line is left out of lead detail `events` and the customer timeline |
| B4 (b) | Routing text reads "Saturday 8:00 AM" |

## Shared limiter

`apps/api/src/ratelimit/` (global `RateLimitModule`). Every limit is a named `SharedLimiter` with the old `hit` / `peek` / `reset` / `justBlocked` shape, now async.

- **Atomic, one round trip:** Lua (`INCR`, then `PEXPIRE` when the counter is new or has no expiry), sent as EVALSHA. A check is one command (tested against `INFO commandstats`). `peek` is one script too. Fixed window, same as before, so one instance behaves exactly as it did.
- **Keys:** `<QUEUE_PREFIX>:rl:<name>:<32 hex>`. The hex is an HMAC (key derived from `JWT_REFRESH_SECRET`) of the address, email, user id or widget key, so Redis never holds one in clear (tested). Every instance must share `JWT_REFRESH_SECRET`, as they already must for refresh tokens.
- **TTL:** equal to the window, set by the first hit.
- **Retry-After:** whole seconds from the shared window's remaining TTL, so every instance says the same number.
- **Limits moved:** per address default 240/min and per user 600/min; route limits (login 20, refresh 60, logout 60, logout-all 10, public `POST /leads` 10, reference 60 per minute); login pair (10 / 15 min), login account (100 / 15 min), TOTP failures (10 / 15 min); refused customer creates (5 / hour per manager); intake company ceiling (`INTAKE_COMPANY_MAX_PER_HOUR`). The 5 per hour per device stays in Postgres (already shared).
- **Redis down** (command timeout 150 ms, connect timeout 1 s, offline queue off, so nothing hangs):

| Limit | Behaviour |
|---|---|
| Public `POST /leads` per address, and the per-company ceiling | Closed: 503 `rate_limit_unavailable` with `Retry-After: 5`. Nothing is stored |
| Every other limit (login, lockout counters, refresh, per user, defaults) | Per-instance in-memory counters: still limits, never 500, never unlimited |
| Device hourly hint, a failed `reset` after a good login | Ignored (hint only) |

  A breaker skips Redis for 5 s after a failure, so an outage costs one timeout, then probes with one request at a time. Logs once when it goes down and once when it is back (error class only, no URL).
- **Config:** `RATE_LIMIT_STORE=redis` (default) or `memory` (per process; used by the integration `bootApp` so most suites need no Redis). `/health` stays unlimited and boots with Redis down.

## Contract changes (agree with frontend)
- `POST /leads` 429: now always has `Retry-After` (device hour, address, company). New 503 `rate_limit_unavailable` with `Retry-After` while Redis is down. Documented in OpenAPI.
- Lead detail `events` and customer timeline no longer contain the line "Lead received from the website form." (nothing else changed; no schema change in `packages/shared`).
- `routingExplanation` text for off-shift routing now says "Saturday 8:00 AM" instead of "sat 08:00".

## Tests
- Unit: `rate-limit-service.test.ts` (shared counts, two instances, key format and no clear values, Retry-After, one command per check, down fallback, log once, breaker, closed 503, recovery), `rate-limit-guard.test.ts` (async guards, closed route), `routing-decision-int4.test.ts`, `intake-echo.test.ts`.
- Integration (real Redis): `rate-limit-redis.int.test.ts` (100 concurrent hits allow exactly the limit, TTL, Retry-After equal on both instances, one EVALSHA per check, keys under prefix with no clear value, Redis unreachable; two booted apps share the `/auth/refresh` limit of 60; closed intake and still-limited login while down), `security-intake.int.test.ts` (device wait + CORS), `inbox-customers.int.test.ts` (no duplicate line).
- Run on throwaway PGlite and Redis 7.2.4 (redis-memory-server): lint, typecheck, unit 285, integration 165 (2 skipped as before).

## Open points
- The device wait is a hint: it opens at the same moment as the oldest of the device's leads leaves the hour only while the counter exists. After an API restart or a Redis flush it falls back to 600 s. Exact value needs the database to say it (handoff to db: put the seconds in the `P0429` error `DETAIL`).
- Each authenticated request now costs two Redis commands (address, user); public requests one. Upstash free tier counts commands. A cheaper layout would drop the per-address check for signed-in requests; left as is to keep behaviour identical.
- `.env.example` is not mine: `RATE_LIMIT_STORE` needs adding there (handoff to devops).
- Not built: `RateLimit-*` headers (optional in the handoff).

## How to run
```
pnpm services:up   # Postgres + Redis
pnpm --filter @dispatchly/api test
pnpm --filter @dispatchly/api test:integration
```
