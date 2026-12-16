-- SEC-32 (Low): crew kept the customer's address, contact name, phone and access notes of every past job, forever.
--
-- RULE (owner decision: need-to-know plus storage limitation). A STAFF or SUBCONTRACTOR may read the SITE of a job (the `addresses` row:
-- line 1 and 2, postcode, coordinates, contact name, access notes) and, for STAFF, the customer record behind it (name, phone, email,
-- notes, customer notes), only while ALL of these hold:
--   * they are CURRENTLY assigned to the job (a job_assignments row; removing the assignment ends access at once),
--   * the job is not soft-deleted,
--   * now() >= scheduledStart - job_site_lead_time()                       (24 hours before the start, inclusive), and
--   * the job is open (SCHEDULED / IN_PROGRESS), or reached DONE / PAID / CANCELLED less than job_site_retention() ago
--     (48 hours after completedAt / cancelledAt, exclusive: at exactly +48 h the access is gone).
-- Outside the window the row is simply not visible (zero rows, not an error). The job, its checklist, photos, times and status history
-- stay visible to the assigned person: only the site and customer data disappear.
--
-- THE TWO NUMBERS live in two functions, like job_photo_pending_ttl(): change job_site_lead_time() / job_site_retention() with
-- CREATE OR REPLACE in a new migration. Nothing else mentions 24 or 48.
--
-- Unchanged: ADMIN, CITY_MANAGER, SYSTEM (see everything in scope). STAFF still sees only own jobs / leads / their customers (SEC-17);
-- a customer or address reached through a lead assigned to that STAFF is NOT time-limited (the lead is the sales relationship).
-- SUBCONTRACTOR still has no customers table, no pricing, no other crew, no payroll.
--
-- WHAT THIS DOES TO THE API: `jobs.address` is a required relation, so a crew query that selects the nested address (Prisma
-- `address: { select }`) cannot return the job when the address row is hidden. Backend must load the job and the address separately
-- (see handoffs/2026-12-15-db-to-backend-sec32.md) and may ask app_job_site_windows() for opensAt / closesAt / visible.

CREATE FUNCTION job_site_lead_time() RETURNS interval LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT interval '24 hours' $$;
CREATE FUNCTION job_site_retention() RETURNS interval LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT interval '48 hours' $$;
REVOKE ALL ON FUNCTION job_site_lead_time() FROM PUBLIC;
REVOKE ALL ON FUNCTION job_site_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION job_site_lead_time() TO dispatchly_app;
GRANT EXECUTE ON FUNCTION job_site_retention() TO dispatchly_app;

-- When the window opens for a job starting at p_start.
CREATE FUNCTION app_job_site_opens_at(p_start timestamptz) RETURNS timestamptz LANGUAGE sql STABLE PARALLEL SAFE AS
  $$ SELECT p_start - job_site_lead_time() $$;

-- When the window closes: NULL while the job is open (SCHEDULED / IN_PROGRESS). A closed job with no closing time (cannot happen:
-- CHECK constraints) yields the epoch, so it fails closed.
CREATE FUNCTION app_job_site_closes_at(p_status "JobStatus", p_completed timestamptz, p_cancelled timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT CASE p_status
    WHEN 'DONE'      THEN coalesce(p_completed + job_site_retention(), '-infinity'::timestamptz)
    WHEN 'PAID'      THEN coalesce(p_completed + job_site_retention(), '-infinity'::timestamptz)
    WHEN 'CANCELLED' THEN coalesce(p_cancelled + job_site_retention(), '-infinity'::timestamptz)
    ELSE NULL END
$$;

CREATE FUNCTION app_job_site_visible(p_status "JobStatus", p_start timestamptz, p_completed timestamptz, p_cancelled timestamptz)
RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT now() >= app_job_site_opens_at(p_start)
     AND coalesce(now() < app_job_site_closes_at(p_status, p_completed, p_cancelled), true)
$$;

-- Why the policies below spell the EXISTS out and do not call a helper function: a SQL function that contains a subquery cannot be inlined,
-- so the planner could not see inside it. Written in the policy, the planner probes jobs_address_live_idx and job_assignments(jobId, userId)
-- once per candidate address, instead of walking the person's whole job history (10 000 rows for a crew member of years' standing).
-- SECURITY INVOKER throughout: RLS on jobs and job_assignments applies inside (an assignment row is visible only to its own person).
CREATE INDEX jobs_address_live_idx ON "jobs" ("addressId") WHERE "deletedAt" IS NULL;

-- For the API and the crew screen: per job, when the site opens and closes and whether it is open now. Only jobs the caller can read.
CREATE FUNCTION app_job_site_windows(p_job_ids uuid[])
RETURNS TABLE ("jobId" uuid, "opensAt" timestamptz, "closesAt" timestamptz, "visible" boolean) LANGUAGE sql STABLE AS $$
  SELECT j."id", app_job_site_opens_at(j."scheduledStart"), app_job_site_closes_at(j."status", j."completedAt", j."cancelledAt"),
         app_job_site_visible(j."status", j."scheduledStart", j."completedAt", j."cancelledAt")
    FROM "jobs" j WHERE j."id" = ANY (p_job_ids) AND j."deletedAt" IS NULL
$$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app_job_site_opens_at(timestamptz)',
    'app_job_site_closes_at("JobStatus", timestamptz, timestamptz)',
    'app_job_site_visible("JobStatus", timestamptz, timestamptz, timestamptz)',
    'app_job_site_windows(uuid[])']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO dispatchly_app', f);
  END LOOP;
END $$;

-- STAFF customers: leads as before; jobs only inside the window. (Every STAFF read of customers, customer_notes and the address UPDATE
-- policy goes through this function, so one change narrows them all.)
CREATE OR REPLACE FUNCTION app_staff_customer_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT app_staff_lead_customer_ids()
  UNION
  SELECT j."customerId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
   WHERE a."companyId" = app_company_id() AND a."userId" = app_user_id() AND j."deletedAt" IS NULL
     AND app_job_site_visible(j."status", j."scheduledStart", j."completedAt", j."cancelledAt")
$$;

-- addresses: STAFF = customers of own leads, plus the site of own jobs inside the window
DROP POLICY addresses_staff_read ON "addresses";
CREATE POLICY addresses_staff_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND ("customerId" IN (SELECT app_staff_lead_customer_ids())
              OR EXISTS (SELECT 1 FROM "jobs" j JOIN "job_assignments" a ON a."jobId" = j."id"
                          WHERE j."addressId" = "addresses"."id" AND j."deletedAt" IS NULL
                            AND a."companyId" = app_company_id() AND a."userId" = app_user_id()
                            AND app_job_site_visible(j."status", j."scheduledStart", j."completedAt", j."cancelledAt"))));

-- addresses: SUBCONTRACTOR = the site of own jobs inside the window
DROP POLICY addresses_subcontractor_read ON "addresses";
CREATE POLICY addresses_subcontractor_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "jobs" j JOIN "job_assignments" a ON a."jobId" = j."id"
                          WHERE j."addressId" = "addresses"."id" AND j."deletedAt" IS NULL
                            AND a."companyId" = app_company_id() AND a."userId" = app_user_id()
                            AND app_job_site_visible(j."status", j."scheduledStart", j."completedAt", j."cancelledAt")));

/* DOWN (manual): crew see the site and STAFF the customer of every job they were ever assigned to (the SEC-32 exposure).
DROP POLICY addresses_subcontractor_read ON "addresses";
CREATE POLICY addresses_subcontractor_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "jobs" j JOIN "job_assignments" a ON a."jobId" = j."id"
                     WHERE j."addressId" = "addresses"."id" AND a."userId" = app_user_id()));
DROP POLICY addresses_staff_read ON "addresses";
CREATE POLICY addresses_staff_read ON "addresses" FOR SELECT
  USING ("companyId" = app_company_id() AND app_role() = 'STAFF' AND app_city_ok("cityId")
         AND ("customerId" IN (SELECT app_staff_lead_customer_ids())
              OR "id" IN (SELECT j."addressId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
                           WHERE a."userId" = app_user_id() AND j."deletedAt" IS NULL)));
CREATE OR REPLACE FUNCTION app_staff_customer_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $f$
  SELECT app_staff_lead_customer_ids()
  UNION
  SELECT j."customerId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId"
   WHERE a."companyId" = app_company_id() AND a."userId" = app_user_id() AND j."deletedAt" IS NULL
$f$;
DROP FUNCTION app_job_site_windows(uuid[]);
DROP INDEX jobs_address_live_idx;
DROP FUNCTION app_job_site_visible("JobStatus", timestamptz, timestamptz, timestamptz);
DROP FUNCTION app_job_site_closes_at("JobStatus", timestamptz, timestamptz);
DROP FUNCTION app_job_site_opens_at(timestamptz);
DROP FUNCTION job_site_retention(); DROP FUNCTION job_site_lead_time(); */
