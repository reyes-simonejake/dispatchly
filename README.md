# Dispatchly

Multi-city CRM and operations platform for service businesses: lead routing, booking, job dispatch, invoicing, commissions and analytics.

**Stack:** React · TypeScript · Tailwind · shadcn/ui · NestJS · PostgreSQL · Prisma · BullMQ · Stripe (test mode)

> Status: scaffold. See [`docs/PLAN.md`](docs/PLAN.md) for the roadmap and [`docs/WORKFLOW.md`](docs/WORKFLOW.md) for how the work is organised.

## Getting started
```bash
nvm use
pnpm install
cp .env.example .env
pnpm dev
```

## Repo map
| Path | What |
|---|---|
| `apps/web` | Admin, manager and staff app |
| `apps/api` | REST API |
| `packages/shared` | Zod schemas and types shared by web and api |
| `prisma` | Schema, migrations, seed |
| `e2e` | Playwright tests |

All demo data is fictional.
