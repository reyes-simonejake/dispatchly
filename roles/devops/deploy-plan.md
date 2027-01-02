# Deploy plan (free tier)

Owner: devops. Status: the public demo is **ready to host, not deployed**; the hosted API below is still a plan. No accounts created. Free-tier limits change often, so check each provider's pricing page before relying on a number below.

## Public demo (do this first)

The demo build of the web app keeps its data in the visitor's browser. It needs one free static host and no API, database, key or sign-in, so there is no cold start, nothing to attack and nothing to reset: every visitor has a private copy that starts fresh each day, or from "Start practice data over" in the account menu.

| Piece | Where |
|---|---|
| Host settings (build, rewrites, security headers) | `vercel.json` |
| Build | `deploy/demo/build.sh` (always the mock API, never a real one) |
| Try it as it will be hosted | `sh deploy/demo/build.sh && node deploy/demo/serve.mjs`, then http://localhost:4180 |
| Checked in CI | `e2e` job, "Hosted demo build" |

**To put it online (owner):** in Vercel, Add New → Project → import this repository, keep the root directory as it is, add no environment variables, Deploy. Importing publishes `main`, and later pushes to `main` publish again. Then open the link in a private window and follow the story.

**Rollback:** in Vercel, open the previous deployment and promote it. **Take it down:** delete the project.

The `Content-Security-Policy` allows the one inline script in `index.html` by its hash. If that script changes, `serve.mjs` (and CI) stops and prints the new hash.

**What it does not show:** the real API, Postgres rules, queues and Stripe. Those run locally and in CI, and need the targets below to be public.

## Targets (the hosted API, later)

| Piece | Choice | Fallback | Why |
|---|---|---|---|
| Web (`apps/web`, Vite SPA) | **Cloudflare Pages** | Vercel Hobby | Git integration gives a preview URL per PR/branch; static SPA needs no server; generous free bandwidth. Vercel Hobby is fine too (non-commercial demo). |
| API (`apps/api`, NestJS + BullMQ workers) | **Render** free web service | Koyeb free instance | Native Node build or Dockerfile, health-check path, deploy hooks, one-click rollback. |
| Postgres | **Neon** free | none | Serverless Postgres 16, pooled + direct URLs, branching (usable for PR preview DBs later). |
| Redis | **Upstash** free (Redis with TLS) | none | Free tier; works with BullMQ via the `rediss://` URL. The API refuses to boot in production on a `redis://` URL. Local, CI and the load-balanced stack all use `redis:7-alpine` (Dependabot ignores Redis majors); keep Upstash on a 7.x-compatible endpoint with `noeviction`. |

```
 browser ──► Cloudflare Pages (static, per-PR previews)
               │  VITE_API_URL
               ▼
            Render: NestJS API + BullMQ worker ──► Neon (pooled DATABASE_URL)
               │                                └► Upstash Redis (REDIS_URL, TLS)
 GitHub Actions deploy job ──► prisma migrate deploy (Neon DIRECT_URL) ──► Render deploy hook ──► GET /health
```

## Pipeline (to build in Phase 1 for web, Phase 2 for API)

`ci.yml` stays as is (lint, typecheck, unit in parallel, then build and integration). A separate `deploy.yml` runs **only on push to `main` after CI passes** (`workflow_run` on CI filtered to `event == 'push'`, `head_branch == 'main'` and `conclusion == 'success'`, checking out `workflow_run.head_sha`; never `pull_request_target`, never a PR head), inside a GitHub `environment: production` so its secrets are scoped and can require approval.

1. **Web previews:** Cloudflare Pages Git integration builds every PR (build command `pnpm --filter web build`, output `apps/web/dist`, env `VITE_API_URL`). No GitHub token or workflow needed for previews. The SPA needs a `_redirects` file (`/* /index.html 200`) owned by frontend.
2. **Migrate (deliberate step):** `pnpm db:migrate:deploy` from the deploy job with `DIRECT_URL` / `DATABASE_URL` from the `production` environment. It runs **before** the new API version goes live and **never** on app start. Render's own pre-deploy command is a paid feature, which is why this lives in Actions.
3. **Deploy API:** `curl -fsS -X POST "$RENDER_DEPLOY_HOOK_URL"` (Render auto-deploy turned off so a deploy can only happen after migrations).
4. **Verify:** poll `GET $API_URL/health` until 200 with a ~3 minute budget (covers a cold start), then fail the job if not healthy.
5. **E2E on preview** (Phase 1+): Playwright against the PR preview URL from the Cloudflare Pages deployment status.

Migrations must be **expand/contract** (add column, backfill, deploy code, drop later). Then the previous API version still works against the new schema, which is what makes the rollback below safe.

## Hosted API environment (Render env vars)

| Name | Value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Fail-closed boot: placeholder secrets refused, `/docs` off, SEC-08 boot check. Without it a host accepts weak config. |
| `TRUST_PROXY` | `1` | One platform proxy in front. Wrong values let clients spoof `X-Forwarded-For` (rate limits, audit IPs). |
| `DATABASE_URL` | Neon pooled URL for `dispatchly_api` | Not the owner. Set its password once: `ALTER ROLE dispatchly_api PASSWORD '<generated>'` (see `prisma/README.md`). |
| `REDIS_URL` | Upstash `rediss://` URL | TLS required in production. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | two separate `openssl rand -base64 48` values | Refresh must differ from access. |
| `QUEUE_WORKER_ENABLED` | `true` on the one hosted instance | The worker runs inside the API process (lead routing, delayed SLA reassign, sweep). Free tier is one instance, so leave `true`. If the API is ever scaled out, set `false` on the extra replicas. |
| `OPENAPI_ENABLED` | empty | `/docs` must 404 in production. |

**Post-deploy smoke (deploy job, to add when the deploy workflow exists):** `GET /health` 200 (waits out the cold start), `GET /health/ready` 200 (DB and Redis), `GET /docs` 404.

## Load balancing and rate limiting

**Local / self-host (built):** `pnpm lb:up`, `pnpm lb:smoke`, `pnpm lb:down` (`docker-compose.lb.yml`, `deploy/lb/`). nginx on `127.0.0.1:8088` in front of 2 API replicas (`LB_API_REPLICAS`) and 1 queue worker; only nginx publishes a port; migrations run as their own step before the API starts.

| Concern | Setting |
|---|---|
| Why nginx, not Caddy | `limit_req` / `limit_conn` are built in; Caddy needs a rate-limit plugin and a custom build. Trade-off: open-source nginx has only passive health checks (Caddy also has active ones). |
| Upstream health | 3 failures remove a replica for 10 s; DNS is re-resolved every 5 s; each container has a liveness `HEALTHCHECK` (Docker reports it, does not restart on it). |
| Retries | Connection errors and timeouts only, one other replica, POST/PATCH never re-sent. Known gap (seen in CI): when a replica disappears and DNS is re-read while a request is waiting on it, and only one replica remains, that request gets 504 with no retry. Window of a few seconds per removal. |
| Client address | nginx **overwrites** `X-Forwarded-For` with the peer address; API `TRUST_PROXY=1`. With another proxy or TLS terminator in front of nginx, configure nginx `real_ip` for that proxy's address only (do not just raise `TRUST_PROXY`). On Docker Desktop all local clients appear as one gateway address. |
| Limits | Body 32 KB, header/body read 10 s, upstream read 35 s, 50 connections per address. |
| Edge rate limit | Per address: 20 r/s (burst 40) overall, login 30/min (burst 10), public `POST /leads` 20/min (burst 5). `/health` exempt. Answers 429 `edge_rate_limited` with `Retry-After`. These nginx responses carry no CORS headers, so a browser sees a network error; keep the edge looser than the API. |
| Queue worker | API replicas run `QUEUE_WORKER_ENABLED=false`; the separate `worker` service runs `true` and gets no traffic. Scaling `api` never changes how many processes consume the queue. |
| TLS | None locally (`NODE_ENV=test`, plain `redis://`). A real host needs TLS in front, a `rediss://` Redis and `LB_NODE_ENV=production`. |

**Free hosting:** the platform's own proxy is the load balancer and TLS terminator, and a free Render or Koyeb service runs a **single instance** (horizontal scaling is a paid feature; check current plan limits). So hosted: no nginx, `TRUST_PROXY=1`, `QUEUE_WORKER_ENABLED=true`, health check path `/health`, and the API's in-app limits are the only rate limit. Verify the hop count after the first deploy (send a forged `X-Forwarded-For`; the limit bucket must not change). Do not run this compose stack as if it were the hosted setup.

**Shared limiter (done, backend):** all API limits are counted in Redis (`RATE_LIMIT_STORE=redis`, the default), so replicas enforce one limit. Every replica must share the same `REDIS_URL`, `QUEUE_PREFIX` and `JWT_REFRESH_SECRET` (counter keys derive from them). `RATE_LIMIT_STORE=memory` is for tests and one local instance only. When Redis is down: public lead intake answers 503, other limits count per instance, one warning per outage; the API still boots and `/health/ready` answers 503.

## Stripe webhook (Phase 4b, test mode)

- Endpoint: `POST $API_URL/webhooks/stripe`, one signing secret per endpoint. Subscribe the event types in `STRIPE_HANDLED_EVENT_TYPES` (`packages/shared/src/payments.ts`).
- The body must reach the API unchanged, up to 256 KB. The nginx stack has its own `location = /webhooks/stripe` for this (32 KB everywhere else). Verify on the hosted proxy with a test event after the first deploy.
- PR previews leave payments off (both keys empty): their URLs change, so they cannot keep a registered endpoint.
- Cold start: a spun-down free instance can miss Stripe's delivery timeout. Stripe retries failed deliveries, so expect delayed payment status, not lost events. Keep the `/health` ping on during demo hours.
- Turning payments off: empty both Stripe keys and redeploy. Payment routes then answer 503 `payments_unavailable`.

## Health endpoint contract (backend)

- `GET /health` (liveness): 200 `{ "status": "ok" }`, no DB call, fast. Used by Render's health check and the uptime ping, so it must not wake Neon on every ping.
- `GET /health/ready` (readiness): checks DB (`SELECT 1`) and Redis (`PING`), 503 if either fails. Used by the deploy job's final verify.

## Cold starts

| Service | Behaviour on free tier | Handling |
|---|---|---|
| Render | Spins down after ~15 min without traffic; first request takes up to ~1 min. BullMQ workers in the same process stop too, so delayed jobs (SLA reassign) fire late. | Web shows a "waking the demo server" state when the first API call is slow (frontend). Deploy verify waits up to 3 min. Optional uptime ping on `/health` every 10–14 min during demo hours (one service awake 24/7 is still within the monthly free instance hours, but check current limits). |
| Neon | Compute suspends after ~5 min idle; resume adds a short delay (sub-second to a few seconds). | Prisma connect timeout ≥ 10 s; `/health` does not touch the DB so pings don't keep Neon awake. |
| Upstash | No cold start, but the free tier caps commands. BullMQ polls Redis constantly and can use up a free quota. When Render spins the API down the worker stops with it; delayed SLA jobs then run when the API wakes (the sweep job is the safety net), so an SLA reassign can be late on the free tier. `/health/ready` PINGs Redis, so it counts against the quota: use only `/health` for uptime pings. | Backend: one worker, larger `drainDelay` / `stalledInterval`, no repeatable jobs at high frequency. Watch the Upstash usage graph after first deploy. **Budget:** the rate limiter costs 2 Redis commands per signed-in request and 1 per public request, on top of BullMQ's idle polling. Upstash's free tier has been 500K commands per month (unverified, confirm on the pricing page): that is at most about 250K signed-in requests a month before any BullMQ traffic, so a demo is fine but a load test or a public launch is not. If the quota is hit, Redis commands fail: public intake answers 503. Fallback: `RATE_LIMIT_STORE=memory` on the single free instance (no shared limit needed with one replica). |
| Cloudflare Pages | Static CDN, no cold start. | none |

## Required secrets (where they live)

Nothing below is ever committed. `.env.example` documents names only.

| Name | Store | Used by |
|---|---|---|
| `DATABASE_URL` (Neon pooled) | Render env vars; GitHub `production` environment secret | API runtime; deploy migrate step |
| `DIRECT_URL` (Neon direct) | GitHub `production` environment secret (Render too if Prisma config needs it at runtime) | `prisma migrate deploy` |
| `REDIS_URL` (Upstash `rediss://`) | Render env vars | API + workers |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Render env vars | API (two different generated values) |
| `NODE_ENV=production`, `TRUST_PROXY=1`, `QUEUE_WORKER_ENABLED`, `JWT_REFRESH_TTL_DAYS`, `LOGIN_DEFAULT_COMPANY_SLUG` | Render env vars (not secret) | API (see Hosted API environment) |
| `STRIPE_SECRET_KEY` (`sk_test_` or `rk_test_` only), `STRIPE_WEBHOOK_SECRET` (`whsec_`) | Render env vars | API (Phase 4b). Both empty = payments off |
| `PAYMENT_RETURN_URL` (required with the Stripe keys), `STRIPE_WEBHOOK_TOLERANCE_SECONDS` (optional) | Render env vars (not secret) | API (Phase 4b) |
| `RESEND_API_KEY` (optional) | Render env vars | API |
| `CORS_ORIGINS` | Render env vars (not secret) | API: production web URL + the Pages preview domain pattern |
| `VITE_API_URL` | Cloudflare Pages env vars (not secret, it ships in the bundle) | Web build |
| `RENDER_DEPLOY_HOOK_URL` | GitHub `production` environment secret | deploy job |
| `API_URL` | GitHub `production` environment variable (not secret) | deploy verify, uptime ping |

CI itself needs **no** repository secrets: service containers use throwaway credentials and `GITHUB_TOKEN` is read-only.

## Rollback

| Layer | How | Time |
|---|---|---|
| Web | Cloudflare Pages dashboard: Deployments → previous production deployment → "Rollback to this deployment". (Vercel: "Promote to Production" / `vercel rollback`.) | seconds |
| API | Render dashboard: service → Events/Deploys → previous successful deploy → "Rollback". Or `git revert` the commit on `main` and let the pipeline redeploy. | 1–3 min |
| Database | Prisma has no down migrations. With expand/contract, the previous API version runs fine on the newer schema, so **roll back code, not schema**. If a migration itself corrupted data: Neon point-in-time restore into a new branch, verify, then switch `DATABASE_URL`/`DIRECT_URL` to it (free-tier history window is short, check it). Then write a forward-fix migration. | minutes |
| Demo data | `SEED_ANCHOR=today ALLOW_REMOTE_RESET=1 pnpm --filter @dispatchly/db reseed` with the demo DB's owner URL. It **empties that database first**. | minutes |

After any rollback: mark the bad commit with a `git revert` on `main` so the next deploy does not ship it again.

## Branch protection (to set on GitHub, manual)

Not applied by this PR (needs an admin click, and should wait until CI has passed once on `main`):
- Protect `main`: require a pull request, require status checks **`ci-ok`** and **`secret-scan`**, plus **`dependency-review`** (pnpm audit); require branches up to date; block force pushes and deletions.
- Settings → Code security: keep secret scanning + push protection on (already enabled), enable Dependabot alerts and security updates (security updates are currently disabled).
