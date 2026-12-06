-- Row-level security: tenant (company) + city scoping, role rules.
--
-- HOW THE APP SETS THE SESSION (every request, inside ONE transaction, before any query):
--   SELECT set_config('app.company_id', $1, true),   -- uuid of the caller's company
--          set_config('app.user_id',    $2, true),   -- uuid of the caller
--          set_config('app.role',       $3, true),   -- ADMIN | CITY_MANAGER | STAFF | SUBCONTRACTOR
--          set_config('app.city_ids',   $4, true);   -- comma-separated city uuids from user_cities ('' if none)
-- The third arg `true` = transaction-local, so values cannot leak across pooled connections.
-- Values come from the verified JWT / DB, never from request input. 'SYSTEM' is a 4th role value
-- for trusted server-side work only (webhooks, BullMQ workers, public lead intake); it behaves like
-- ADMIN inside one company and must never be derivable from client input.
-- Fail-closed: if app.company_id is unset, every policy evaluates to NULL and no row is visible/writable.
--
-- The API connects as `dispatchly_app` (no BYPASSRLS, not the table owner). Migrations and the seed
-- connect as the owner, which bypasses RLS (tables are NOT forced). Set the login password out-of-band.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dispatchly_app') THEN
    CREATE ROLE dispatchly_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO dispatchly_app;

-- ───── session helpers (STABLE, null-safe) ─────
CREATE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
CREATE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT nullif(current_setting('app.role', true), '') $$;
CREATE FUNCTION app_is_admin() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(app_role() IN ('ADMIN', 'SYSTEM'), false) $$;
CREATE FUNCTION app_is_crew_external() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(app_role() = 'SUBCONTRACTOR', false) $$;
-- City visible to caller: admins see all cities of their company; others only their listed cities.
CREATE FUNCTION app_city_ok(p_city uuid) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT app_is_admin()
         OR (p_city IS NOT NULL
             AND p_city = ANY (string_to_array(coalesce(current_setting('app.city_ids', true), ''), ',')::uuid[])) $$;

-- Login happens before a session exists: a narrow SECURITY DEFINER lookup instead of widening policies.
-- Returns the credential row for one email (emails are unique per company; callers pass the company too).
CREATE FUNCTION app_login_lookup(p_company uuid, p_email text)
RETURNS TABLE (id uuid, "companyId" uuid, role "Role", active boolean, "passwordHash" text, "totpSecretEnc" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u."companyId", u.role, u.active, u."passwordHash", u."totpSecretEnc"
  FROM "users" u WHERE u."companyId" = p_company AND u.email = p_email AND u."deletedAt" IS NULL
$$;
REVOKE ALL ON FUNCTION app_login_lookup(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_login_lookup(uuid, text) TO dispatchly_app;

-- ───── enable RLS everywhere ─────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['companies','cities','services','price_items','users','user_cities','user_services',
    'customers','addresses','campaigns','ad_spends','leads','lead_routing_decisions','quotes','bookings',
    'jobs','job_assignments','checklist_items','invoices','invoice_lines','payments','commission_rules','audit_logs']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Grants: DML for the app role; audit_logs is insert/select only.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dispatchly_app;
REVOKE UPDATE, DELETE ON "audit_logs" FROM dispatchly_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO dispatchly_app;

-- ───── 1. Internal city-scoped tables: staff/managers/admins only; subcontractors have NO access ─────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers','leads','lead_routing_decisions','quotes','bookings',
                           'invoices','invoice_lines','payments']
  LOOP
    EXECUTE format($f$CREATE POLICY %1$I_tenant_city ON %1$I FOR ALL
      USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
      WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))$f$, t);
  END LOOP;
END $$;

-- ───── 2. Tables crew may read for their own assigned work ─────
-- jobs: internal roles by city; subcontractors only jobs they are assigned to (job_assignments is itself
-- RLS-filtered to their own rows, so they cannot see other crews).
CREATE POLICY jobs_internal ON "jobs" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY jobs_subcontractor_read ON "jobs" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "jobs"."id" AND a."userId" = app_user_id()));
CREATE POLICY jobs_subcontractor_progress ON "jobs" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "jobs"."id" AND a."userId" = app_user_id()))
  WITH CHECK ("companyId" = app_company_id() AND app_is_crew_external());

CREATE POLICY job_assignments_internal ON "job_assignments" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY job_assignments_own ON "job_assignments" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external() AND "userId" = app_user_id());

CREATE POLICY checklist_internal ON "checklist_items" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY checklist_subcontractor ON "checklist_items" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id()))
  WITH CHECK ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id()));

-- addresses: internal by city; subcontractors only the site address of their assigned jobs
-- (customers table stays closed to them; Address.contactName carries what crew need).
CREATE POLICY addresses_internal ON "addresses" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY addresses_subcontractor_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "jobs" j JOIN "job_assignments" a ON a."jobId" = j."id"
                     WHERE j."addressId" = "addresses"."id" AND a."userId" = app_user_id()));

-- ───── 3. Company-level reference data ─────
CREATE POLICY companies_own ON "companies" FOR SELECT USING ("id" = app_company_id());
CREATE POLICY companies_admin_write ON "companies" FOR UPDATE
  USING ("id" = app_company_id() AND app_is_admin()) WITH CHECK ("id" = app_company_id() AND app_is_admin());

CREATE POLICY cities_read ON "cities" FOR SELECT
  USING ("companyId" = app_company_id() AND app_city_ok("id"));
CREATE POLICY cities_admin_write ON "cities" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

CREATE POLICY services_read ON "services" FOR SELECT USING ("companyId" = app_company_id());
CREATE POLICY services_admin_write ON "services" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- price_items = internal pricing: not for subcontractors. Writes: admins.
CREATE POLICY price_items_read ON "price_items" FOR SELECT
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND ("cityId" IS NULL OR app_city_ok("cityId")));
CREATE POLICY price_items_admin_write ON "price_items" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- Marketing and payroll config: admins and city managers only (read); admins write commission rules.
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
CREATE POLICY commission_rules_read ON "commission_rules" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() IN ('ADMIN','SYSTEM','CITY_MANAGER'));
CREATE POLICY commission_rules_admin_write ON "commission_rules" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- ───── 4. People ─────
-- Internal roles see colleagues in the company (assignee names); subcontractors see only themselves.
CREATE POLICY users_read ON "users" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "id" = app_user_id()));
CREATE POLICY users_admin_write ON "users" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

CREATE POLICY user_cities_read ON "user_cities" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "userId" = app_user_id()));
CREATE POLICY user_cities_admin_write ON "user_cities" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());
CREATE POLICY user_services_read ON "user_services" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "userId" = app_user_id()));
CREATE POLICY user_services_admin_write ON "user_services" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- ───── 5. Audit: anyone in the company may append; admins read all, others only their own rows; nobody updates/deletes ─────
CREATE POLICY audit_insert ON "audit_logs" FOR INSERT
  WITH CHECK ("companyId" = app_company_id());
CREATE POLICY audit_admin_read ON "audit_logs" FOR SELECT
  USING ("companyId" = app_company_id() AND (app_is_admin() OR "actorId" = app_user_id()));
-- (own rows are readable so INSERT ... RETURNING, which Prisma create() uses, works for non-admins)

/* DOWN (manual): DROP POLICY ... on each table; ALTER TABLE ... DISABLE ROW LEVEL SECURITY;
   DROP FUNCTION app_login_lookup, app_city_ok, app_is_crew_external, app_is_admin, app_role, app_user_id, app_company_id;
   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM dispatchly_app; (role is left in place) */
