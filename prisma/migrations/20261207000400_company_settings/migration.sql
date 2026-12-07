-- Company settings the API exposes as CompanySettings (handoff item 4).
--  leadSlaMinutes: first-contact SLA, 1..240 minutes (default 15).
--  defaultCityId:  company default city, NULL = none.
-- The FK is composite (defaultCityId, id) -> cities (id, companyId): a company can only point at one of ITS OWN
-- cities (cities has UNIQUE (id, companyId)). With defaultCityId NULL the FK is not checked (MATCH SIMPLE).
-- ON DELETE RESTRICT (like every other FK): a city that is the default cannot be deleted. ON UPDATE RESTRICT, not
-- CASCADE: a cascade would write cities.companyId into companies.id, the primary key of the referencing row.

ALTER TABLE "companies" ADD COLUMN "leadSlaMinutes" INTEGER NOT NULL DEFAULT 15;
ALTER TABLE "companies" ADD COLUMN "defaultCityId" UUID;

ALTER TABLE "companies" ADD CONSTRAINT companies_lead_sla_range CHECK ("leadSlaMinutes" BETWEEN 1 AND 240);

ALTER TABLE "companies" ADD CONSTRAINT "companies_defaultCityId_id_fkey"
  FOREIGN KEY ("defaultCityId", "id") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;

/* DOWN (manual):
ALTER TABLE "companies" DROP CONSTRAINT "companies_defaultCityId_id_fkey", DROP CONSTRAINT companies_lead_sla_range;
ALTER TABLE "companies" DROP COLUMN "defaultCityId", DROP COLUMN "leadSlaMinutes"; */
