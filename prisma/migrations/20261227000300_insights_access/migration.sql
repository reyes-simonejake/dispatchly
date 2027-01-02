-- Phase 5 (docs/INSIGHTS.md section 4): who may read ad costs and who may write them, and an ad cost can never disagree with its
-- campaign about the city. Policies, two triggers, two CHECKs; no table, column or index changes. DOWN is at the end.
-- The report queries themselves need no new index: every access path is served by an existing one (see the DB report).

-- ───── access: a city manager reads campaigns (own city and company-wide) and the costs of own-city campaigns; only ADMIN and SYSTEM write
DROP POLICY campaigns_mgmt ON "campaigns";
DROP POLICY ad_spends_mgmt ON "ad_spends";

CREATE POLICY campaigns_read ON "campaigns" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND ("cityId" IS NULL OR app_city_ok("cityId")));
CREATE POLICY campaigns_admin_write ON "campaigns" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- app_city_ok(NULL) is true for ADMIN and SYSTEM only, so a company-wide cost is theirs alone.
CREATE POLICY ad_spends_read ON "ad_spends" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY ad_spends_admin_write ON "ad_spends" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- ───── ad_spends.cityId always equals its campaign's cityId ─────
-- Derived, not checked: whatever the writer sends is replaced. FOR SHARE makes a write wait for a concurrent change of the campaign's
-- city (and the change wait for the write), so neither can leave the other behind. Only a writer the policies allow finds the row;
-- anyone else is refused by row-level security, and a campaign that does not exist by the foreign key.
CREATE FUNCTION ad_spends_city() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_city uuid;
BEGIN
  SELECT c."cityId" INTO v_city FROM "campaigns" c WHERE c."id" = NEW."campaignId" AND c."companyId" = NEW."companyId" FOR SHARE;
  IF FOUND THEN
    NEW."cityId" := v_city;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_spends_city BEFORE INSERT OR UPDATE ON "ad_spends"
  FOR EACH ROW EXECUTE FUNCTION ad_spends_city();

-- A campaign's cost follows the campaign to its new city (or to company-wide): none is lost, none stays visible to the old city.
CREATE FUNCTION campaigns_move_spend() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE "ad_spends" SET "cityId" = NEW."cityId" WHERE "campaignId" = NEW."id";
  RETURN NULL;
END $$;
CREATE TRIGGER campaigns_move_spend AFTER UPDATE OF "cityId" ON "campaigns"
  FOR EACH ROW WHEN (OLD."cityId" IS DISTINCT FROM NEW."cityId") EXECUTE FUNCTION campaigns_move_spend();

-- Existing rows (the owner runs migrations, so row-level security does not apply here).
UPDATE "ad_spends" s SET "cityId" = c."cityId" FROM "campaigns" c
  WHERE c."id" = s."campaignId" AND s."cityId" IS DISTINCT FROM c."cityId";

-- ───── counts cannot be negative (amountMinor already has ad_spends_amount_nonneg) ─────
ALTER TABLE "ad_spends" ADD CONSTRAINT ad_spends_counts_nonneg CHECK ("impressions" >= 0 AND "clicks" >= 0);

/* DOWN (manual): restores the previous policies. The city values written by the data step stay (they are the correct ones).
ALTER TABLE "ad_spends" DROP CONSTRAINT ad_spends_counts_nonneg;
DROP TRIGGER campaigns_move_spend ON "campaigns";
DROP FUNCTION campaigns_move_spend();
DROP TRIGGER ad_spends_city ON "ad_spends";
DROP FUNCTION ad_spends_city();
DROP POLICY ad_spends_admin_write ON "ad_spends";
DROP POLICY ad_spends_read ON "ad_spends";
DROP POLICY campaigns_admin_write ON "campaigns";
DROP POLICY campaigns_read ON "campaigns";
CREATE POLICY campaigns_mgmt ON "campaigns" FOR ALL
  USING ("companyId" = app_company_id() AND app_role() IN ('ADMIN','SYSTEM','CITY_MANAGER')
         AND ("cityId" IS NULL OR app_city_ok("cityId")))
  WITH CHECK ("companyId" = app_company_id() AND app_role() IN ('ADMIN','SYSTEM','CITY_MANAGER')
         AND ("cityId" IS NULL OR app_city_ok("cityId")));
CREATE POLICY ad_spends_mgmt ON "ad_spends" FOR ALL
  USING ("companyId" = app_company_id() AND app_role() IN ('ADMIN','SYSTEM','CITY_MANAGER')
         AND ("cityId" IS NULL OR app_city_ok("cityId")))
  WITH CHECK ("companyId" = app_company_id() AND app_role() IN ('ADMIN','SYSTEM','CITY_MANAGER')
         AND ("cityId" IS NULL OR app_city_ok("cityId")));
*/
