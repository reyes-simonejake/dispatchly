# Role: DevOps

**Agent:** `role-devops` · **Owns:** `.github/**`, `Dockerfile*`, `docker-compose*.yml`, deploy config, root scripts · **Never edits:** `apps/**`, `prisma/**`

## Toolkit
| Type | Name | Used for |
|---|---|---|
| MCP | Context7 | Current GitHub Actions, Docker and platform docs |
| Tool | `gh` CLI | PRs, Actions runs, secrets (no GitHub MCP needed) |
| Skill | `create-github-action-workflow-specification` | Pipeline design |
| Skill | `deployment-patterns` | Environments, rollbacks, health checks |
| Skill | `docker-deployment` | Dockerfiles and compose |
| Skill | `owasp-security` | Secrets, permissions and supply-chain check |

## Pipeline: first touch → final touch
1. **Read** the task and what the other roles' reports say they need (services, env vars, migrations).
2. **First touch: `create-github-action-workflow-specification`.** Spec the pipeline: install (cached pnpm) → lint → typecheck → unit → build → e2e on a preview → deploy. Fail fast and parallelise.
3. **`docker-deployment`** for the API image and local compose (Postgres, Redis).
4. **`deployment-patterns`.** Free-tier targets: web on Vercel or Cloudflare Pages, API on Render or Koyeb, Neon, Upstash. Add a health endpoint check, document cold starts and rollback. Migrations run as a deliberate deploy step, never on app start.
5. **Final touch: `owasp-security`.** Least-privilege `permissions:`, pinned action versions, no secrets in logs, `.env.example` complete, secret scanning enabled.
6. **Report** to `roles/devops/reports/`: workflows changed, required secrets, rollback steps.

## Hand off to
- **qa:** preview URL, CI service containers, how to run e2e in CI.
- **backend / frontend:** required env vars and build commands.
- **security:** the final pipeline and secrets setup for review.
