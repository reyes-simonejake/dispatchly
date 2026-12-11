# backend → devops

**Task:** configure the shared limiter and remove the one-instance restriction.
**Why:** all API limits are now counted in Redis, so several replicas enforce one limit.
**Exact change needed:**
1. Add to `.env.example`: `RATE_LIMIT_STORE=redis` (comment: `memory` counts per process, tests and one local instance only).
2. All replicas must share the same `REDIS_URL`, `QUEUE_PREFIX` and `JWT_REFRESH_SECRET`: the counter keys are `<QUEUE_PREFIX>:rl:<name>:<hmac with a key derived from JWT_REFRESH_SECRET>`.
3. The line "run one API instance until the in-memory limiters move to Redis" in `handoffs/2026-12-11-backend-to-devops-security.md` no longer applies. `deploy/lb/smoke.sh` keeps passing with a combined 60 on `/auth/refresh`.
4. CI: the integration job already has Redis; new `rate-limit-redis.int.test.ts` needs it (no `SKIP_REDIS_TESTS`).
5. Redis cost: a signed-in request costs 2 commands, a public one 1. Check the Upstash free-tier budget. When Redis is down: public lead intake answers 503, other limits count per instance, logs show one warning per outage.
**Acceptance:** two replicas share one limit (smoke); the API boots and `/health/ready` answers with Redis stopped.
**Link:** roles/backend/reports/2026-12-12-rate-limit-and-routing-fixes.md
