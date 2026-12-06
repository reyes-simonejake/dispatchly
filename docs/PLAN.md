# Dispatchly: development plan

Multi-city CRM and operations platform for service businesses. Demo data is fictional. The product is generic and carries no real company's branding.

**Goal:** a deployed, clickable demo that tells one story end to end:
> A lead arrives from a Google Ad in one city, is auto-assigned, becomes a booking, a job goes to a cleaner, the invoice is paid, the commission is calculated, and the dashboard shows which campaign made money.

## Stack
React + TypeScript + Vite + Tailwind + shadcn/ui + TanStack Query/Table · NestJS · PostgreSQL (Neon) + Prisma · Redis + BullMQ (Upstash) · Stripe test mode · pnpm + Turborepo · GitHub Actions. Free tiers only.

## Phases

Every phase ends with a merged PR **based on `main`** (no stacked PRs).

| # | Phase | Output | Roles (in order) |
|---|---|---|---|
| 0 | Scaffold + contract | Monorepo, `packages/shared` schemas, Prisma schema v1, seed (4 cities, 6 services, ~25 staff, ~300 leads/jobs) | db → backend → devops |
| 1 | Shell + mock API | App shell, role switcher, design tokens, MSW mock layer with seed data | frontend → qa |
| 2 | Leads | Public booking form with UTM capture, lead inbox, routing engine, SLA reassign (BullMQ) | db → backend → frontend → qa → security |
| 3 | Bookings and jobs | Calendar, drag-and-drop dispatch, job board, staff vs subcontractor | db → backend → frontend → qa |
| 4 | Money | Quote → invoice → Stripe test payment → reconciliation, commission rules as data | db → backend → frontend → qa → security |
| 5 | Insight | Dashboard: revenue, conversion and ROAS by city, service, campaign | backend → frontend → qa |
| 6 | Ship | Deploy, demo-user switcher, reset script, README, 2–3 min walkthrough video | devops → qa → security |

Phase 1 runs the frontend against a mock API so the UI is never blocked on the backend. Each module switches to the real endpoint when its backend phase merges.

## Definition of done (every PR)
- Typecheck, lint and unit tests pass in CI.
- Role report written in `roles/<role>/reports/`.
- QA has signed off (tests added, negative cases for RBAC and city scoping).
- Security has reviewed anything touching auth, payments, uploads or personal data.
- No secrets, no real people or company names in code, seed or docs.

## Out of scope for the demo
Real payroll and tax rules, real SMS (log to a table instead), real ad-platform APIs (mock the offline conversion export), mobile app.
