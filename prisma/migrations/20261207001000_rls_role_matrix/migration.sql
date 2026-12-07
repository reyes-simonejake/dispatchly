-- Role matrix for the money, job and checklist tables (security review SEC-01, SEC-03, SEC-04).
--
-- Before: one "internal" bucket (every role except SUBCONTRACTOR) could write everything city-scoped. A STAFF
-- member (a cleaner, SPEC section 3) could delete the checklist, insert a SUCCEEDED payment, mark the job PAID,
-- rewrite invoice totals and read every crew member's payout. A subcontractor could repoint its job at another
-- city's address and delete checklist items to get past the DONE guard.
--
-- After (RLS = who may touch which ROW; triggers = which COLUMNS a field role may change):
--   helper app_is_manager()  = ADMIN, SYSTEM, CITY_MANAGER
--   helper app_is_field()    = STAFF, SUBCONTRACTOR (people doing assigned jobs)
--
--   table              manager (ADMIN/SYSTEM/CITY_MANAGER)        STAFF                         SUBCONTRACTOR
--   invoices           read + write, own city                     none                          none
--   invoice_lines      read + write, own city                     none                          none
--   payments           read, own city; write = ADMIN/SYSTEM only  none                          none
--   jobs               read + write, own city                     read + progress update on     same as STAFF
--                                                                 ASSIGNED jobs only
--   job_assignments    read + write, own city                     own row only (own payout)     own row only
--   checklist_items    read + update; INSERT/DELETE only while    read + tick on assigned jobs  same as STAFF
--                      the job is SCHEDULED                       (SCHEDULED / IN_PROGRESS)
--   customers, leads, quotes, bookings, addresses, lead_routing_decisions: unchanged (STAFF keeps the
--   coordinator access it had; the money tables above are what it loses).
--
-- A field role may update a job only in: status, startedAt, completedAt, onSiteMinutes, notes,
-- customerConfirmedAt, updatedAt (mirrors CrewJobUpdateInput in packages/shared), and may only move
-- SCHEDULED/IN_PROGRESS -> IN_PROGRESS/DONE (never PAID, CANCELLED or back). It may tick checklist items
-- (done, doneAt, doneById = itself) and nothing else. New columns on these tables are locked to field roles by default.
-- The triggers read the session role, so the owner (migrations, seed, no app.role) is never restricted by them.

CREATE FUNCTION app_is_manager() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(app_role() IN ('ADMIN', 'SYSTEM', 'CITY_MANAGER'), false) $$;
CREATE FUNCTION app_is_field() RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT coalesce(app_role() IN ('STAFF', 'SUBCONTRACTOR'), false) $$;

-- ───── SEC-01: money tables ─────
DROP POLICY invoices_tenant_city      ON "invoices";
DROP POLICY invoice_lines_tenant_city ON "invoice_lines";
DROP POLICY payments_tenant_city      ON "payments";

CREATE POLICY invoices_manager ON "invoices" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY invoice_lines_manager ON "invoice_lines" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
-- Payments are the proof that a job is PAID: city managers read them, only ADMIN / SYSTEM (Stripe webhook,
-- manual entry) create or change them.
CREATE POLICY payments_read ON "payments" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY payments_admin_write ON "payments" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- ───── jobs: managers by city; field roles only the jobs they are assigned to ─────
DROP POLICY jobs_internal               ON "jobs";
DROP POLICY jobs_subcontractor_read     ON "jobs";
DROP POLICY jobs_subcontractor_progress ON "jobs";

CREATE POLICY jobs_manager ON "jobs" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
-- job_assignments is itself filtered to the caller's own rows, so this cannot reveal other crews.
CREATE POLICY jobs_field_read ON "jobs" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "jobs"."id" AND a."userId" = app_user_id()));
CREATE POLICY jobs_field_progress ON "jobs" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "jobs"."id" AND a."userId" = app_user_id()))
  WITH CHECK ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "jobs"."id" AND a."userId" = app_user_id()));

-- SEC-03: which columns a field role may change.
CREATE FUNCTION jobs_field_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed text[] := ARRAY['status', 'startedAt', 'completedAt', 'onSiteMinutes', 'notes', 'customerConfirmedAt', 'updatedAt'];
BEGIN
  IF NOT app_is_field() THEN RETURN NEW; END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'field roles may only update progress fields on a job (job %)', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status"
     AND NOT (OLD."status" IN ('SCHEDULED', 'IN_PROGRESS') AND NEW."status" IN ('IN_PROGRESS', 'DONE')) THEN
    RAISE EXCEPTION 'field roles cannot move job % from % to %', OLD."id", OLD."status", NEW."status"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_field_guard BEFORE UPDATE ON "jobs"
  FOR EACH ROW EXECUTE FUNCTION jobs_field_guard();

-- ───── job_assignments (carries payoutMinor): managers by city; field roles their own row only ─────
DROP POLICY job_assignments_internal ON "job_assignments";
DROP POLICY job_assignments_own      ON "job_assignments";
CREATE POLICY job_assignments_manager ON "job_assignments" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY job_assignments_own ON "job_assignments" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_field() AND "userId" = app_user_id());

-- ───── SEC-04: checklist_items ─────
DROP POLICY checklist_internal      ON "checklist_items";
DROP POLICY checklist_subcontractor ON "checklist_items";

CREATE POLICY checklist_manager_read ON "checklist_items" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY checklist_manager_update ON "checklist_items" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
-- Items are added or removed only while the job has not started, so rule 3 (DONE needs a complete checklist)
-- cannot be defeated by emptying or pre-ticking the list afterwards.
CREATE POLICY checklist_manager_insert ON "checklist_items" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId")
              AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = "checklist_items"."jobId" AND j."status" = 'SCHEDULED'));
CREATE POLICY checklist_manager_delete ON "checklist_items" FOR DELETE
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId")
         AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = "checklist_items"."jobId" AND j."status" = 'SCHEDULED'));

CREATE POLICY checklist_field_read ON "checklist_items" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id()));
CREATE POLICY checklist_field_tick ON "checklist_items" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id())
         AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = "checklist_items"."jobId" AND j."status" IN ('SCHEDULED', 'IN_PROGRESS')))
  WITH CHECK ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id())
         AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = "checklist_items"."jobId" AND j."status" IN ('SCHEDULED', 'IN_PROGRESS')));

CREATE FUNCTION checklist_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- An item never moves to another job (that would sidestep the SCHEDULED rule above).
  IF NEW."jobId" IS DISTINCT FROM OLD."jobId" AND app_role() IS NOT NULL THEN
    RAISE EXCEPTION 'checklist item % cannot move to another job', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_is_field() THEN
    IF (to_jsonb(NEW) - ARRAY['done', 'doneAt', 'doneById']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['done', 'doneAt', 'doneById']) THEN
      RAISE EXCEPTION 'field roles may only tick checklist items (item %)', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- done = true must be attributed to the caller; done = false clears the attribution.
    IF NEW."doneById" IS DISTINCT FROM (CASE WHEN NEW."done" THEN app_user_id() END) THEN
      RAISE EXCEPTION 'checklist item % must be ticked as the signed-in user', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER checklist_items_guard BEFORE UPDATE ON "checklist_items"
  FOR EACH ROW EXECUTE FUNCTION checklist_items_guard();

/* DOWN (manual): restores the pre-review policies (every non-subcontractor writes; subcontractors FOR ALL on checklists).
DROP TRIGGER checklist_items_guard ON "checklist_items"; DROP FUNCTION checklist_items_guard();
DROP POLICY checklist_field_tick ON "checklist_items";
DROP POLICY checklist_field_read ON "checklist_items";
DROP POLICY checklist_manager_delete ON "checklist_items";
DROP POLICY checklist_manager_insert ON "checklist_items";
DROP POLICY checklist_manager_update ON "checklist_items";
DROP POLICY checklist_manager_read ON "checklist_items";
CREATE POLICY checklist_internal ON "checklist_items" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY checklist_subcontractor ON "checklist_items" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id()))
  WITH CHECK ("companyId" = app_company_id() AND app_is_crew_external()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "checklist_items"."jobId" AND a."userId" = app_user_id()));
DROP POLICY job_assignments_own ON "job_assignments";
DROP POLICY job_assignments_manager ON "job_assignments";
CREATE POLICY job_assignments_internal ON "job_assignments" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY job_assignments_own ON "job_assignments" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_crew_external() AND "userId" = app_user_id());
DROP TRIGGER jobs_field_guard ON "jobs"; DROP FUNCTION jobs_field_guard();
DROP POLICY jobs_field_progress ON "jobs";
DROP POLICY jobs_field_read ON "jobs";
DROP POLICY jobs_manager ON "jobs";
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
DROP POLICY payments_admin_write ON "payments"; DROP POLICY payments_read ON "payments";
DROP POLICY invoice_lines_manager ON "invoice_lines"; DROP POLICY invoices_manager ON "invoices";
CREATE POLICY invoices_tenant_city ON "invoices" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY invoice_lines_tenant_city ON "invoice_lines" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY payments_tenant_city ON "payments" FOR ALL
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
DROP FUNCTION app_is_field(); DROP FUNCTION app_is_manager(); */
