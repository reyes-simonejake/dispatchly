-- First-touch attribution on the customer (Phase 2): which channel and campaign brought this person in.
--
-- The earliest lead of a customer wins. A trigger on leads copies that lead's attribution onto the customer when the
-- lead is inserted with a customerId, or is linked to a customer later, and only when it is earlier than what the
-- customer already holds (so the order leads arrive or merge in does not matter). The customer's first-touch columns
-- are write-once, EXCEPT that an EARLIER touch may replace a later one (needed by merges). Everything else about the
-- lead stays immutable through the existing leads_attribution_immutable trigger; this migration does not touch it.
--
-- customers.firstTouchLeadId points at the lead that carries the full detail (gclid, fbclid, utmTerm, utmContent).

ALTER TABLE "customers"
  ADD COLUMN "firstTouchAt" TIMESTAMPTZ(3),
  ADD COLUMN "firstTouchLeadId" UUID,
  ADD COLUMN "firstTouchChannel" "LeadChannel",
  ADD COLUMN "firstTouchCampaignId" UUID,
  ADD COLUMN "firstTouchUtmSource" TEXT,
  ADD COLUMN "firstTouchUtmMedium" TEXT,
  ADD COLUMN "firstTouchUtmCampaign" TEXT,
  ADD COLUMN "firstTouchLandingPage" TEXT,
  ADD COLUMN "firstTouchReferrer" TEXT;

ALTER TABLE "customers"
  ADD CONSTRAINT "customers_firstTouchLeadId_companyId_fkey" FOREIGN KEY ("firstTouchLeadId", "companyId")
    REFERENCES "leads"("id", "companyId") ON DELETE SET NULL ("firstTouchLeadId") ON UPDATE CASCADE,
  ADD CONSTRAINT "customers_firstTouchCampaignId_companyId_fkey" FOREIGN KEY ("firstTouchCampaignId", "companyId")
    REFERENCES "campaigns"("id", "companyId") ON DELETE SET NULL ("firstTouchCampaignId") ON UPDATE CASCADE;

CREATE INDEX "customers_firstTouchLeadId_idx" ON "customers"("firstTouchLeadId");
CREATE INDEX "customers_firstTouchCampaignId_idx" ON "customers"("firstTouchCampaignId");

-- Backfill from the earliest lead of each customer (dev data only; production starts empty).
UPDATE "customers" c SET
  "firstTouchAt" = f."createdAt", "firstTouchLeadId" = f."id", "firstTouchChannel" = f."channel",
  "firstTouchCampaignId" = f."campaignId", "firstTouchUtmSource" = f."utmSource", "firstTouchUtmMedium" = f."utmMedium",
  "firstTouchUtmCampaign" = f."utmCampaign", "firstTouchLandingPage" = f."landingPage", "firstTouchReferrer" = f."referrer"
FROM (SELECT DISTINCT ON (l."customerId") l.* FROM "leads" l WHERE l."customerId" IS NOT NULL
      ORDER BY l."customerId", l."createdAt", l."id") f
WHERE f."customerId" = c."id" AND f."companyId" = c."companyId";

-- Write-once, earliest wins.
CREATE FUNCTION customers_first_touch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."firstTouchAt" IS NOT NULL
     AND (NEW."firstTouchAt", NEW."firstTouchLeadId", NEW."firstTouchChannel", NEW."firstTouchCampaignId",
          NEW."firstTouchUtmSource", NEW."firstTouchUtmMedium", NEW."firstTouchUtmCampaign",
          NEW."firstTouchLandingPage", NEW."firstTouchReferrer")
         IS DISTINCT FROM
         (OLD."firstTouchAt", OLD."firstTouchLeadId", OLD."firstTouchChannel", OLD."firstTouchCampaignId",
          OLD."firstTouchUtmSource", OLD."firstTouchUtmMedium", OLD."firstTouchUtmCampaign",
          OLD."firstTouchLandingPage", OLD."firstTouchReferrer")
     AND NOT coalesce(NEW."firstTouchAt" < OLD."firstTouchAt", false)
     AND pg_trigger_depth() = 1 THEN   -- a foreign-key SET NULL (depth 2) of a deleted lead or campaign is let through
    RAISE EXCEPTION 'customer first-touch attribution is immutable (customer %)', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_first_touch_guard BEFORE UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_first_touch_guard();

-- Lead -> customer. SECURITY DEFINER so it also works when the customer is in a city the writer cannot see; it can
-- only write the first-touch columns, only from the lead being written, only inside that lead's company.
CREATE FUNCTION leads_carry_first_touch() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE "customers" c SET
    "firstTouchAt" = NEW."createdAt", "firstTouchLeadId" = NEW."id", "firstTouchChannel" = NEW."channel",
    "firstTouchCampaignId" = NEW."campaignId", "firstTouchUtmSource" = NEW."utmSource",
    "firstTouchUtmMedium" = NEW."utmMedium", "firstTouchUtmCampaign" = NEW."utmCampaign",
    "firstTouchLandingPage" = NEW."landingPage", "firstTouchReferrer" = NEW."referrer"
  WHERE c."id" = NEW."customerId" AND c."companyId" = NEW."companyId"
    AND (c."firstTouchAt" IS NULL OR NEW."createdAt" < c."firstTouchAt");
  RETURN NULL;
END $$;
CREATE TRIGGER leads_carry_first_touch AFTER INSERT OR UPDATE OF "customerId" ON "leads"
  FOR EACH ROW WHEN (NEW."customerId" IS NOT NULL) EXECUTE FUNCTION leads_carry_first_touch();

/* DOWN (manual):
DROP TRIGGER leads_carry_first_touch ON "leads"; DROP FUNCTION leads_carry_first_touch();
DROP TRIGGER customers_first_touch_guard ON "customers"; DROP FUNCTION customers_first_touch_guard();
ALTER TABLE "customers" DROP COLUMN "firstTouchReferrer", DROP COLUMN "firstTouchLandingPage",
  DROP COLUMN "firstTouchUtmCampaign", DROP COLUMN "firstTouchUtmMedium", DROP COLUMN "firstTouchUtmSource",
  DROP COLUMN "firstTouchCampaignId", DROP COLUMN "firstTouchChannel", DROP COLUMN "firstTouchLeadId",
  DROP COLUMN "firstTouchAt";   -- also drops the foreign keys and indexes */
