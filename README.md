# Dispatchly

A CRM and operations platform for service businesses that work in several cities. The demo is an invented cleaning company. It follows the money from the first ad click to the cleaner's commission, so the owner can see which city, service and ad is really earning.

![The owner's dashboard: people waiting for a reply, money earned, jobs finished and weekly income](docs/images/dashboard.png)

| Planning the day | Which ads pay for themselves |
|---|---|
| ![A calendar with a row per cleaner](docs/images/calendar.png) | ![Cost, earnings and return for each ad](docs/images/ads.png) |

## Try it
The web app runs on its own, with a mock API inside the browser. No database, keys or sign-in.

```bash
nvm use                 # Node 22 or newer
npm install --global "$(node -p "require('./package.json').packageManager")"
pnpm install
pnpm --filter @dispatchly/web dev     # http://localhost:5173
```

Use the menu at the top right to switch between the owner, two city managers, a cleaner and a partner team.

## What it does
| Step | What happens |
|---|---|
| Inquiry | The booking form keeps the ad that brought the customer. The inquiry goes to someone free who does that work in that city, and the reason is recorded. No reply in time, and it is passed on. |
| Quote | Built from a price list, sent as a private link, accepted online. |
| Job | Drag and drop calendar. The database refuses a double booking. Cleaners tick a checklist and add photos on a phone. |
| Money | Invoices, part payments and refunds, card payments through Stripe (test mode), and a page that compares every invoice with the money that arrived. |
| Pay | Commission from rules with start and end dates. Every amount leads back to its job. |
| Results | Earnings, reply times, ad return, late starts and money owed, by city and service, with CSV downloads. |

## How it is built

```mermaid
flowchart LR
  subgraph Browser
    W["React app"]
    M["Mock API (demo only)"]
  end
  A["NestJS API + workers"]
  P[("PostgreSQL 16<br/>row-level security")]
  R[("Redis<br/>queues, rate limits")]
  S["Stripe test mode"]
  C["packages/shared<br/>Zod contract and rules"]
  W -. demo .-> M
  W -- real --> A
  A --> P
  A --> R
  A <--> S
  C --- W
  C --- M
  C --- A
```

**Stack:** React 19, TypeScript, Tailwind 4, shadcn/ui, TanStack Query · NestJS, Prisma, PostgreSQL, BullMQ, Redis · Stripe · Vitest, Playwright, GitHub Actions.

### Main records
```mermaid
erDiagram
  COMPANY ||--o{ CITY : has
  CITY ||--o{ LEAD : receives
  CAMPAIGN ||--o{ LEAD : brings
  CAMPAIGN ||--o{ AD_SPEND : costs
  CUSTOMER ||--o{ LEAD : asks
  LEAD ||--o{ QUOTE : gets
  QUOTE ||--o| BOOKING : becomes
  BOOKING ||--o{ JOB : schedules
  JOB ||--o{ JOB_ASSIGNMENT : "is done by"
  JOB ||--o{ INVOICE : "is billed on"
  INVOICE ||--o{ PAYMENT : "is paid by"
  JOB ||--o{ COMMISSION_EARNING : earns
  PAY_RUN ||--o{ PAY_STATEMENT : contains
  PAY_STATEMENT ||--o{ PAY_LINE : lists
  COMMISSION_EARNING ||--o{ PAY_LINE : "is paid on"
```

### Decisions and trade-offs
| Decision | Why | What it costs |
|---|---|---|
| City and role limits live in Postgres as well as the API | A forgotten check in the API returns nothing, not another city's data | Policies need their own tests, and some queries need care to stay fast |
| One shared contract package | The web app, the API and the mock API use the same rules and totals | A contract change touches all three at once |
| A full mock API in the browser | The demo works for a stranger, free, with no waiting | The mock has to be kept in step with the real API |
| Money in whole centavos, totals in pure functions | No rounding drift; the database checks the same sums | Amounts are converted at the edges |
| Payment messages are stored once, then handled by a worker | Stripe can send the same event twice, or out of order | A payment shows a moment later |
| Commission facts are frozen when a job is finished | A later rule or team change cannot rewrite past pay | More records for each job |

More detail: [payments](docs/PAYMENTS.md), [pay](docs/PAYROLL.md), [how each dashboard number is worked out](docs/INSIGHTS.md), [product spec](SPEC.md).

## Run everything
Needs Docker for Postgres and Redis.

```bash
cp .env.example .env
# Fill in JWT_ACCESS_SECRET and JWT_REFRESH_SECRET with two different values from:
openssl rand -base64 48
pnpm services:up
pnpm db:migrate:deploy && pnpm db:api-role:local
pnpm --filter @dispatchly/db seed
```

The seed and sign-in details are in [`prisma/README.md`](prisma/README.md); pointing the web app at the API is in [`apps/web/README.md`](apps/web/README.md).

## Tests
```bash
pnpm lint && pnpm typecheck && pnpm test
pnpm test:integration      # needs Postgres and Redis
pnpm e2e                   # browser tests on the demo
```
CI also runs the browser tests against the real API, checks the database rules, and scans for secrets and vulnerable packages.

## Not built
- Sending real texts or emails: messages go to a log.
- Review requests after a job, repeating bookings, and editing message wording.
- Wages, tax and real payouts. Stripe runs in test mode only.

## Repo map
| Path | What |
|---|---|
| `apps/web` | The app for owners, managers and cleaners, and the public pages |
| `apps/api` | REST API and background workers |
| `packages/shared` | The contract: schemas, types and business rules |
| `prisma` | Schema, migrations, sample data |
| `e2e` | Browser tests |
| `roles`, `handoffs`, [`docs/WORKFLOW.md`](docs/WORKFLOW.md) | How the work was split and reviewed |

All people, companies and places in the demo are invented.
