-- SEC-17: STAFF see only their own jobs and leads, and only the customers and timeline entries tied to those.
--
-- Before: STAFF had the same city-wide read AND write as a city manager on customers, addresses, leads, quotes,
-- bookings, routing decisions, lead events and customer notes.
--
-- "Tied" means: a live lead assigned to me, or a live job I have an assignment on. City scope still applies on top.
--
--   table                    STAFF reads / writes (ADMIN, SYSTEM, CITY_MANAGER: unchanged; SUBCONTRACTOR: unchanged)
--   leads                    own (assigneeId = me). UPDATE: status, firstContactAt, lostReason only. No INSERT, no DELETE.
--   customers                tied. UPDATE (contact details, tags) only. No INSERT, no DELETE.
--   addresses                of customers I hold a lead for, plus the site of my assigned jobs. SELECT + UPDATE.
--   quotes                   of my own leads.
--   bookings                 behind my assigned jobs, or from a quote of my own lead.
--   lead_routing_decisions   automatic decisions on my own leads. MANUAL ones (manager's reason) are hidden. Read only.
--   lead_events              on my own leads, except a manager's ASSIGNED entry (it carries the reassignment reason).
--                            INSERT: REPLIED / NOTE / STATUS as myself.
--   customer_notes           of tied customers; add / edit / delete as myself.
--
-- Why STAFF may not insert a lead or change leads.customerId / assigneeId: those columns are what grant access to a
-- customer, so writing them would let a staff member open any customer record in the city.
-- SYSTEM work (routing, SLA sweep) and the SECURITY DEFINER paths (public intake, merge) are not affected.
-- No new indexes: leads("assigneeId", ...), job_assignments("userId", ...), quotes("leadId"), addresses("customerId") exist.

-- ───── what "mine" means. SECURITY INVOKER: RLS on leads / jobs / job_assignments applies inside too ─────
CREATE FUNCTION app_staff_lead_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT l."id" FROM "leads" l
   WHERE l."companyId" = app_company_id() AND l."assigneeId" = app_user_id() AND l."deletedAt" IS NULL
$$;
CREATE FUNCTION app_staff_lead_customer_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT l."customerId" FROM "leads" l
   WHERE l."companyId" = app_company_id() AND l."assigneeId" = app_user_id() AND l."deletedAt" IS NULL
     AND l."customerId" IS NOT NULL
$$;
CREATE FUNCTION app_staff_customer_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT app_staff_lead_customer_ids()
  UNION
  SELECT j."customerId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
   WHERE a."companyId" = app_company_id() AND a."userId" = app_user_id() AND j."deletedAt" IS NULL
$$;

-- ───── replace the "every internal role, whole city" policies ─────
DROP POLICY leads_tenant_city                  ON "leads";
DROP POLICY customers_tenant_city              ON "customers";
DROP POLICY quotes_tenant_city                 ON "quotes";
DROP POLICY bookings_tenant_city               ON "bookings";
DROP POLICY lead_routing_decisions_tenant_city ON "lead_routing_decisions";
DROP POLICY addresses_internal                 ON "addresses";

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['leads','customers','quotes','bookings','lead_routing_decisions','addresses']
  LOOP
    EXECUTE format($f$CREATE POLICY %1$I_manager ON %1$I FOR ALL
      USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
      WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))$f$, t);
  END LOOP;
END $$;

-- leads
CREATE POLICY leads_staff_read ON "leads" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND "assigneeId" = app_user_id() AND app_city_ok("cityId"));
CREATE POLICY leads_staff_update ON "leads" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND "assigneeId" = app_user_id() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'STAFF' AND "assigneeId" = app_user_id() AND app_city_ok("cityId"));

CREATE FUNCTION leads_staff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := ARRAY['status', 'firstContactAt', 'lostReason', 'updatedAt'];
BEGIN
  IF app_role() IS DISTINCT FROM 'STAFF' THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'staff may only update contact progress on a lead (lead %)', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER leads_staff_guard BEFORE UPDATE ON "leads"
  FOR EACH ROW EXECUTE FUNCTION leads_staff_guard();

-- customers
CREATE POLICY customers_staff_read ON "customers" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "id" IN (SELECT app_staff_customer_ids()));
CREATE POLICY customers_staff_update ON "customers" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "id" IN (SELECT app_staff_customer_ids()))
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "id" IN (SELECT app_staff_customer_ids()));

CREATE FUNCTION customers_staff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := ARRAY['name', 'phone', 'phoneNorm', 'email', 'emailNorm', 'notes', 'tags', 'updatedAt'];
BEGIN
  IF app_role() IS DISTINCT FROM 'STAFF' THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'staff may only update contact details on a customer (customer %)', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_staff_guard BEFORE UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_staff_guard();

-- addresses (subcontractors keep addresses_subcontractor_read)
CREATE POLICY addresses_staff_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND ("customerId" IN (SELECT app_staff_lead_customer_ids())
              OR "id" IN (SELECT j."addressId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
                           WHERE a."userId" = app_user_id() AND j."deletedAt" IS NULL)));
CREATE POLICY addresses_staff_update ON "addresses" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "customerId" IN (SELECT app_staff_customer_ids()))
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "customerId" IN (SELECT app_staff_customer_ids()));

-- quotes and bookings
CREATE POLICY quotes_staff ON "quotes" FOR ALL
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "leadId" IN (SELECT app_staff_lead_ids()))
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "leadId" IN (SELECT app_staff_lead_ids()) AND "customerId" IN (SELECT app_staff_lead_customer_ids()));
CREATE POLICY bookings_staff ON "bookings" FOR ALL
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND ("id" IN (SELECT j."bookingId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
                        WHERE a."userId" = app_user_id() AND j."deletedAt" IS NULL)
              OR "quoteId" IN (SELECT q."id" FROM "quotes" q WHERE q."leadId" IN (SELECT app_staff_lead_ids()))))
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "customerId" IN (SELECT app_staff_customer_ids())
         AND ("id" IN (SELECT j."bookingId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
                        WHERE a."userId" = app_user_id() AND j."deletedAt" IS NULL)
              OR "quoteId" IN (SELECT q."id" FROM "quotes" q WHERE q."leadId" IN (SELECT app_staff_lead_ids()))));

-- routing log: automatic decisions on my own leads only
CREATE POLICY lead_routing_decisions_staff_read ON "lead_routing_decisions" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND "kind" <> 'MANUAL' AND "actorId" IS NULL
         AND "leadId" IN (SELECT app_staff_lead_ids()));

-- ───── lead_events ─────
DROP POLICY lead_events_select ON "lead_events";
DROP POLICY lead_events_insert ON "lead_events";
CREATE POLICY lead_events_select ON "lead_events" FOR SELECT
  USING ("companyId" = app_company_id() AND app_city_ok("cityId")
         AND (app_is_manager()
              OR (app_role() = 'STAFF' AND "leadId" IN (SELECT app_staff_lead_ids())
                  AND ("kind" <> 'ASSIGNED' OR "actorId" IS NULL OR "actorId" = app_user_id()))));
CREATE POLICY lead_events_insert ON "lead_events" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_city_ok("cityId")
    AND (app_is_manager()
         OR (app_role() = 'STAFF' AND "kind" <> 'ASSIGNED' AND "leadId" IN (SELECT app_staff_lead_ids())))
    AND ("actorId" = app_user_id() OR app_is_admin())
    AND EXISTS (SELECT 1 FROM "leads" l WHERE l."id" = "leadId" AND l."companyId" = "lead_events"."companyId"
                AND l."cityId" = "lead_events"."cityId"));

-- ───── customer_notes ─────
DROP POLICY customer_notes_select ON "customer_notes";
DROP POLICY customer_notes_insert ON "customer_notes";
DROP POLICY customer_notes_update ON "customer_notes";
DROP POLICY customer_notes_delete ON "customer_notes";
CREATE POLICY customer_notes_select ON "customer_notes" FOR SELECT
  USING ("companyId" = app_company_id() AND app_city_ok("cityId")
         AND (app_is_manager() OR (app_role() = 'STAFF' AND "customerId" IN (SELECT app_staff_customer_ids()))));
CREATE POLICY customer_notes_insert ON "customer_notes" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_city_ok("cityId")
    AND (app_is_manager() OR (app_role() = 'STAFF' AND "customerId" IN (SELECT app_staff_customer_ids())))
    AND ("authorId" = app_user_id() OR app_is_admin())
    AND EXISTS (SELECT 1 FROM "customers" c WHERE c."id" = "customerId" AND c."companyId" = "customer_notes"."companyId"
                AND c."cityId" = "customer_notes"."cityId"));
CREATE POLICY customer_notes_update ON "customer_notes" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_city_ok("cityId")
         AND (app_is_manager() OR (app_role() = 'STAFF' AND "customerId" IN (SELECT app_staff_customer_ids())))
         AND ("authorId" = app_user_id() OR app_is_admin()))
  WITH CHECK ("companyId" = app_company_id() AND app_city_ok("cityId")
         AND (app_is_manager() OR (app_role() = 'STAFF' AND "customerId" IN (SELECT app_staff_customer_ids())))
         AND ("authorId" = app_user_id() OR app_is_admin())
         AND EXISTS (SELECT 1 FROM "customers" c WHERE c."id" = "customerId" AND c."companyId" = "customer_notes"."companyId"
                     AND c."cityId" = "customer_notes"."cityId"));
CREATE POLICY customer_notes_delete ON "customer_notes" FOR DELETE
  USING ("companyId" = app_company_id() AND app_city_ok("cityId")
         AND (app_is_manager() OR (app_role() = 'STAFF' AND "customerId" IN (SELECT app_staff_customer_ids())))
         AND ("authorId" = app_user_id() OR app_is_admin()));

/* DOWN (manual): restores the city-wide staff access of the earlier migrations.
DROP TRIGGER customers_staff_guard ON "customers"; DROP FUNCTION customers_staff_guard();
DROP TRIGGER leads_staff_guard ON "leads"; DROP FUNCTION leads_staff_guard();
DROP POLICY lead_routing_decisions_staff_read ON "lead_routing_decisions";
DROP POLICY bookings_staff ON "bookings"; DROP POLICY quotes_staff ON "quotes";
DROP POLICY addresses_staff_update ON "addresses"; DROP POLICY addresses_staff_read ON "addresses";
DROP POLICY customers_staff_update ON "customers"; DROP POLICY customers_staff_read ON "customers";
DROP POLICY leads_staff_update ON "leads"; DROP POLICY leads_staff_read ON "leads";
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['leads','customers','quotes','bookings','lead_routing_decisions','addresses'] LOOP
    EXECUTE format('DROP POLICY %1$I_manager ON %1$I', t);
    EXECUTE format($f$CREATE POLICY %2$I ON %1$I FOR ALL
      USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
      WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))$f$,
      t, CASE WHEN t = 'addresses' THEN 'addresses_internal' ELSE t || '_tenant_city' END);
  END LOOP;
END $$;
Then DROP the six lead_events / customer_notes policies and re-run their CREATE POLICY statements from
20261207000800_timeline_and_notes, and:
DROP FUNCTION app_staff_customer_ids(); DROP FUNCTION app_staff_lead_customer_ids(); DROP FUNCTION app_staff_lead_ids(); */
