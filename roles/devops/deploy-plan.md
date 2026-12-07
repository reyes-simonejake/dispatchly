# Deploy plan (free tier)

Owner: devops. Status: **plan only**. No accounts created, nothing deployed. Free-tier limits change often, so check each provider's pricing page before relying on a number below.

## Targets

| Piece | Choice | Fallback | Why |
|---|---|---|---|
| Web (`apps/web`, Vite SPA) | **Cloudflare Pages** | Vercel Hobby | Git integration gives a preview URL per PR/branch; static SPA needs no server; generous free bandwidth. Vercel Hobby is fine too (non-commercial demo). |
| API (`apps/api`, NestJS + BullMQ workers) | **Render** free web service | Koyeb free instance | Native Node build or Dockerfile, health-check path, deploy hooks, one-click rollback. |
| Postgres | **Neon** free | none | Serverless Postgres 16, pooled + direct URLs, branching (usable for PR preview DBs later). |
| Redis | **Upstash** free | none | TLS Redis with a free tier; works with BullMQ via `rediss://` URL. |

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

## Health endpoint contract (backend)

- `GET /health` (liveness): 200 `{ "status": "ok" }`, no DB call, fast. Used by Render's health check and the uptime ping, so it must not wake Neon on every ping.
- `GET /health/ready` (readiness): checks DB (`SELECT 1`) and Redis (`PING`), 503 if either fails. Used by the deploy job's final verify.

## Cold starts

| Service | Behaviour on free tier | Handling |
|---|---|---|
| Render | Spins down after ~15 min without traffic; first request takes up to ~1 min. BullMQ workers in the same process stop too, so delayed jobs (SLA reassign) fire late. | Web shows a "waking the demo server" state when the first API call is slow (frontend). Deploy verify waits up to 3 min. Optional uptime ping on `/health` every 10–14 min during demo hours (one service awake 24/7 is still within the monthly free instance hours, but check current limits). |
| Neon | Compute suspends after ~5 min idle; resume adds a short delay (sub-second to a few seconds). | Prisma connect timeout ≥ 10 s; `/health` does not touch the DB so pings don't keep Neon awake. |
| Upstash | No cold start, but the free tier caps commands. BullMQ polls Redis constantly and can use up a free quota. | Backend: one worker, larger `drainDelay` / `stalledInterval`, no repeatable jobs at high frequency. Watch the Upstash usage graph after first deploy. |
| Cloudflare Pages | Static CDN, no cold start. | none |

## Required secrets (where they live)

Nothing below is ever committed. `.env.example` documents names only.

| Name | Store | Used by |
|---|---|---|
| `DATABASE_URL` (Neon pooled) | Render env vars; GitHub `production` environment secret | API runtime; deploy migrate step |
| `DIRECT_URL` (Neon direct) | GitHub `production` environment secret (Render too if Prisma config needs it at runtime) | `prisma migrate deploy` |
| `REDIS_URL` (Upstash `rediss://`) | Render env vars | API + workers |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Render env vars | API |
| `STRIPE_SECRET_KEY` (`sk_test_` only), `STRIPE_WEBHOOK_SECRET` | Render env vars | API (Phase 4) |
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
| Demo data | `pnpm db:reset` (db role's reset script) against the demo DB, run manually from a `workflow_dispatch` job in Phase 6. | minutes |

After any rollback: mark the bad commit with a `git revert` on `main` so the next deploy does not ship it again.

## Branch protection (to set on GitHub, manual)

Not applied by this PR (needs an admin click, and should wait until CI has passed once on `main`):
- Protect `main`: require a pull request, require status checks **`ci-ok`** and **`secret-scan`**, plus **`dependency-review`** for PRs; require branches up to date; block force pushes and deletions.
- Settings → Code security: keep secret scanning + push protection on (already enabled), enable Dependabot alerts and security updates (security updates are currently disabled).
