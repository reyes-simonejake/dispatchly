# Dispatchly

Multi-city CRM and operations platform for service businesses (demo data: a fictional cleaning company). pnpm + Turborepo monorepo.

## Read first
- `SPEC.md`: what we are building (modules, roles, rules, demo story)
- `docs/PLAN.md`: phase summary and definition of done
- `docs/PHASES.md`: per-phase tasks by role, in order, with exit checklists
- `docs/WORKFLOW.md`: roles, ownership, handoffs, report format
- `roles/<role>/WORKFLOW.md`: the step-by-step for the role you are acting as

## Layout
```
apps/web        React + TS + Tailwind + shadcn/ui      (frontend)
apps/api        NestJS                                 (backend)
packages/shared Zod schemas and types: the contract    (backend owns)
prisma/         schema, migrations, seed               (db)
e2e/            Playwright                             (qa)
.github/        CI/CD                                  (devops)
roles/          per-role workflow + reports
handoffs/       cross-role requests
```

## Rules
- Act as ONE role per task and stay inside its owned files (see `docs/WORKFLOW.md`).
- Invoke roles as agents: `role-frontend`, `role-backend`, `role-db`, `role-qa`, `role-devops`, `role-security`.
- Money is integer minor units. Timestamps are UTC. Statuses are enums.
- Authorization is enforced in the API and in Postgres RLS, never only in the UI.
- No secrets in git. `.env.example` is the only env file committed.
- Fictional data only. No real people, companies or branding.
- Base every PR on `main`. No stacked PRs.
- Free-tier services only. Stripe test mode only.
