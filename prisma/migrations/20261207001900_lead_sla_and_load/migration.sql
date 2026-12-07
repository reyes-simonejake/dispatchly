-- SLA clock and routing load (Phase 2).
--
-- 1. The SLA clock starts when the lead arrives, not when someone is assigned. A BEFORE INSERT trigger fills
--    slaDueAt = createdAt + companies.leadSlaMinutes when the caller left it NULL, so even a lead nobody could be
--    routed to becomes overdue and gets escalated (business rule 1: a lead always has a due time).
--    Overdue = slaDueAt < now() AND firstContactAt IS NULL AND status IN ('NEW','ASSIGNED') AND deletedAt IS NULL.
--    Existing partial index leads_sla_open_idx serves that sweep.
-- 2. leads.slaBreachedAt: stamped by the SLA sweeper when it reassigns or escalates, so a second sweep skips the lead.
--    When the lead is reassigned the sweeper also sets a fresh slaDueAt (the new owner gets a full window).
-- 3. leads.intakeFingerprint: HMAC-SHA256 hex of (ip, user-agent) computed by the API with a server secret. Never a raw
--    IP. Used for abuse analysis and for the per-fingerprint rate limit inside app_public_lead_intake().
-- 4. Open lead load per person, cheap: partial index leads_open_load_idx (index-only count) and app_routing_candidates().
--    "Open" = NEW, ASSIGNED, CONTACTED or QUOTED, not deleted. A lead stops counting once BOOKED or LOST.

ALTER TABLE "leads"
  ADD COLUMN "slaBreachedAt" TIMESTAMPTZ(3),
  ADD COLUMN "intakeFingerprint" TEXT;

ALTER TABLE "leads"
  ADD CONSTRAINT leads_fingerprint_shape CHECK ("intakeFingerprint" IS NULL OR "intakeFingerprint" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT leads_first_contact_order CHECK ("firstContactAt" IS NULL OR "firstContactAt" >= "createdAt");

CREATE FUNCTION leads_default_sla() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."slaDueAt" IS NULL THEN
    SELECT NEW."createdAt" + make_interval(mins => c."leadSlaMinutes") INTO NEW."slaDueAt"
      FROM "companies" c WHERE c."id" = NEW."companyId";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER leads_default_sla BEFORE INSERT ON "leads"
  FOR EACH ROW EXECUTE FUNCTION leads_default_sla();

CREATE INDEX leads_open_load_idx ON "leads" ("companyId", "assigneeId")
  WHERE "assigneeId" IS NOT NULL AND "status" IN ('NEW', 'ASSIGNED', 'CONTACTED', 'QUOTED') AND "deletedAt" IS NULL;
CREATE INDEX leads_fingerprint_recent_idx ON "leads" ("companyId", "intakeFingerprint", "createdAt" DESC)
  WHERE "intakeFingerprint" IS NOT NULL;

-- Everyone who works this city AND this service, with current load, ready for the routing engine to rank.
-- SECURITY INVOKER: RLS decides what the caller may see. Run it as SYSTEM (the router does) so leads in other cities
-- count toward a person's load; a CITY_MANAGER session only counts the leads of their own cities.
-- Not filtered by capacity or availability on purpose: the engine needs the full list to write the candidates log
-- ("Ana: out of capacity 12/12"). headroom = leadCapacity - openLeads (<= 0 means full); leadCapacity 0 = takes no leads.
-- lastAssignedAt = most recent routing decision naming them (round-robin: oldest first). workingHours is the user's JSON
-- (see users_working_hours_shape) in the city's timezone, for the availability check.
CREATE FUNCTION app_routing_candidates(p_city uuid, p_service uuid)
RETURNS TABLE ("userId" uuid, "name" text, "role" "Role", "leadCapacity" integer, "routingWeight" integer,
               "workingHours" jsonb, "openLeads" integer, "headroom" integer, "lastAssignedAt" timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
  SELECT u."id", u."name", u."role", u."leadCapacity", u."routingWeight", u."workingHours",
         coalesce(l.n, 0)::int, u."leadCapacity" - coalesce(l.n, 0)::int, r."lastAssignedAt"
  FROM "users" u
  JOIN "user_cities" uc   ON uc."userId" = u."id" AND uc."companyId" = u."companyId" AND uc."cityId" = p_city
  JOIN "user_services" us ON us."userId" = u."id" AND us."companyId" = u."companyId" AND us."serviceId" = p_service
  LEFT JOIN LATERAL (
    SELECT count(*) AS n FROM "leads" x
     WHERE x."companyId" = u."companyId" AND x."assigneeId" = u."id" AND x."deletedAt" IS NULL
       AND x."status" IN ('NEW', 'ASSIGNED', 'CONTACTED', 'QUOTED')) l ON true
  LEFT JOIN LATERAL (
    SELECT max(d."createdAt") AS "lastAssignedAt" FROM "lead_routing_decisions" d
     WHERE d."companyId" = u."companyId" AND d."assigneeId" = u."id") r ON true
  WHERE u."companyId" = app_company_id() AND u."active" AND u."deletedAt" IS NULL
    AND u."role" IN ('STAFF', 'CITY_MANAGER')
$$;
REVOKE ALL ON FUNCTION app_routing_candidates(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_routing_candidates(uuid, uuid) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_routing_candidates(uuid, uuid);
DROP INDEX leads_fingerprint_recent_idx; DROP INDEX leads_open_load_idx;
DROP TRIGGER leads_default_sla ON "leads"; DROP FUNCTION leads_default_sla();
ALTER TABLE "leads" DROP CONSTRAINT leads_first_contact_order, DROP CONSTRAINT leads_fingerprint_shape;
ALTER TABLE "leads" DROP COLUMN "intakeFingerprint", DROP COLUMN "slaBreachedAt"; */
