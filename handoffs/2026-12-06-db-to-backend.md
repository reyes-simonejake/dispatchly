# db → backend
**Task:** wire the Prisma client, RLS session context and new schema into `apps/api`; align `packages/shared` with the schema.
**Why:** authorization is enforced in Postgres RLS, which only works if every request sets the session variables and connects as the non-owner role.
**Exact change needed:**
1. Dependency on workspace package `@dispatchly/db` (prisma/). `DATABASE_URL` for the API must use the `dispatchly_app` login (not the owner). Migrations/seed use the owner URL.
2. Prisma module: wrap each request in `prisma.$transaction` and first run
   `SELECT set_config('app.company_id',$1,true), set_config('app.user_id',$2,true), set_config('app.role',$3,true), set_config('app.city_ids',$4,true)` (comma-separated city uuids from `user_cities`; `''` for none). Details in `prisma/README.md`. Values only from the verified token. Role `SYSTEM` is for webhooks, BullMQ workers and public lead intake only; never accept it from a client. Public intake: use SYSTEM with the company resolved from the widget key.
3. Login: call `SELECT * FROM app_login_lookup(companyId, email)` before a session exists (returns id, role, active, passwordHash, totpSecretEnc). Refresh-token storage is not modelled; ask db for a `RefreshToken` table if you want it in Postgres.
4. `audit_logs` is insert + (admin all / others own rows) select; UPDATE/DELETE are denied. Write audit rows in the same transaction as the change.
5. Expect DB errors (SQLSTATE 23514 check_violation) for: job DONE with open checklist, job PAID without a SUCCEEDED payment, lead attribution change, lead past NEW without assignee/slaDueAt, bad invoice/quote totals. Map them to 409/422. Compute totals with the shared pure function so they pass the CHECKs.
6. Webhook idempotency: insert/update Payment keyed on `providerEventId` (unique) and `(companyId, providerRef)`.
7. Subcontractors can UPDATE assigned jobs at row level only; restrict updatable fields in the API (status, startedAt, completedAt, notes).
8. JSON shapes: `quotes.lines` = `[{priceItemId, description, qty, unitPriceMinor, totalMinor}]`; `commission_rules.tiers` = `[{fromMinor, toMinor|null, rateBps}]`; `lead_routing_decisions.detail` free-form.
9. `packages/shared`: Role, LeadStatus, JobStatus, LeadSource.channel already match the DB enums. Add enums for QuoteStatus, BookingStatus, InvoiceStatus, PaymentStatus, PaymentMethod, Recurrence as needed. Lead needs `utm*`/`referrer` fields if the form should send them (DB has utmSource/Medium/Campaign/Term/Content, referrer).
**Acceptance:** `pnpm --filter @dispatchly/db seed` then an API request as a CITY_MANAGER returns only that city's leads; as SUBCONTRACTOR returns 403/empty for leads and invoices.
**Link:** roles/db/reports/2026-12-06-schema-v1.md
