-- Phase 3 (3/6): the job state machine, with timestamps (SPEC 4.6, rule 3).
--
--   SCHEDULED -> IN_PROGRESS -> DONE -> PAID, and CANCELLED from SCHEDULED or IN_PROGRESS.
--   DONE -> IN_PROGRESS (reopen) is for managers only; PAID and CANCELLED are final. Nothing is skipped (SCHEDULED -> DONE is refused,
--   for every role). A new job starts SCHEDULED.
--
-- Timestamps:
--   startedAt   set on the move to IN_PROGRESS; completedAt and onSiteMinutes (whole minutes since startedAt) on the move to DONE;
--               cancelledAt on CANCELLED. For STAFF and SUBCONTRACTOR the database always uses its own clock and refuses to
--               rewrite them afterwards (a phone with a wrong clock, or a crew member padding their hours, cannot change them).
--               Managers and the owner may supply or correct them.
--   CHECKs (NOT VALID, so an older dev row does not block the migration; every new or changed row is checked):
--     IN_PROGRESS / DONE / PAID need startedAt; DONE / PAID need completedAt, not before startedAt; CANCELLED needs cancelledAt and
--     a reason (3..500 chars), and only a cancelled job has either.
--
-- DONE guard (rule 3, extended): all REQUIRED checklist items are ticked, and a job whose service has an active checklist template
-- cannot be DONE with an EMPTY checklist (emptying it was the way round the old rule). Items are only added or removed while the
-- job is SCHEDULED (existing policy); this migration also freezes `required` once the job has started, so an item cannot be
-- waived after the fact.
--
-- job_status_events: append-only history of every status change (who, when, from, to), written by a SECURITY DEFINER trigger so
-- no role can forge or edit it (the app role has SELECT only). It feeds the job timeline and on-time metrics.
-- Visible to managers of the city and to crew assigned to the job.

ALTER TABLE "jobs" ADD COLUMN "cancelledAt" TIMESTAMPTZ(3);
ALTER TABLE "jobs" ADD COLUMN "cancelReason" TEXT;
ALTER TABLE "jobs" ADD CONSTRAINT jobs_cancel_shape CHECK (
  ("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)
  AND ("status" = 'CANCELLED' OR "cancelReason" IS NULL)
  AND ("status" <> 'CANCELLED' OR char_length(btrim(coalesce("cancelReason", ''))) BETWEEN 3 AND 500)) NOT VALID;
ALTER TABLE "jobs" ADD CONSTRAINT jobs_progress_shape CHECK (
  ("status" NOT IN ('IN_PROGRESS', 'DONE', 'PAID') OR "startedAt" IS NOT NULL)
  AND ("status" NOT IN ('DONE', 'PAID') OR "completedAt" IS NOT NULL)
  AND ("startedAt" IS NULL OR "completedAt" IS NULL OR "completedAt" >= "startedAt")
  AND ("onSiteMinutes" IS NULL OR "onSiteMinutes" >= 0)) NOT VALID;

CREATE FUNCTION jobs_state_machine() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  mins integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'SCHEDULED' THEN
      RAISE EXCEPTION 'a new job starts SCHEDULED, not %', NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'SCHEDULED'   AND NEW."status" IN ('IN_PROGRESS', 'CANCELLED'))
         OR (OLD."status" = 'IN_PROGRESS' AND NEW."status" IN ('DONE', 'CANCELLED'))
         OR (OLD."status" = 'DONE'        AND NEW."status" IN ('PAID', 'IN_PROGRESS'))) THEN
      RAISE EXCEPTION 'job % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DONE' AND NEW."status" = 'IN_PROGRESS' AND app_is_field() THEN
      RAISE EXCEPTION 'only a manager reopens job %', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW."status" = 'IN_PROGRESS' AND OLD."status" = 'SCHEDULED' THEN
      NEW."startedAt" := CASE WHEN app_is_field() THEN now() ELSE coalesce(NEW."startedAt", now()) END;
    ELSIF NEW."status" = 'IN_PROGRESS' THEN                       -- reopened
      NEW."completedAt" := NULL; NEW."onSiteMinutes" := NULL;
    ELSIF NEW."status" = 'DONE' THEN
      NEW."completedAt" := CASE WHEN app_is_field() THEN now() ELSE coalesce(NEW."completedAt", now()) END;
      mins := greatest(0, floor(extract(epoch FROM (NEW."completedAt" - NEW."startedAt")) / 60))::integer;
      NEW."onSiteMinutes" := CASE WHEN app_is_field() THEN mins ELSE coalesce(NEW."onSiteMinutes", mins) END;
    ELSIF NEW."status" = 'CANCELLED' THEN
      NEW."cancelledAt" := coalesce(NEW."cancelledAt", now());
    END IF;
  ELSIF app_is_field()
        AND (NEW."startedAt", NEW."completedAt", NEW."onSiteMinutes")
            IS DISTINCT FROM (OLD."startedAt", OLD."completedAt", OLD."onSiteMinutes") THEN
    RAISE EXCEPTION 'job % times are set by the database and cannot be edited by crew', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
-- trigger names sort after jobs_field_guard (which rejects columns a field role may not touch) and before jobs_status_guard
CREATE TRIGGER jobs_state_machine BEFORE INSERT OR UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_state_machine();

-- rule 3, extended (replaces the function from the invariants migration; the PAID half is unchanged)
CREATE OR REPLACE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID')
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id" AND c."required" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id")
       AND EXISTS (SELECT 1 FROM "checklist_templates" t
                    WHERE t."companyId" = NEW."companyId" AND t."serviceId" = NEW."serviceId" AND t."active" AND t."required"
                      AND (t."cityId" IS NULL OR t."cityId" = NEW."cityId")) THEN
      RAISE EXCEPTION 'job % cannot be % without its checklist (the service has a template)', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
      WHERE i."jobId" = NEW."id" AND i."companyId" = NEW."companyId" AND p."status" = 'SUCCEEDED'
    ) THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- `required` is frozen once the job has started (the rest of the function is the one from the role-matrix migration)
CREATE OR REPLACE FUNCTION checklist_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."jobId" IS DISTINCT FROM OLD."jobId" AND app_role() IS NOT NULL THEN
    RAISE EXCEPTION 'checklist item % cannot move to another job', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."required" IS DISTINCT FROM OLD."required" AND app_role() IS NOT NULL
     AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = OLD."jobId" AND j."status" <> 'SCHEDULED') THEN
    RAISE EXCEPTION 'checklist item % cannot be waived after the job has started', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_is_field() THEN
    IF (to_jsonb(NEW) - ARRAY['done', 'doneAt', 'doneById']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['done', 'doneAt', 'doneById']) THEN
      RAISE EXCEPTION 'field roles may only tick checklist items (item %)', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."doneById" IS DISTINCT FROM (CASE WHEN NEW."done" THEN app_user_id() END) THEN
      RAISE EXCEPTION 'checklist item % must be ticked as the signed-in user', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ───── job_status_events ─────
CREATE TABLE "job_status_events" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "fromStatus" "JobStatus",
    "toStatus" "JobStatus" NOT NULL,
    "actorId" UUID,
    "at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "job_status_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "job_status_events_jobId_at_idx" ON "job_status_events"("jobId", "at");
CREATE INDEX "job_status_events_companyId_cityId_at_idx" ON "job_status_events"("companyId", "cityId", "at" DESC);
ALTER TABLE "job_status_events" ADD CONSTRAINT "job_status_events_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_status_events" ADD CONSTRAINT "job_status_events_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_status_events" ADD CONSTRAINT "job_status_events_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "job_status_events" ADD CONSTRAINT "job_status_events_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("actorId") ON UPDATE CASCADE;

CREATE FUNCTION job_status_events_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."status" IS NOT DISTINCT FROM OLD."status" THEN RETURN NULL; END IF;
  INSERT INTO "job_status_events" ("id", "companyId", "cityId", "jobId", "fromStatus", "toStatus", "actorId", "at")
  VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", NEW."id",
          CASE WHEN TG_OP = 'UPDATE' THEN OLD."status" END, NEW."status", app_user_id(),
          CASE WHEN TG_OP = 'INSERT' THEN NEW."createdAt"
               ELSE coalesce(CASE NEW."status" WHEN 'IN_PROGRESS' THEN NEW."startedAt" WHEN 'DONE' THEN NEW."completedAt"
                                               WHEN 'CANCELLED' THEN NEW."cancelledAt" END, NEW."updatedAt") END);
  RETURN NULL;
END $$;
CREATE TRIGGER job_status_events_write AFTER INSERT OR UPDATE OF "status" ON "jobs" FOR EACH ROW EXECUTE FUNCTION job_status_events_write();

-- append-only, even for the owner: UPDATE and DELETE raise when issued as a statement; only an FK action (a hard-deleted job
-- cascades, a hard-deleted user clears actorId) gets through, as with the messages log. Only the trigger above inserts.
CREATE FUNCTION job_status_events_forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'job_status_events is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_status_events_append_only BEFORE UPDATE ON "job_status_events"
  FOR EACH ROW EXECUTE FUNCTION job_status_events_forbid_update();
CREATE TRIGGER job_status_events_no_delete BEFORE DELETE ON "job_status_events"
  FOR EACH ROW EXECUTE FUNCTION forbid_direct_delete();
ALTER TABLE "job_status_events" ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON "job_status_events" TO dispatchly_app;
CREATE POLICY job_status_events_manager ON "job_status_events" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY job_status_events_field ON "job_status_events" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_field()
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "job_status_events"."jobId" AND a."userId" = app_user_id()));

-- a history row for each job that already exists (current status only; the earlier steps are not known)
INSERT INTO "job_status_events" ("id", "companyId", "cityId", "jobId", "fromStatus", "toStatus", "actorId", "at")
SELECT gen_random_uuid(), j."companyId", j."cityId", j."id", NULL, j."status", NULL, j."createdAt" FROM "jobs" j;

/* DOWN (manual): the status history is lost (export first). The two replaced functions go back to their earlier bodies.
DROP TRIGGER job_status_events_write ON "jobs"; DROP TABLE "job_status_events"; DROP FUNCTION job_status_events_write(); DROP FUNCTION job_status_events_forbid_update();
CREATE OR REPLACE FUNCTION checklist_items_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW."jobId" IS DISTINCT FROM OLD."jobId" AND app_role() IS NOT NULL THEN
    RAISE EXCEPTION 'checklist item % cannot move to another job', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_is_field() THEN
    IF (to_jsonb(NEW) - ARRAY['done', 'doneAt', 'doneById']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['done', 'doneAt', 'doneById']) THEN
      RAISE EXCEPTION 'field roles may only tick checklist items (item %)', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."doneById" IS DISTINCT FROM (CASE WHEN NEW."done" THEN app_user_id() END) THEN
      RAISE EXCEPTION 'checklist item % must be ticked as the signed-in user', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $f$;
CREATE OR REPLACE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID') AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID' AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (SELECT 1 FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId" WHERE i."jobId" = NEW."id" AND p."status" = 'SUCCEEDED') THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER jobs_state_machine ON "jobs"; DROP FUNCTION jobs_state_machine();
ALTER TABLE "jobs" DROP CONSTRAINT jobs_progress_shape, DROP CONSTRAINT jobs_cancel_shape;
ALTER TABLE "jobs" DROP COLUMN "cancelReason", DROP COLUMN "cancelledAt"; */
