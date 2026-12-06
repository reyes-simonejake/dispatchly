# Dispatchly: product spec

> Source of truth for *what* we are building. `docs/PLAN.md` says *when*; `docs/WORKFLOW.md` says *who*.
> Demo data is fictional. The product is generic and carries no real company's name or branding.

## 1. Vision

Dispatchly is a **multi-city CRM and operations platform for service businesses** (the demo uses a fictional cleaning company). It follows the money from the first ad click to the last payout:

```
Ad / website ─► Lead ─► Quote ─► Booking ─► Job ─► Invoice ─► Payment ─► Commission / payout ─► Review
      └──────────────── every step is attributed back to the campaign that paid for it ─────────────────┘
```

The core promise: **the owner can see, per city, per service and per ad campaign, what is actually making money.** Everything else exists to make that number trustworthy.

## 2. The problem

Small and mid-size service companies run on a mix of WhatsApp, spreadsheets, a booking tool and a payment tool. As they add cities and crews:

- Leads go unanswered because nobody knows who owns them. Speed to first response decides who wins the job.
- Jobs are double-booked or sent to the wrong crew.
- Quotes, invoices and payments do not reconcile.
- Payroll and commissions are calculated by hand and disputed.
- Ad spend cannot be tied to revenue, so budget decisions are guesses.
- Generic CRMs (built for sales teams) do not model crews, subcontractors, dispatch or jobs.

## 3. Users and roles

| Role | Who | Sees | Can do |
|---|---|---|---|
| **Admin** | Owner, head office | Everything, all cities | Configure cities, services, pricing, commission rules, users; all reports |
| **City manager** | Runs one city | Own city only | Assign and reassign leads and jobs, manage local staff and schedule, approve quotes and payouts |
| **Staff** | Employed cleaner or coordinator | Own jobs and schedule | Accept, start and complete jobs, upload photos and checklists, see own earnings |
| **Subcontractor** | External crew | Own jobs only | Same as staff, plus their own invoices; never sees internal pricing, other crews or payroll |
| **Customer** (public, no login) | Books and pays | Own booking link | Request a quote, book, pay, leave a review |

Authorization is enforced in the **API and in Postgres row-level security**, never only in the UI. A city manager must not be able to read another city's data even with a hand-crafted request.

## 4. Scope: modules

### 4.1 Lead capture and attribution
- Public booking/quote form and embeddable widget.
- Captures UTM parameters, `gclid`, `fbclid`, landing page and referrer on every lead.
- Sources: website form, ad lead forms (mocked), phone and manual entry.
- Duplicate detection by phone and email; merge into one customer.

### 4.2 Automatic lead distribution
- Rules engine: route by **city → service → availability and capacity → round-robin** with weights.
- **SLA timer:** if the assignee has not made first contact within N minutes, reassign to the next eligible person and notify the manager (BullMQ delayed job).
- Every routing decision is logged ("assigned to Sam in 12s, rule: city+service+capacity") so it is explainable.
- Manual override at any time, with a reason.

### 4.3 Customer database and communication history
- One record per customer, with addresses, notes, tags and full history (leads, quotes, jobs, invoices, messages, reviews).
- Unified timeline of every call note, SMS, email and system event.
- GDPR: export and delete a customer on request.

### 4.4 Booking and scheduling
- Day and week calendar by city and by crew member; drag-and-drop to move or reassign.
- Availability, working hours, time off, travel buffer between jobs.
- Conflict detection (double-booking, outside hours, outside service area).
- Recurring bookings (weekly, fortnightly, monthly).

### 4.5 Staff and subcontractor management
- Profiles, cities and services they cover, availability, pay type.
- Subcontractors modelled separately: required documents (insurance, ID) with expiry reminders, own rates, self-billing invoices.
- Performance view: jobs done, on-time rate, average review, rework rate.

### 4.6 Job allocation and tracking
- Kanban: `SCHEDULED → IN_PROGRESS → DONE → PAID` (plus `CANCELLED`).
- Per job: checklist, before/after photos, customer signature or confirmation, time on site, notes.
- Auto-suggest the best crew (nearest, free, highest rated); manager confirms.

### 4.7 Quotes and invoices
- Quote builder from a price list (service, size, extras, add-ons, discounts, tax).
- Customer-facing quote page: accept online, converts to a booking.
- Invoice generated from a completed job; PDF-style preview; deposits and part payments.
- All money is **integer minor units**; totals are pure, unit-tested functions.

### 4.8 Payments and reconciliation
- Stripe **test mode**: Checkout / payment links, webhook-driven status.
- Webhooks verified and **idempotent**.
- Reconciliation view: invoices vs payments vs payouts; flags mismatches, refunds and chargebacks.

### 4.9 Notifications (SMS and email)
- Triggers: new lead, assignment, booking confirmed, reminder 24h and 2h before, "on the way", job complete, invoice sent, payment received, review request.
- Templates per city and service, with variables and preview.
- Demo mode: messages go to a **sent-messages log** instead of a real provider. The provider sits behind an interface so a real one can be plugged in.

### 4.10 Payroll and commission
- Commission rules stored **as data**: percentage, tiers, per service, per role, with effective dates.
- Pay run per period: jobs completed → earnings → adjustments → payout statement.
- Every number is traceable to the jobs behind it. Subcontractor payouts are separate from employee pay.
- Demo does not implement real tax or statutory payroll rules.

### 4.11 Reviews and feedback
- Automatic review request after a paid job; private feedback captured before a public review link is offered.
- Low scores raise an alert to the city manager with the job attached.

### 4.12 Reports and dashboards
- **Owner dashboard:** revenue, jobs, conversion and average response time, by city, service and period.
- **Marketing view:** spend, leads, cost per lead, conversion, revenue and **ROAS per campaign** (spend entered or imported).
- **Operations view:** utilisation, on-time rate, cancellations, SLA breaches.
- **Money view:** outstanding invoices, ageing, payouts due.
- CSV export on every table.

### 4.13 Roles, permissions and audit
- Role-based access scoped by city and department.
- Audit log on every write: who, what, before and after, when.
- 2FA for admins; argon2 password hashing; refresh-token rotation; rate limiting.

### 4.14 Integrations (mocked in the demo)
- Website: lead form, embeddable widget, landing page with attribution.
- Booking systems: webhook in and out.
- Ad platforms: **offline conversion export** (job completed + revenue back to Google Ads and Meta) as a downloadable file and a mock endpoint, so ad algorithms can optimise for paying customers.
- Accounting export (CSV).

## 5. Core domain model

```
Company ─┬─ City ─┬─ ServiceArea
         │        └─ User(role, city scope)
         ├─ Service ── PriceItem
         ├─ Customer ── Address
         ├─ Lead(source, status, assignee, slaDueAt) ──► Quote ──► Booking ──► Job
         ├─ Job ── JobAssignment(staff | subcontractor) ── ChecklistItem, Photo
         ├─ Invoice ── InvoiceLine ── Payment ── Refund
         ├─ CommissionRule ── PayRun ── PayrollLine (traces to Job)
         ├─ Message(channel, template, status)
         ├─ Review
         ├─ Campaign ── AdSpend
         └─ AuditLog
```

Every tenant table carries `companyId`; city-scoped tables also carry `cityId`. Enums for statuses. UTC timestamps. Soft delete for customer-facing records.

## 6. Key business rules

1. **A lead always has an owner and a due time.** No unowned leads; a breached SLA triggers reassignment.
2. **Routing is explainable.** Every assignment stores the rule that chose it.
3. **A job cannot be `DONE` without its checklist complete**, and cannot be `PAID` without a matching payment.
4. **Invoice total = sum of lines + tax − discount**, computed in one pure function used by API and UI.
5. **Commission is computed from the job, never typed in.** Changing a rule affects only jobs completed after its effective date.
6. **Subcontractors never see** internal pricing, other crews, customer lifetime value or payroll.
7. **Cross-city access is denied by default.** Admin grants are explicit.
8. **Webhooks are idempotent.** The same Stripe event processed twice changes nothing.
9. **Marketing attribution is immutable** once a lead is created; it is the first-touch source.

## 7. The demo story (acceptance for the whole project)

1. A visitor from a Google Ad (`gclid`, campaign "Deep clean – Leeds") submits the booking form.
2. The lead appears live in the Leeds inbox, **auto-assigned in seconds**, with the routing reason shown.
3. The assignee does not respond; the SLA timer fires and the lead is **reassigned**; the manager is notified.
4. The coordinator sends a quote; the customer accepts it online; a booking is created.
5. The manager drags the booking onto a crew member's calendar; a conflict warning appears and is resolved.
6. The crew member completes the job on a phone-sized view with photos and checklist.
7. The invoice is generated and paid through Stripe test mode; reconciliation shows it matched.
8. Commission is calculated and appears on the next pay run, traceable to the job.
9. A review request goes out; a 5-star lands.
10. The owner dashboard shows that campaign's spend, revenue and ROAS, and Leeds vs the other cities.
11. Switching the role to **City manager (Manchester)** shows none of Leeds' data.

## 8. Quality bar

- **UX:** every screen has loading, empty, error and permission-denied states. Keyboard accessible, WCAG AA contrast, responsive down to phone width, dark mode, command palette (⌘K).
- **Performance:** lists are paginated or virtualised; dashboard queries use indexes designed for the access paths; no request does slow work inline.
- **Security:** OWASP Top 10 pass; RLS tested; secrets never committed; Stripe test keys only.
- **Testing:** pure business rules fully unit-tested; one end-to-end test of the demo story; negative tests for RBAC and city scoping.
- **Operability:** health endpoint, structured logs, one-command seed and reset, documented env vars.

## 9. Non-goals (for the demo)

Real statutory payroll and tax; live SMS or ad-platform APIs; native mobile apps; custom workflow builder; multi-currency; marketplace for customers to find providers.

## 10. Open questions

- Which single country and currency should the demo use (affects tax display and phone format)?
- Is a customer portal (login to see past jobs) needed, or is a magic link per booking enough?
- Should the public landing pages (SEO) live in this repo as `apps/site`, or stay out of scope for the demo?
- Real SMS in the deployed demo, or log-only?
