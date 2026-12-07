# Phases: detailed breakdown

Companion to `docs/PLAN.md` (summary) and `SPEC.md` (what). Roles run **in the order listed**; each files a report and hands off per `docs/WORKFLOW.md`.

**Global rules for every phase**
- One PR per role per phase, **based on `main`** (no stacked PRs). Contract changes (`prisma/`, `packages/shared`) merge first, in their own small PR.
- A phase is done only when its **exit checklist** is fully ticked and QA has signed off.
- `SPEC §7` demo-story steps in brackets show what the phase unlocks.

---

## Phase 0: Foundation and contract
**Goal:** a repo where every role can start in parallel without colliding.
**Unlocks:** nothing visible; everything depends on it.

| Order | Role | Tasks |
|---|---|---|
| 1 | db | Prisma schema v1 (Company, City, Service, User, Customer, Lead, Campaign, Quote, Booking, Job, JobAssignment, Invoice, Payment, CommissionRule, AuditLog). Enums, indexes, RLS policies for tenant and city scoping. Deterministic fictional seed: 4 cities, 6 services, ~25 staff, ~300 leads and jobs. Reset script. |
| 2 | backend | Align `packages/shared` Zod schemas with the Prisma schema. `nest new` in `apps/api`: config, health endpoint, Prisma module, global validation, OpenAPI at `/docs`. |
| 3 | devops | CI green on PRs (lint, typecheck, unit). Docker compose for Postgres and Redis. `.env.example` complete. Branch protection notes. |
| 4 | qa | Test harness: Vitest config, test DB strategy, first RLS test (city A cannot read city B). |
| 5 | security | Review schema, RLS and CI permissions. |

**Exit checklist**
- [ ] `pnpm install && pnpm dev` starts API and DB locally from a clean clone
- [ ] Seed runs and resets cleanly; data is fictional only
- [ ] RLS test proves cross-city reads fail
- [ ] CI passes on `main`
- [ ] Contract documented: every shared schema has an owner and a comment

---

## Phase 1: App shell and mock API
**Goal:** the best-looking, clickable skeleton, with no backend dependency.
**Unlocks:** the design language for everything after.

| Order | Role | Tasks |
|---|---|---|
| 1 | frontend | `pnpm create vite` in `apps/web`; Tailwind v4, shadcn/ui, TanStack Query/Table, React Hook Form + Zod. Design tokens (colour, type, spacing, dark mode). App shell: sidebar, top bar, ⌘K palette, breadcrumbs. **Role switcher** (Admin, City manager, Staff, Subcontractor) driving what each role sees. MSW mock layer fed by the seed data, persisted in localStorage, behind a typed `api.*` module so it can be swapped for the real API. |
| 2 | qa | Playwright set-up; smoke test: each role lands on the right home screen and sees the right nav. |
| 3 | security | Client-side review: token storage plan, env handling, no secrets in bundle. |
| 4 | devops | Preview deploy on Vercel/Cloudflare Pages for every PR. |

**Exit checklist**
- [ ] All four roles selectable; nav and routes differ per role
- [ ] Every screen stub has loading, empty, error and permission-denied states
- [ ] Keyboard navigation and WCAG AA contrast pass; works at phone width
- [ ] Preview URL works for a PR

---

## Phase 2: Leads, routing and customers  [demo steps 1–3]
**Goal:** a lead arrives, is routed, and breaches an SLA visibly.

| Order | Role | Tasks |
|---|---|---|
| 1 | db | Lead source and attribution fields, routing-decision log, SLA timestamps, customer dedupe constraints, timeline events. |
| 2 | backend | Public `POST /leads` (rate-limited, validated). Routing engine as pure functions: city → service → capacity → weighted round-robin; explanation string per decision. BullMQ delayed job for SLA reassign. Customer dedupe/merge. Auth + role/city guards. Audit log interceptor. |
| 3 | frontend | Public booking form with UTM and `gclid`/`fbclid` capture. Lead inbox (live updates, SLA countdown, routing reason, one-click reassign). Customer page with unified timeline. Switch from mock to real endpoints for these modules. |
| 4 | qa | Unit: routing rules (ties, no capacity, off-hours), SLA reassign, dedupe. E2E: form → inbox → reassign. Negative: manager A cannot open manager B's lead. |
| 5 | security | Public form abuse (spam, injection, rate limit), IDOR on lead and customer routes, GDPR export and delete. |
| 6 | devops | Redis in CI; deploy API with health check; document cold-start handling. |

**Exit checklist**
- [ ] Lead from an ad URL keeps its attribution through to the customer record
- [ ] Routing decision is logged and visible; SLA breach reassigns and notifies
- [ ] Duplicate phone/email merges instead of creating a second customer
- [ ] Cross-city access denied (API and RLS)

---

## Phase 3: Booking, scheduling and jobs  [demo steps 4–6]
**Goal:** quote accepted, booking scheduled, crew completes the job.

| Order | Role | Tasks |
|---|---|---|
| 1 | db | Booking, availability, time off, service area, job checklist and photo tables; conflict-check indexes. |
| 2 | backend | Quote create/accept flow. Availability and conflict detection (double-booking, hours, area, travel buffer). Job state machine (`SCHEDULED → IN_PROGRESS → DONE`), checklist rule. Crew suggestion (nearest, free, best rated). Signed upload URLs for photos. Staff vs subcontractor visibility rules. |
| 3 | frontend | Day/week calendar with drag-and-drop and conflict warnings. Job board (kanban). **Mobile-first crew view**: today's jobs, checklist, photos, start/finish. Customer-facing quote page. |
| 4 | qa | Unit: conflict detection, state machine, crew suggestion. E2E: quote accepted → booked → dragged → completed. Negative: subcontractor cannot see pricing or other crews. |
| 5 | security | Upload validation (type, size), signed URL scope, subcontractor data exposure. |

**Exit checklist**
- [ ] Double-booking is impossible, not just warned about, unless a manager overrides with a reason
- [ ] `DONE` blocked until the checklist is complete
- [ ] Crew view is usable one-handed on a phone width
- [ ] Subcontractor view contains no internal pricing or payroll data

---

## Phase 4: Money: invoices, payments, commission  [demo steps 7–9]
**Goal:** job to cash to commission, fully traceable.

| Order | Role | Tasks |
|---|---|---|
| 1 | db | Invoice, line, payment, refund, commission rule (effective dates), pay run, payroll line (FK to job), review tables. Integer money only. |
| 2 | backend | Pure invoice-total function (lines + tax − discount, deposits). Stripe test Checkout/payment links; **verified, idempotent** webhooks. Reconciliation job and mismatch flags. Commission calculator (tiers, per service/role) driven by rule data. Pay run builder. Notification triggers through BullMQ to a sent-messages log. Review request flow with private-feedback-first. |
| 3 | frontend | Quote → invoice → pay screens with a printable preview. Reconciliation view. Commission rules editor and pay run statements with drill-down to jobs. Message template editor with preview. Review inbox and low-score alert. |
| 4 | qa | Unit: totals (rounding, tax, discount, deposit), commission tiers and effective dates, webhook idempotency (replay same event twice). E2E: pay an invoice, see reconciliation match, see commission appear. |
| 5 | security | Payment path: signature verification, replay, amount tampering, test keys only, no card data stored. Payroll visibility by role. |
| 6 | devops | Webhook endpoint in preview; secrets in platform store; migration step in deploy. |

**Exit checklist**
- [ ] Same webhook delivered twice changes nothing
- [ ] Every payout line links back to the jobs that produced it
- [ ] Changing a commission rule affects only jobs after its effective date
- [ ] No money value is ever a float anywhere in the code or the schema

---

## Phase 5: Insight and dashboards  [demo steps 10–11]
**Goal:** the screen that sells the project: which city, service and campaign makes money.

| Order | Role | Tasks |
|---|---|---|
| 1 | backend | Aggregate endpoints (revenue, conversion, response time, utilisation, SLA breaches, ROAS per campaign), indexed and cached. Campaign spend import (CSV) and offline-conversion export. |
| 2 | db | Review query plans for the dashboard; add indexes or materialised views where `EXPLAIN` shows need. |
| 3 | frontend | Owner dashboard, marketing (ROAS) view, operations view, money view. Filters by city, service and period. CSV export on every table. Polished chart system (`dataviz`). |
| 4 | qa | Unit: aggregation correctness against known seed data. E2E: role switch shows only permitted data. Visual and accessibility pass. |
| 5 | security | Aggregate endpoints cannot leak other cities' totals. |

**Exit checklist**
- [ ] Dashboard numbers match hand-calculated totals from the seed
- [ ] A city manager's dashboard contains only their city
- [ ] Dashboard loads fast on seeded data (no unindexed scans)

---

## Phase 6: Ship and showcase
**Goal:** a reviewer can understand and love it in five minutes.

| Order | Role | Tasks |
|---|---|---|
| 1 | devops | Production deploy on free tiers; health checks; uptime ping for cold starts; rollback notes; demo reset on a schedule or button. |
| 2 | frontend | Demo landing screen with one-click "Log in as Admin / City manager / Staff"; guided tour of the demo story. |
| 3 | qa | Full demo-story E2E (`SPEC §7`, all 11 steps) green against the deployed demo. |
| 4 | security | Final pass: OWASP checklist, dependency and secret scan, confirm test keys and fictional data only. |
| 5 | (any) | README with architecture diagram, data model, decisions and trade-offs; 2–3 minute walkthrough video; screenshots. |

**Exit checklist**
- [ ] Public URL works for a stranger with no setup
- [ ] Demo story runs end to end in under 3 minutes
- [ ] README explains the architecture and why each choice was made
- [ ] No real person, company, branding or secret anywhere in the repo or history

---

## Suggested pace (one developer, roles run by agents)

| Phase | Rough size |
|---|---|
| 0 Foundation | 2–3 days |
| 1 Shell + mock | 3–4 days |
| 2 Leads | 4–5 days |
| 3 Booking + jobs | 5–6 days |
| 4 Money | 5–6 days |
| 5 Insight | 3–4 days |
| 6 Ship | 2–3 days |

About 4–5 weeks. These are estimates. Cut Phase 5 scope before cutting Phase 2 or the demo story.
