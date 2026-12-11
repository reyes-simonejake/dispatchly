# devops → backend: shared (Redis) rate limiter

**When:** after PR #43 merges (it changes the limiter, the guards, intake and login).

**Why:** every API-side limit is counted in process memory. The user requires a load balancer and rate limiting, and `docker-compose.lb.yml` now runs two replicas, so each limit is effectively doubled (N replicas = N times) and resets on every deploy. nginx adds only a coarse per-address layer; it cannot know the user, the account or the company.

**Exact change needed** (`apps/api`):
1. A Redis-backed limiter behind the same interface (`hit`, `peek`, `reset`, `justBlocked`), atomic (Lua or `MULTI`; increment and expiry in one step), keys under `QUEUE_PREFIX` (or its own prefix) with a TTL equal to the window. No raw email or IP in key names: hash them.
2. Move **all** existing limits to it:
   - per address default 240/min, per user 600/min;
   - route limits: login 20/min, refresh 60/min, logout 60/min, logout-all 10/min, public `POST /leads` 10/min;
   - from PR #43: the login failure limiters (per account and address, and the global one per account) and `INTAKE_COMPANY_MAX_PER_HOUR`;
   - anything else built on `FixedWindowLimiter`. (The 5/hour intake limit is already in Postgres and is shared.)
3. **Redis down:** decide per limit and write it down. Suggested: fall back to the in-memory limiter (still limits, per instance) for every route, log once per outage, never turn a Redis blip into 500s, and use a short command timeout (about 100 to 200 ms) so requests do not hang. Do not silently allow unlimited login attempts.
4. **Responses:** keep 429 `too_many_requests` problem+json with `Retry-After` in seconds from the shared window's remaining TTL (CORS already exposes it after #43). `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset` headers are optional; if added, expose them in CORS too.
5. Health routes stay unlimited. Cost note: Upstash free tier counts every command, so use one round trip per request.

**Acceptance:** two app instances sharing one Redis enforce one combined limit (integration test); Redis-down test behaves as documented. `deploy/lb/smoke.sh` currently allows up to 120 requests on `/auth/refresh` (60 per replica); it keeps passing with a shared limit of 60.

**Also:** CI now sets `API_DATABASE_URL`, so `api-db-login.int.test.ts` "is not privileged" runs for the first time and the integration suite runs the API as `dispatchly_api`.
