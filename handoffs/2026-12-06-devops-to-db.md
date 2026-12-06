# devops → db
**Task:** Align `@dispatchly/db` scripts and roles with the CI and deploy pipeline.
**Why:** CI's integration job and the future deploy job call fixed script names; RLS tests need a role that RLS actually applies to.
**Exact change needed:**
1. In the prisma workspace package, add `"db:migrate:deploy": "prisma migrate deploy"`. CI runs it before `test:integration`; deploy runs it before the API goes live. Never run migrations on app start.
2. Use `DATABASE_URL` for runtime (Neon pooled) and `DIRECT_URL` for migrations (Neon direct). Both are already in `.env.example` and passed through by Turbo.
3. If `prisma/` becomes a workspace package, `pnpm-workspace.yaml` needs `- "prisma"`. Tell devops if pnpm blocks Prisma's install/build scripts (pnpm 12 only runs allowlisted dependency build scripts); devops owns the root config and will add the allowlist.
4. In a migration, create an application role that is not a superuser, not the table owner and has no `BYPASSRLS`, with the grants the API needs (or use `FORCE ROW LEVEL SECURITY`). Locally and in CI the connecting user `dispatchly` is a superuser, and on Neon the default role owns the tables, so without this, RLS would not apply to them.
5. Keep migrations expand/contract (backward-compatible with the previous API version). Rollback relies on that (`roles/devops/deploy-plan.md`).

**Acceptance:** `pnpm db:migrate:deploy` from root applies migrations against `pnpm services:up` Postgres; the qa RLS test connects as the app role.
**Link:** roles/devops/reports/2026-12-06-phase0-ci.md
