-- Tenant-scoped foreign keys (security review SEC-05).
--
-- Every foreign key used to be single-column ("customerId" -> customers(id)). Foreign-key checks ignore RLS, so a row
-- of company A could point at a customer, address, job or user of company B, and any code path that takes an id from
-- input became an existence oracle across tenants. Worse, jobs_status_guard (SECURITY DEFINER) looked for an invoice
-- by job id in ANY company, so company B could create an invoice and a SUCCEEDED payment for company A's job id and
-- let A's job be marked PAID.
--
-- Now every link between tenant tables is composite, like companies.defaultCityId already was:
--   ("customerId", "companyId") REFERENCES customers("id", "companyId")
-- A child can only reference a parent of its own company. Ten links that are city-scoped on both sides also carry
-- the city, so a Leeds row cannot hang off a Manchester parent:
--   job_assignments.jobId, checklist_items.jobId, invoices.jobId, invoice_lines.invoiceId, payments.invoiceId,
--   lead_routing_decisions.leadId, lead_events.leadId, quotes.leadId, jobs.addressId, customer_notes.customerId
--     -> (id, companyId, cityId) of the parent.
-- Nullable links keep their ON DELETE SET NULL, restricted to the link column ("SET NULL (col)", PostgreSQL 15+),
-- because companyId is NOT NULL and must survive. A NULL link is not checked (MATCH SIMPLE), as before.
-- Constraint names follow Prisma's convention (<table>_<cols>_fkey), so schema.prisma matches this exactly.
--
-- The migration fails (and changes nothing) if existing data already crosses a tenant or city boundary.

-- Unique keys the composite foreign keys point at. (id, companyId) for company-only links, (id, companyId, cityId)
-- where the child must also sit in the parent's city.
CREATE UNIQUE INDEX "addresses_id_companyId_key" ON "addresses"("id", "companyId");
CREATE UNIQUE INDEX "bookings_id_companyId_key" ON "bookings"("id", "companyId");
CREATE UNIQUE INDEX "campaigns_id_companyId_key" ON "campaigns"("id", "companyId");
CREATE UNIQUE INDEX "customers_id_companyId_key" ON "customers"("id", "companyId");
CREATE UNIQUE INDEX "quotes_id_companyId_key" ON "quotes"("id", "companyId");
CREATE UNIQUE INDEX "refresh_tokens_id_companyId_key" ON "refresh_tokens"("id", "companyId");
CREATE UNIQUE INDEX "services_id_companyId_key" ON "services"("id", "companyId");
-- one-to-one links (Prisma wants the pair unique on the referencing side too)
CREATE UNIQUE INDEX "bookings_quoteId_companyId_key" ON "bookings"("quoteId", "companyId");
CREATE UNIQUE INDEX "jobs_bookingId_companyId_key" ON "jobs"("bookingId", "companyId");
CREATE UNIQUE INDEX "addresses_id_companyId_cityId_key" ON "addresses"("id", "companyId", "cityId");
CREATE UNIQUE INDEX "customers_id_companyId_cityId_key" ON "customers"("id", "companyId", "cityId");
CREATE UNIQUE INDEX "invoices_id_companyId_cityId_key" ON "invoices"("id", "companyId", "cityId");
CREATE UNIQUE INDEX "jobs_id_companyId_cityId_key" ON "jobs"("id", "companyId", "cityId");
CREATE UNIQUE INDEX "leads_id_companyId_cityId_key" ON "leads"("id", "companyId", "cityId");

ALTER TABLE "ad_spends"
  DROP CONSTRAINT "ad_spends_campaignId_fkey",
  ADD CONSTRAINT "ad_spends_campaignId_companyId_fkey" FOREIGN KEY ("campaignId", "companyId")
    REFERENCES "campaigns"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT "ad_spends_cityId_fkey",
  ADD CONSTRAINT "ad_spends_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "addresses"
  DROP CONSTRAINT "addresses_cityId_fkey",
  ADD CONSTRAINT "addresses_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "addresses_customerId_fkey",
  ADD CONSTRAINT "addresses_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "audit_logs"
  DROP CONSTRAINT "audit_logs_actorId_fkey",
  ADD CONSTRAINT "audit_logs_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("actorId") ON UPDATE CASCADE,
  DROP CONSTRAINT "audit_logs_cityId_fkey",
  ADD CONSTRAINT "audit_logs_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE SET NULL ("cityId") ON UPDATE CASCADE;

ALTER TABLE "bookings"
  DROP CONSTRAINT "bookings_addressId_fkey",
  ADD CONSTRAINT "bookings_addressId_companyId_fkey" FOREIGN KEY ("addressId", "companyId")
    REFERENCES "addresses"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "bookings_cityId_fkey",
  ADD CONSTRAINT "bookings_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "bookings_customerId_fkey",
  ADD CONSTRAINT "bookings_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "bookings_quoteId_fkey",
  ADD CONSTRAINT "bookings_quoteId_companyId_fkey" FOREIGN KEY ("quoteId", "companyId")
    REFERENCES "quotes"("id", "companyId") ON DELETE SET NULL ("quoteId") ON UPDATE CASCADE;

ALTER TABLE "campaigns"
  DROP CONSTRAINT "campaigns_cityId_fkey",
  ADD CONSTRAINT "campaigns_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "checklist_items"
  DROP CONSTRAINT "checklist_items_cityId_fkey",
  ADD CONSTRAINT "checklist_items_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "checklist_items_jobId_fkey",
  ADD CONSTRAINT "checklist_items_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId")
    REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "commission_rules"
  DROP CONSTRAINT "commission_rules_serviceId_fkey",
  ADD CONSTRAINT "commission_rules_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId")
    REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customer_notes"
  DROP CONSTRAINT "customer_notes_authorId_fkey",
  ADD CONSTRAINT "customer_notes_authorId_companyId_fkey" FOREIGN KEY ("authorId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("authorId") ON UPDATE CASCADE,
  DROP CONSTRAINT "customer_notes_cityId_fkey",
  ADD CONSTRAINT "customer_notes_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "customer_notes_customerId_fkey",
  ADD CONSTRAINT "customer_notes_customerId_companyId_cityId_fkey" FOREIGN KEY ("customerId", "companyId", "cityId")
    REFERENCES "customers"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "customers"
  DROP CONSTRAINT "customers_cityId_fkey",
  ADD CONSTRAINT "customers_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "customers_mergedIntoId_fkey",
  ADD CONSTRAINT "customers_mergedIntoId_companyId_fkey" FOREIGN KEY ("mergedIntoId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE SET NULL ("mergedIntoId") ON UPDATE CASCADE;

ALTER TABLE "invoice_lines"
  DROP CONSTRAINT "invoice_lines_cityId_fkey",
  ADD CONSTRAINT "invoice_lines_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "invoice_lines_invoiceId_fkey",
  ADD CONSTRAINT "invoice_lines_invoiceId_companyId_cityId_fkey" FOREIGN KEY ("invoiceId", "companyId", "cityId")
    REFERENCES "invoices"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "invoices"
  DROP CONSTRAINT "invoices_cityId_fkey",
  ADD CONSTRAINT "invoices_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "invoices_customerId_fkey",
  ADD CONSTRAINT "invoices_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "invoices_jobId_fkey",
  ADD CONSTRAINT "invoices_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId")
    REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE SET NULL ("jobId") ON UPDATE CASCADE;

ALTER TABLE "job_assignments"
  DROP CONSTRAINT "job_assignments_cityId_fkey",
  ADD CONSTRAINT "job_assignments_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "job_assignments_jobId_fkey",
  ADD CONSTRAINT "job_assignments_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId")
    REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT "job_assignments_userId_fkey",
  ADD CONSTRAINT "job_assignments_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "jobs"
  DROP CONSTRAINT "jobs_addressId_fkey",
  ADD CONSTRAINT "jobs_addressId_companyId_cityId_fkey" FOREIGN KEY ("addressId", "companyId", "cityId")
    REFERENCES "addresses"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "jobs_bookingId_fkey",
  ADD CONSTRAINT "jobs_bookingId_companyId_fkey" FOREIGN KEY ("bookingId", "companyId")
    REFERENCES "bookings"("id", "companyId") ON DELETE SET NULL ("bookingId") ON UPDATE CASCADE,
  DROP CONSTRAINT "jobs_cityId_fkey",
  ADD CONSTRAINT "jobs_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "jobs_customerId_fkey",
  ADD CONSTRAINT "jobs_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "jobs_serviceId_fkey",
  ADD CONSTRAINT "jobs_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId")
    REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "lead_events"
  DROP CONSTRAINT "lead_events_actorId_fkey",
  ADD CONSTRAINT "lead_events_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("actorId") ON UPDATE CASCADE,
  DROP CONSTRAINT "lead_events_cityId_fkey",
  ADD CONSTRAINT "lead_events_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "lead_events_leadId_fkey",
  ADD CONSTRAINT "lead_events_leadId_companyId_cityId_fkey" FOREIGN KEY ("leadId", "companyId", "cityId")
    REFERENCES "leads"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "lead_routing_decisions"
  DROP CONSTRAINT "lead_routing_decisions_actorId_fkey",
  ADD CONSTRAINT "lead_routing_decisions_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("actorId") ON UPDATE CASCADE,
  DROP CONSTRAINT "lead_routing_decisions_assigneeId_fkey",
  ADD CONSTRAINT "lead_routing_decisions_assigneeId_companyId_fkey" FOREIGN KEY ("assigneeId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("assigneeId") ON UPDATE CASCADE,
  DROP CONSTRAINT "lead_routing_decisions_cityId_fkey",
  ADD CONSTRAINT "lead_routing_decisions_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "lead_routing_decisions_leadId_fkey",
  ADD CONSTRAINT "lead_routing_decisions_leadId_companyId_cityId_fkey" FOREIGN KEY ("leadId", "companyId", "cityId")
    REFERENCES "leads"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "leads"
  DROP CONSTRAINT "leads_assigneeId_fkey",
  ADD CONSTRAINT "leads_assigneeId_companyId_fkey" FOREIGN KEY ("assigneeId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("assigneeId") ON UPDATE CASCADE,
  DROP CONSTRAINT "leads_campaignId_fkey",
  ADD CONSTRAINT "leads_campaignId_companyId_fkey" FOREIGN KEY ("campaignId", "companyId")
    REFERENCES "campaigns"("id", "companyId") ON DELETE SET NULL ("campaignId") ON UPDATE CASCADE,
  DROP CONSTRAINT "leads_cityId_fkey",
  ADD CONSTRAINT "leads_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "leads_customerId_fkey",
  ADD CONSTRAINT "leads_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE SET NULL ("customerId") ON UPDATE CASCADE,
  DROP CONSTRAINT "leads_serviceId_fkey",
  ADD CONSTRAINT "leads_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId")
    REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payments"
  DROP CONSTRAINT "payments_cityId_fkey",
  ADD CONSTRAINT "payments_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "payments_invoiceId_fkey",
  ADD CONSTRAINT "payments_invoiceId_companyId_cityId_fkey" FOREIGN KEY ("invoiceId", "companyId", "cityId")
    REFERENCES "invoices"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "price_items"
  DROP CONSTRAINT "price_items_cityId_fkey",
  ADD CONSTRAINT "price_items_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "price_items_serviceId_fkey",
  ADD CONSTRAINT "price_items_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId")
    REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "quotes"
  DROP CONSTRAINT "quotes_cityId_fkey",
  ADD CONSTRAINT "quotes_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "quotes_customerId_fkey",
  ADD CONSTRAINT "quotes_customerId_companyId_fkey" FOREIGN KEY ("customerId", "companyId")
    REFERENCES "customers"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  DROP CONSTRAINT "quotes_leadId_fkey",
  ADD CONSTRAINT "quotes_leadId_companyId_cityId_fkey" FOREIGN KEY ("leadId", "companyId", "cityId")
    REFERENCES "leads"("id", "companyId", "cityId") ON DELETE SET NULL ("leadId") ON UPDATE CASCADE;

ALTER TABLE "refresh_tokens"
  DROP CONSTRAINT "refresh_tokens_replacedById_fkey",
  ADD CONSTRAINT "refresh_tokens_replacedById_companyId_fkey" FOREIGN KEY ("replacedById", "companyId")
    REFERENCES "refresh_tokens"("id", "companyId") ON DELETE SET NULL ("replacedById") ON UPDATE CASCADE,
  DROP CONSTRAINT "refresh_tokens_userId_fkey",
  ADD CONSTRAINT "refresh_tokens_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_cities"
  DROP CONSTRAINT "user_cities_cityId_fkey",
  ADD CONSTRAINT "user_cities_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId")
    REFERENCES "cities"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT "user_cities_userId_fkey",
  ADD CONSTRAINT "user_cities_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_services"
  DROP CONSTRAINT "user_services_serviceId_fkey",
  ADD CONSTRAINT "user_services_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId")
    REFERENCES "services"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE,
  DROP CONSTRAINT "user_services_userId_fkey",
  ADD CONSTRAINT "user_services_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;

-- The PAID guard no longer trusts a link across tenants: payments and invoices must belong to the job's company.
CREATE OR REPLACE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID')
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c
               WHERE c."jobId" = NEW."id" AND c."companyId" = NEW."companyId" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId" AND i."companyId" = p."companyId"
      WHERE i."jobId" = NEW."id" AND i."companyId" = NEW."companyId" AND p."status" = 'SUCCEEDED'
    ) THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

/* DOWN (manual): back to single-column foreign keys, then drop the extra unique keys.
ALTER TABLE "ad_spends" DROP CONSTRAINT "ad_spends_campaignId_companyId_fkey", ADD CONSTRAINT "ad_spends_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ad_spends" DROP CONSTRAINT "ad_spends_cityId_companyId_fkey", ADD CONSTRAINT "ad_spends_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "addresses" DROP CONSTRAINT "addresses_cityId_companyId_fkey", ADD CONSTRAINT "addresses_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "addresses" DROP CONSTRAINT "addresses_customerId_companyId_fkey", ADD CONSTRAINT "addresses_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_actorId_companyId_fkey", ADD CONSTRAINT "audit_logs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_cityId_companyId_fkey", ADD CONSTRAINT "audit_logs_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_addressId_companyId_fkey", ADD CONSTRAINT "bookings_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "addresses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_cityId_companyId_fkey", ADD CONSTRAINT "bookings_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_customerId_companyId_fkey", ADD CONSTRAINT "bookings_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_quoteId_companyId_fkey", ADD CONSTRAINT "bookings_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "quotes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_cityId_companyId_fkey", ADD CONSTRAINT "campaigns_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_items" DROP CONSTRAINT "checklist_items_cityId_companyId_fkey", ADD CONSTRAINT "checklist_items_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_items" DROP CONSTRAINT "checklist_items_jobId_companyId_cityId_fkey", ADD CONSTRAINT "checklist_items_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "commission_rules" DROP CONSTRAINT "commission_rules_serviceId_companyId_fkey", ADD CONSTRAINT "commission_rules_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_notes" DROP CONSTRAINT "customer_notes_authorId_companyId_fkey", ADD CONSTRAINT "customer_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customer_notes" DROP CONSTRAINT "customer_notes_cityId_companyId_fkey", ADD CONSTRAINT "customer_notes_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_notes" DROP CONSTRAINT "customer_notes_customerId_companyId_cityId_fkey", ADD CONSTRAINT "customer_notes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customers" DROP CONSTRAINT "customers_cityId_companyId_fkey", ADD CONSTRAINT "customers_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customers" DROP CONSTRAINT "customers_mergedIntoId_companyId_fkey", ADD CONSTRAINT "customers_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invoice_lines" DROP CONSTRAINT "invoice_lines_cityId_companyId_fkey", ADD CONSTRAINT "invoice_lines_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoice_lines" DROP CONSTRAINT "invoice_lines_invoiceId_companyId_cityId_fkey", ADD CONSTRAINT "invoice_lines_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_cityId_companyId_fkey", ADD CONSTRAINT "invoices_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_customerId_companyId_fkey", ADD CONSTRAINT "invoices_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_jobId_companyId_cityId_fkey", ADD CONSTRAINT "invoices_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "job_assignments" DROP CONSTRAINT "job_assignments_cityId_companyId_fkey", ADD CONSTRAINT "job_assignments_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_assignments" DROP CONSTRAINT "job_assignments_jobId_companyId_cityId_fkey", ADD CONSTRAINT "job_assignments_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "job_assignments" DROP CONSTRAINT "job_assignments_userId_companyId_fkey", ADD CONSTRAINT "job_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_addressId_companyId_cityId_fkey", ADD CONSTRAINT "jobs_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "addresses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_bookingId_companyId_fkey", ADD CONSTRAINT "jobs_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_cityId_companyId_fkey", ADD CONSTRAINT "jobs_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_customerId_companyId_fkey", ADD CONSTRAINT "jobs_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "jobs" DROP CONSTRAINT "jobs_serviceId_companyId_fkey", ADD CONSTRAINT "jobs_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lead_events" DROP CONSTRAINT "lead_events_actorId_companyId_fkey", ADD CONSTRAINT "lead_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "lead_events" DROP CONSTRAINT "lead_events_cityId_companyId_fkey", ADD CONSTRAINT "lead_events_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lead_events" DROP CONSTRAINT "lead_events_leadId_companyId_cityId_fkey", ADD CONSTRAINT "lead_events_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lead_routing_decisions" DROP CONSTRAINT "lead_routing_decisions_actorId_companyId_fkey", ADD CONSTRAINT "lead_routing_decisions_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "lead_routing_decisions" DROP CONSTRAINT "lead_routing_decisions_assigneeId_companyId_fkey", ADD CONSTRAINT "lead_routing_decisions_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "lead_routing_decisions" DROP CONSTRAINT "lead_routing_decisions_cityId_companyId_fkey", ADD CONSTRAINT "lead_routing_decisions_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lead_routing_decisions" DROP CONSTRAINT "lead_routing_decisions_leadId_companyId_cityId_fkey", ADD CONSTRAINT "lead_routing_decisions_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "leads" DROP CONSTRAINT "leads_assigneeId_companyId_fkey", ADD CONSTRAINT "leads_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leads" DROP CONSTRAINT "leads_campaignId_companyId_fkey", ADD CONSTRAINT "leads_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leads" DROP CONSTRAINT "leads_cityId_companyId_fkey", ADD CONSTRAINT "leads_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leads" DROP CONSTRAINT "leads_customerId_companyId_fkey", ADD CONSTRAINT "leads_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leads" DROP CONSTRAINT "leads_serviceId_companyId_fkey", ADD CONSTRAINT "leads_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" DROP CONSTRAINT "payments_cityId_companyId_fkey", ADD CONSTRAINT "payments_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" DROP CONSTRAINT "payments_invoiceId_companyId_cityId_fkey", ADD CONSTRAINT "payments_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_items" DROP CONSTRAINT "price_items_cityId_companyId_fkey", ADD CONSTRAINT "price_items_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_items" DROP CONSTRAINT "price_items_serviceId_companyId_fkey", ADD CONSTRAINT "price_items_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_cityId_companyId_fkey", ADD CONSTRAINT "quotes_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_customerId_companyId_fkey", ADD CONSTRAINT "quotes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_leadId_companyId_cityId_fkey", ADD CONSTRAINT "quotes_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" DROP CONSTRAINT "refresh_tokens_replacedById_companyId_fkey", ADD CONSTRAINT "refresh_tokens_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "refresh_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" DROP CONSTRAINT "refresh_tokens_userId_companyId_fkey", ADD CONSTRAINT "refresh_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_cities" DROP CONSTRAINT "user_cities_cityId_companyId_fkey", ADD CONSTRAINT "user_cities_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_cities" DROP CONSTRAINT "user_cities_userId_companyId_fkey", ADD CONSTRAINT "user_cities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_services" DROP CONSTRAINT "user_services_serviceId_companyId_fkey", ADD CONSTRAINT "user_services_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_services" DROP CONSTRAINT "user_services_userId_companyId_fkey", ADD CONSTRAINT "user_services_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "bookings_quoteId_companyId_key", "jobs_bookingId_companyId_key", "addresses_id_companyId_key", "bookings_id_companyId_key", "campaigns_id_companyId_key", "customers_id_companyId_key",
  "quotes_id_companyId_key", "refresh_tokens_id_companyId_key", "services_id_companyId_key", "addresses_id_companyId_cityId_key",
  "customers_id_companyId_cityId_key", "invoices_id_companyId_cityId_key", "jobs_id_companyId_cityId_key", "leads_id_companyId_cityId_key";
-- and restore jobs_status_guard() from 20260101000100_invariants. */
