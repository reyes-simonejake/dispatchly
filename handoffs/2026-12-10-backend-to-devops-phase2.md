# Backend to devops: Redis and env for Phase 2

- **CI needs a Redis service** (`redis:7`) for any job that boots the API or runs the (future) real-queue tests. Unit and PGlite integration tests need no Redis.
- **Hosted**: a free-tier Redis with TLS. Production config requires `REDIS_URL` with `rediss://` or the API refuses to boot.
- New env vars (add to `.env.example`, I do not edit it):
  - `JWT_REFRESH_SECRET` required, at least 32 chars, must differ from `JWT_ACCESS_SECRET`, same weak-secret rule (fails closed).
  - `JWT_REFRESH_TTL_DAYS` default 7 (1 to 30).
  - `REDIS_URL` required (`redis://` or `rediss://`).
  - `QUEUE_WORKER_ENABLED` default `true`. Set `false` on any API replica that should not process jobs.
  - `LOGIN_DEFAULT_COMPANY_SLUG` optional (demo: single-company login without a slug field).
- `pnpm-workspace.yaml` now has `msgpackr-extract: false` under allowBuilds (BullMQ optional native dep; pure JS fallback is fine).
- The API process also runs the worker. One replica is enough for the demo. Rate limits are in memory per instance.
