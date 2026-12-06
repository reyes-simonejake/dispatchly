-- Invariants Prisma cannot express: CHECK constraints, partial indexes, business-rule triggers.
-- Reversible: see DOWN block at the bottom (run manually; Prisma does not run down migrations).

-- ───── Money is never negative; totals add up (business rule 4) ─────
ALTER TABLE "price_items"   ADD CONSTRAINT price_items_price_nonneg CHECK ("unitPriceMinor" >= 0);
ALTER TABLE "ad_spends"     ADD CONSTRAINT ad_spends_amount_nonneg  CHECK ("amountMinor" >= 0);
ALTER TABLE "quotes"        ADD CONSTRAINT quotes_total_matches CHECK (
  "subtotalMinor" >= 0 AND "discountMinor" >= 0 AND "taxMinor" >= 0
  AND "totalMinor" = "subtotalMinor" + "taxMinor" - "discountMinor");
ALTER TABLE "invoices"      ADD CONSTRAINT invoices_total_matches CHECK (
  "subtotalMinor" >= 0 AND "discountMinor" >= 0 AND "taxMinor" >= 0
  AND "totalMinor" = "subtotalMinor" + "taxMinor" - "discountMinor");
ALTER TABLE "invoices"      ADD CONSTRAINT invoices_paid_bounds CHECK ("paidMinor" >= 0);
ALTER TABLE "invoice_lines" ADD CONSTRAINT invoice_lines_total_matches CHECK (
  "quantity" > 0 AND "lineTotalMinor" = "quantity" * "unitPriceMinor");
ALTER TABLE "payments"      ADD CONSTRAINT payments_amounts CHECK (
  "amountMinor" > 0 AND "refundedMinor" >= 0 AND "refundedMinor" <= "amountMinor");
ALTER TABLE "job_assignments" ADD CONSTRAINT job_assignments_payout_nonneg CHECK ("payoutMinor" IS NULL OR "payoutMinor" >= 0);
ALTER TABLE "commission_rules" ADD CONSTRAINT commission_rules_shape CHECK (
  ("kind" = 'PERCENT' AND "rateBps" BETWEEN 0 AND 10000)
  OR ("kind" = 'FLAT' AND "flatMinor" >= 0)
  OR ("kind" = 'TIERED' AND "tiers" IS NOT NULL));
ALTER TABLE "commission_rules" ADD CONSTRAINT commission_rules_dates CHECK ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom");
ALTER TABLE "jobs"     ADD CONSTRAINT jobs_time_order     CHECK ("scheduledEnd" > "scheduledStart");
ALTER TABLE "bookings" ADD CONSTRAINT bookings_time_order CHECK ("endsAt" > "startsAt");

-- ───── Rule 1: a lead always has an owner and a due time (once past NEW) ─────
ALTER TABLE "leads" ADD CONSTRAINT leads_owner_and_due CHECK (
  "status" = 'NEW' OR ("assigneeId" IS NOT NULL AND "slaDueAt" IS NOT NULL));

-- ───── Partial indexes for real access paths ─────
-- SLA sweeper: only open leads that have a deadline
CREATE INDEX leads_sla_open_idx ON "leads" ("slaDueAt")
  WHERE "status" IN ('NEW', 'ASSIGNED') AND "deletedAt" IS NULL;
-- Unassigned inbox per city
CREATE INDEX leads_unassigned_idx ON "leads" ("companyId", "cityId", "createdAt" DESC)
  WHERE "assigneeId" IS NULL AND "deletedAt" IS NULL;
-- Outstanding invoices (money view / ageing)
CREATE INDEX invoices_outstanding_idx ON "invoices" ("companyId", "dueAt")
  WHERE "status" IN ('SENT', 'PART_PAID') AND "deletedAt" IS NULL;
-- Active jobs only (kanban board)
CREATE INDEX jobs_active_idx ON "jobs" ("companyId", "cityId", "scheduledStart")
  WHERE "status" IN ('SCHEDULED', 'IN_PROGRESS') AND "deletedAt" IS NULL;
-- Offline conversion export: completed jobs by completion time
CREATE INDEX jobs_completed_idx ON "jobs" ("companyId", "completedAt")
  WHERE "status" IN ('DONE', 'PAID');

-- ───── Rule 9: lead attribution is immutable ─────
CREATE FUNCTION leads_attribution_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."channel", NEW."campaignId", NEW."gclid", NEW."fbclid", NEW."utmSource", NEW."utmMedium",
      NEW."utmCampaign", NEW."utmTerm", NEW."utmContent", NEW."landingPage", NEW."referrer", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."channel", OLD."campaignId", OLD."gclid", OLD."fbclid", OLD."utmSource", OLD."utmMedium",
      OLD."utmCampaign", OLD."utmTerm", OLD."utmContent", OLD."landingPage", OLD."referrer", OLD."createdAt")
  THEN
    RAISE EXCEPTION 'lead attribution is immutable (lead %)', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER leads_attribution_immutable BEFORE UPDATE ON "leads"
  FOR EACH ROW EXECUTE FUNCTION leads_attribution_immutable();

-- ───── Rule 3: DONE needs a complete checklist; PAID needs a successful payment ─────
-- SECURITY DEFINER so the check sees all rows regardless of the caller's RLS view.
CREATE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID')
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
      WHERE i."jobId" = NEW."id" AND p."status" = 'SUCCEEDED'
    ) THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_status_guard BEFORE INSERT OR UPDATE OF "status" ON "jobs"
  FOR EACH ROW EXECUTE FUNCTION jobs_status_guard();

-- ───── Append-only logs, even for the table owner ─────
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER routing_decisions_append_only BEFORE UPDATE ON "lead_routing_decisions"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

/* DOWN (manual):
DROP TRIGGER routing_decisions_append_only ON "lead_routing_decisions";
DROP TRIGGER audit_logs_append_only ON "audit_logs"; DROP FUNCTION forbid_mutation();
DROP TRIGGER jobs_status_guard ON "jobs"; DROP FUNCTION jobs_status_guard();
DROP TRIGGER leads_attribution_immutable ON "leads"; DROP FUNCTION leads_attribution_immutable();
DROP INDEX leads_sla_open_idx, leads_unassigned_idx, invoices_outstanding_idx, jobs_active_idx, jobs_completed_idx;
ALTER TABLE "leads" DROP CONSTRAINT leads_owner_and_due;
(drop each CHECK above by name)
*/
