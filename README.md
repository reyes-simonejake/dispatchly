# Dispatchly

Multi-city CRM and operations platform for service businesses: lead routing, booking, job dispatch, invoicing, commissions and analytics.

**Stack:** React · TypeScript · Tailwind · shadcn/ui · NestJS · PostgreSQL · Prisma · BullMQ · Stripe (test mode)

> Status: scaffold. See [`docs/PLAN.md`](docs/PLAN.md) for the roadmap and [`docs/WORKFLOW.md`](docs/WORKFLOW.md) for how the work is organised.

## Getting started
```bash
nvm use
pnpm install
cp .env.example .env
# The API refuses to start with an empty or placeholder secret. Generate one and paste it
# after JWT_ACCESS_SECRET= in .env (do this before pnpm dev):
openssl rand -base64 48
pnpm services:up          # Postgres 16 and Redis in Docker (needed for the API, not for the web app alone)
pnpm dev
```

The web app on its own needs no `.env` and no backend: it runs on its in-browser mock API.
Only `.env.example` is committed. Anything named `VITE_*` ends up in the browser bundle, so never put a secret in one.

## Repo map
| Path | What |
|---|---|
| `apps/web` | Admin, manager and staff app |
| `apps/api` | REST API |
| `packages/shared` | Zod schemas and types shared by web and api |
| `prisma` | Schema, migrations, seed |
| `e2e` | Playwright tests |

All demo data is fictional.
