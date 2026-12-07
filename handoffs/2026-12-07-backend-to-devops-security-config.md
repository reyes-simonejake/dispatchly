# backend → devops
**Task:** update `.env.example`, CI and the hosted env for the fail-closed API config (SEC-06, SEC-10, SEC-13, SEC-15).
**Why:** with the example as it is, the API now refuses to start: `JWT_ACCESS_SECRET=change-me` is rejected in every environment, and `NODE_ENV` has no default. That is deliberate. Hosted deploys need explicit values.
**Exact change needed:**
- `.env.example`:
  - `NODE_ENV=development`: keep it. It is now **required**. Missing or any other value (e.g. `prod`, `staging`) refuses to boot.
  - `JWT_ACCESS_SECRET=`: leave it empty and add the comment `# required: openssl rand -base64 48`. It must have ≥ 32 chars, ≥ 10 distinct chars and no placeholder text (`change-me`, `changeme`, `example`, `placeholder`, ...) in every environment. An empty value counts as unset and fails with "is required". Do the same for `JWT_REFRESH_SECRET` (the API does not read it yet; Phase 2 login will apply the same rule).
  - `JWT_ACCESS_TTL_SECONDS=600`: the default is now 600. The max is 900, and 901+ refuses to boot.
  - `DB_TX_TIMEOUT_MS=10000`: the allowed range is now 1000-30000. It is also applied as Postgres `statement_timeout` / `idle_in_transaction_session_timeout` per transaction.
  - New `TRUST_PROXY=0`: `0` (default) ignores `X-Forwarded-For`. Use a hop count 0-5 or a comma-separated list of proxy IPs/CIDRs (`loopback`, `linklocal`, `uniquelocal` allowed). `true` is refused.
  - `OPENAPI_ENABLED=`: change the comment to "empty = on only when NODE_ENV=development; set true to serve /docs elsewhere".
- CI: the integration job already sets `NODE_ENV: test`. The unit tests set their own env, so no change is needed. If any job boots `dist/main.js`, it needs `NODE_ENV` and a generated `JWT_ACCESS_SECRET` (`openssl rand -base64 48` in the step).
- Hosted API (Render/Fly): `NODE_ENV=production`, a generated `JWT_ACCESS_SECRET` in the secret store, `TRUST_PROXY=1` (exactly one platform proxy in front; use the proxy CIDR instead if the platform publishes one), and leave `OPENAPI_ENABLED` unset.
- Post-deploy smoke: `GET /docs` and `GET /docs/openapi.json` return 404, `GET /health` returns 200, `GET /me` without a token returns 401.
**Acceptance:** `cp .env.example .env`, fill in `JWT_ACCESS_SECRET`, then `pnpm --filter @dispatchly/api dev` boots with docs at `/docs`. A hosted deploy with `NODE_ENV` unset fails to start instead of serving.
**Link:** roles/backend/reports/2026-12-07-security-config-fixes.md
