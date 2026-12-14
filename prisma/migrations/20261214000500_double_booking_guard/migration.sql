-- Phase 3 (5/6): double-booking is impossible unless a manager overrides with a reason (SPEC 4.4; Phase 3 exit checklist).
--
-- THE RULE. A person (STAFF or SUBCONTRACTOR; a "crew" is simply the people assigned to a job) cannot hold two active job
-- assignments whose BUSY WINDOWS overlap. The busy window of an assignment is [job.scheduledStart, job.scheduledEnd + the city's
-- travelBufferMin), so a 30-minute buffer means a job cannot start less than 30 minutes after the previous one ends. The window is
-- stored on the assignment (slotStart, slotEnd), maintained by the database from the job, never written by the app.
--   * job_assignments_no_double_booking: EXCLUDE USING gist (userId =, tstzrange(slotStart, slotEnd) &&) WHERE (active AND overrideId IS NULL).
--     Race-proof: two concurrent inserts cannot both pass. Needs btree_gist (a trusted extension; on Neon the database owner can create it).
--   * the BEFORE trigger job_assignments_slot also checks the NEW row against EVERY active row of that person, overridden ones
--     included (an exclusion constraint skips rows outside its WHERE, so on its own it would let a normal booking overlap an
--     overridden one). Both raise SQLSTATE 23P01 (exclusion_violation): map it to HTTP 409 "double booked".
--   * a cancelled or soft-deleted job releases its slot (active = false); a reschedule moves it (jobs trigger below) and is checked again.
--
-- THE OVERRIDE. A manager (ADMIN or CITY_MANAGER, never SYSTEM, never crew) records WHY with app_schedule_override(job, user, start,
-- end, reason): one row in schedule_overrides (reason 5..500 chars, the actor, the window approved, the conflicts that existed, as
-- evidence), and an audit_logs row (action OVERRIDE, reason, actor) written by a trigger so it cannot be skipped. The override then lets
-- THAT job's assignment for THAT person overlap inside the approved window: the assignment trigger attaches it (assignment.overrideId)
-- when it is needed. One override is used by one assignment (unique), and it stops covering the row if the job moves outside the window.
-- Flow for the API: try the assignment or reschedule; on 23P01 ask the manager for a reason; call app_schedule_override; repeat the
-- same statement. schedule_overrides is append-only for every role.
--
-- ADVISORY CHECKS (not enforced, so a manager can still decide): app_schedule_check() lists DOUBLE_BOOKED, TIME_OFF (approved) and
-- OUTSIDE_HOURS (not inside the person's weekly working hours, nor an availability window) for a person and a time range. Use it for the
-- calendar warning and the crew suggestion. Outside-area is app_in_service_area() (migration 1).
-- Changing a city's travelBufferMin affects jobs scheduled or moved afterwards, not the slots already stored.
--
-- EXISTING DATA. Rows that already overlap (only demo data can) get a migrated override (reason "Migrated: ...", actor = the company's
-- first ADMIN) for every row that overlaps an EARLIER one, so the constraint can be created.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE "schedule_overrides" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "actorId" UUID NOT NULL,
    "slotStart" TIMESTAMPTZ(3) NOT NULL,
    "slotEnd" TIMESTAMPTZ(3) NOT NULL,
    "conflicts" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_overrides_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "schedule_overrides_id_companyId_jobId_userId_key" ON "schedule_overrides"("id", "companyId", "jobId", "userId");
CREATE INDEX "schedule_overrides_jobId_userId_idx" ON "schedule_overrides"("jobId", "userId");
CREATE INDEX "schedule_overrides_companyId_cityId_createdAt_idx" ON "schedule_overrides"("companyId", "cityId", "createdAt" DESC);
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "schedule_overrides" ADD CONSTRAINT "schedule_overrides_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "schedule_overrides" ADD CONSTRAINT schedule_overrides_reason_len CHECK (char_length(btrim("reason")) BETWEEN 5 AND 500);
ALTER TABLE "schedule_overrides" ADD CONSTRAINT schedule_overrides_slot_order CHECK ("slotEnd" > "slotStart");
ALTER TABLE "schedule_overrides" ADD CONSTRAINT schedule_overrides_conflicts_array CHECK (jsonb_typeof("conflicts") = 'array');

ALTER TABLE "job_assignments" ADD COLUMN "slotStart" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "job_assignments" ADD COLUMN "slotEnd" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "job_assignments" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "job_assignments" ADD COLUMN "overrideId" UUID;

-- backfill the window from the job and its city's buffer
UPDATE "job_assignments" a
   SET "slotStart" = j."scheduledStart",
       "slotEnd"   = j."scheduledEnd" + make_interval(mins => c."travelBufferMin"),
       "active"    = (j."status" <> 'CANCELLED' AND j."deletedAt" IS NULL)
  FROM "jobs" j JOIN "cities" c ON c."id" = j."cityId" AND c."companyId" = j."companyId"
 WHERE j."id" = a."jobId" AND j."companyId" = a."companyId";

-- existing overlaps: one migrated override per row that overlaps an earlier row of the same person
INSERT INTO "schedule_overrides" ("id", "companyId", "cityId", "jobId", "userId", "reason", "actorId", "slotStart", "slotEnd", "conflicts")
SELECT gen_random_uuid(), a."companyId", a."cityId", a."jobId", a."userId",
       'Migrated: this booking overlapped another one before the double-booking guard existed',
       coalesce((SELECT u."id" FROM "users" u WHERE u."companyId" = a."companyId" AND u."role" = 'ADMIN' ORDER BY u."createdAt", u."id" LIMIT 1), a."userId"),
       a."slotStart", a."slotEnd", '[]'::jsonb
  FROM "job_assignments" a
 WHERE a."active" AND EXISTS (
   SELECT 1 FROM "job_assignments" b
    WHERE b."companyId" = a."companyId" AND b."userId" = a."userId" AND b."active" AND b."id" <> a."id"
      AND tstzrange(b."slotStart", b."slotEnd") && tstzrange(a."slotStart", a."slotEnd")
      AND (b."slotStart", b."id") < (a."slotStart", a."id"));
UPDATE "job_assignments" a SET "overrideId" = o."id"
  FROM "schedule_overrides" o WHERE o."jobId" = a."jobId" AND o."userId" = a."userId" AND o."companyId" = a."companyId";

-- (overrideId, companyId, jobId, userId) -> the override: an override only ever covers its own job and person.
-- NO ACTION (not RESTRICT) so a hard-deleted job can cascade to both tables in one statement.
ALTER TABLE "job_assignments" ADD CONSTRAINT "job_assignments_overrideId_companyId_jobId_userId_fkey"
  FOREIGN KEY ("overrideId", "companyId", "jobId", "userId") REFERENCES "schedule_overrides"("id", "companyId", "jobId", "userId") ON DELETE NO ACTION ON UPDATE CASCADE;
ALTER TABLE "job_assignments" ADD CONSTRAINT job_assignments_slot_order CHECK ("slotEnd" > "slotStart");
CREATE UNIQUE INDEX job_assignments_override_once ON "job_assignments"("overrideId") WHERE "overrideId" IS NOT NULL;
ALTER TABLE "job_assignments" ADD CONSTRAINT job_assignments_no_double_booking
  EXCLUDE USING gist ("userId" WITH =, tstzrange("slotStart", "slotEnd") WITH &&) WHERE ("active" AND "overrideId" IS NULL);
-- "jobs by staff + date" without joining jobs: a person's day or week, in time order
CREATE INDEX job_assignments_user_slot_idx ON "job_assignments"("userId", "slotStart") WHERE "active";

-- ───── the assignment's window, the conflict check, the override attach ─────
CREATE FUNCTION job_assignments_slot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  jb record;
  hit record;
BEGIN
  SELECT j."scheduledStart", j."scheduledEnd", j."status", j."deletedAt", c."travelBufferMin" AS buf INTO jb
    FROM "jobs" j JOIN "cities" c ON c."id" = j."cityId" AND c."companyId" = j."companyId"
   WHERE j."id" = NEW."jobId" AND j."companyId" = NEW."companyId";
  IF NOT FOUND THEN RETURN NEW; END IF;             -- the foreign key reports the missing job
  NEW."slotStart" := jb."scheduledStart";
  NEW."slotEnd"   := jb."scheduledEnd" + make_interval(mins => jb.buf);
  NEW."active"    := jb."status" <> 'CANCELLED' AND jb."deletedAt" IS NULL;

  -- an override only counts while it covers the whole window
  IF NEW."overrideId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "schedule_overrides" o WHERE o."id" = NEW."overrideId" AND o."slotStart" <= NEW."slotStart" AND o."slotEnd" >= NEW."slotEnd") THEN
    NEW."overrideId" := NULL;
  END IF;

  -- an UPDATE that leaves the window, the person and the active flag alone is not a new booking: no re-check (otherwise touching a
  -- normal row that an override later overlapped would fail)
  IF TG_OP = 'UPDATE' AND (NEW."slotStart", NEW."slotEnd", NEW."active", NEW."userId")
                          IS NOT DISTINCT FROM (OLD."slotStart", OLD."slotEnd", OLD."active", OLD."userId") THEN
    RETURN NEW;
  END IF;

  -- Only managers (and the owner) get a verdict. Row-level security checks an INSERT AFTER this trigger, so a crew member trying to
  -- insert an assignment must not be told who is busy when: they fall through to the policy, which refuses them.
  IF app_role() IS NOT NULL AND NOT app_is_manager() THEN RETURN NEW; END IF;

  IF NEW."active" THEN
    SELECT a."jobId", a."cityId", a."slotStart", a."slotEnd" INTO hit
      FROM "job_assignments" a
     WHERE a."companyId" = NEW."companyId" AND a."userId" = NEW."userId" AND a."active" AND a."id" <> NEW."id"
       AND tstzrange(a."slotStart", a."slotEnd") && tstzrange(NEW."slotStart", NEW."slotEnd")
     ORDER BY a."slotStart" LIMIT 1;
    IF FOUND AND NEW."overrideId" IS NULL THEN
      SELECT o."id" INTO NEW."overrideId" FROM "schedule_overrides" o
       WHERE o."companyId" = NEW."companyId" AND o."jobId" = NEW."jobId" AND o."userId" = NEW."userId"
         AND o."slotStart" <= NEW."slotStart" AND o."slotEnd" >= NEW."slotEnd"
         AND NOT EXISTS (SELECT 1 FROM "job_assignments" x WHERE x."overrideId" = o."id" AND x."id" <> NEW."id")
       ORDER BY o."createdAt" DESC, o."id" LIMIT 1;
      IF NEW."overrideId" IS NULL THEN
        -- the other job's id only when it is in a city the caller can see (a shared crew member may be busy in another city)
        RAISE EXCEPTION '%', format('user %s is already booked between %s and %s%s; a manager can override with a reason',
                                    NEW."userId", hit."slotStart", hit."slotEnd",
                                    CASE WHEN app_role() IS NULL OR app_city_ok(hit."cityId") THEN ' (job ' || hit."jobId" || ')' ELSE '' END)
          USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'job_assignments_no_double_booking',
                HINT = 'call app_schedule_override(job, user, start, end, reason), then repeat the statement';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_assignments_slot BEFORE INSERT OR UPDATE ON "job_assignments" FOR EACH ROW EXECUTE FUNCTION job_assignments_slot();

-- a reschedule, cancel or soft delete re-runs the assignment trigger for the job's people (and is refused on a new conflict)
CREATE FUNCTION jobs_sync_assignments() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE "job_assignments" SET "slotStart" = "slotStart" WHERE "jobId" = NEW."id" AND "companyId" = NEW."companyId";
  RETURN NULL;
END $$;
CREATE TRIGGER jobs_sync_assignments AFTER UPDATE OF "scheduledStart", "scheduledEnd", "status", "deletedAt" ON "jobs"
  FOR EACH ROW WHEN (OLD."scheduledStart" IS DISTINCT FROM NEW."scheduledStart" OR OLD."scheduledEnd" IS DISTINCT FROM NEW."scheduledEnd"
                     OR OLD."status" IS DISTINCT FROM NEW."status" OR OLD."deletedAt" IS DISTINCT FROM NEW."deletedAt")
  EXECUTE FUNCTION jobs_sync_assignments();

-- ───── overrides: append-only, audited, managers only ─────
CREATE FUNCTION schedule_overrides_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "before", "after", "reason", "createdAt")
  VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", NEW."actorId", 'OVERRIDE', 'schedule_override', NEW."id"::text, NULL,
          jsonb_build_object('jobId', NEW."jobId", 'userId', NEW."userId", 'slotStart', NEW."slotStart", 'slotEnd', NEW."slotEnd", 'conflicts', NEW."conflicts"),
          NEW."reason", now());
  RETURN NULL;
END $$;
CREATE TRIGGER schedule_overrides_audit AFTER INSERT ON "schedule_overrides" FOR EACH ROW EXECUTE FUNCTION schedule_overrides_audit();

CREATE FUNCTION schedule_overrides_forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'schedule_overrides is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER schedule_overrides_append_only BEFORE UPDATE ON "schedule_overrides"
  FOR EACH ROW EXECUTE FUNCTION schedule_overrides_forbid_update();
CREATE TRIGGER schedule_overrides_no_delete BEFORE DELETE ON "schedule_overrides"
  FOR EACH ROW EXECUTE FUNCTION forbid_direct_delete();

ALTER TABLE "schedule_overrides" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "schedule_overrides" TO dispatchly_app;
CREATE POLICY schedule_overrides_select ON "schedule_overrides" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY schedule_overrides_insert ON "schedule_overrides" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_role() IN ('ADMIN', 'CITY_MANAGER') AND app_city_ok("cityId")
              AND "actorId" = app_user_id());

-- ───── functions ─────
-- Conflicts for a person and a time range. SECURITY DEFINER so a manager also sees that a shared crew member is busy in ANOTHER city,
-- but then the answer says only WHEN (refId is NULL unless the job is in a city the caller can see). Managers only (ADMIN, SYSTEM, CITY_MANAGER),
-- for a city they can see, inside their company.
--   kind  DOUBLE_BOOKED  an active assignment's busy window overlaps [p_start, p_end + city buffer)   refId = job
--         TIME_OFF       APPROVED time off overlaps the range                                         refId = time_off
--         OUTSIDE_HOURS  the range is not inside the weekly working hours (users.workingHours, city timezone, same local day)
--                        nor an availability window; skipped when workingHours is NULL (no limit)    refId NULL
-- p_exclude_job: leave out that job's own assignment (when moving a job).
CREATE FUNCTION app_schedule_check(p_user uuid, p_city uuid, p_start timestamptz, p_end timestamptz, p_exclude_job uuid DEFAULT NULL)
RETURNS TABLE ("kind" text, "refId" uuid, "startsAt" timestamptz, "endsAt" timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  buf integer; tz text; wh jsonb; ls timestamp; le timestamp; covered boolean;
  keys text[] := ARRAY['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
BEGIN
  IF NOT app_is_manager() OR app_company_id() IS NULL OR NOT app_city_ok(p_city) THEN
    RAISE EXCEPTION 'schedule check is for managers of this city' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_end <= p_start THEN RAISE EXCEPTION 'the end must be after the start' USING ERRCODE = 'invalid_parameter_value'; END IF;
  SELECT c."travelBufferMin", c."timezone" INTO buf, tz FROM "cities" c WHERE c."id" = p_city AND c."companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown city' USING ERRCODE = 'invalid_parameter_value'; END IF;
  SELECT u."workingHours" INTO wh FROM "users" u WHERE u."id" = p_user AND u."companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown user' USING ERRCODE = 'invalid_parameter_value'; END IF;

  RETURN QUERY
    SELECT 'DOUBLE_BOOKED'::text, CASE WHEN app_city_ok(a."cityId") THEN a."jobId" END, a."slotStart", a."slotEnd"
      FROM "job_assignments" a
     WHERE a."companyId" = app_company_id() AND a."userId" = p_user AND a."active"
       AND (p_exclude_job IS NULL OR a."jobId" <> p_exclude_job)
       AND tstzrange(a."slotStart", a."slotEnd") && tstzrange(p_start, p_end + make_interval(mins => buf))
     ORDER BY a."slotStart";
  RETURN QUERY
    SELECT 'TIME_OFF'::text, t."id", t."startsAt", t."endsAt" FROM "time_off" t
     WHERE t."companyId" = app_company_id() AND t."userId" = p_user AND t."status" = 'APPROVED'
       AND tstzrange(t."startsAt", t."endsAt") && tstzrange(p_start, p_end)
     ORDER BY t."startsAt";
  IF wh IS NOT NULL THEN
    ls := p_start AT TIME ZONE tz; le := p_end AT TIME ZONE tz;
    covered := ls::date = le::date AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(coalesce(wh -> keys[extract(dow FROM ls)::int + 1], '[]'::jsonb)) iv
       WHERE (iv ->> 0)::time <= ls::time AND (iv ->> 1)::time >= le::time);
    IF NOT covered AND NOT EXISTS (
         SELECT 1 FROM "availability_windows" w
          WHERE w."companyId" = app_company_id() AND w."userId" = p_user AND w."startsAt" <= p_start AND w."endsAt" >= p_end) THEN
      RETURN QUERY SELECT 'OUTSIDE_HOURS'::text, NULL::uuid, p_start, p_end;
    END IF;
  END IF;
END $$;
REVOKE ALL ON FUNCTION app_schedule_check(uuid, uuid, timestamptz, timestamptz, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_schedule_check(uuid, uuid, timestamptz, timestamptz, uuid) TO dispatchly_app;

-- Record a manager override and return its id. Then repeat the assignment or reschedule: the assignment trigger attaches it.
-- ADMIN or CITY_MANAGER only. p_start / p_end are the JOB's start and end (the buffer is added here, as everywhere else). Refuses when
-- there is nothing to override. SECURITY INVOKER: RLS decides which jobs the manager can touch.
CREATE FUNCTION app_schedule_override(p_job uuid, p_user uuid, p_start timestamptz, p_end timestamptz, p_reason text) RETURNS uuid
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  jb record; found_conflicts jsonb; new_id uuid := gen_random_uuid();
BEGIN
  IF app_role() NOT IN ('ADMIN', 'CITY_MANAGER') OR app_user_id() IS NULL THEN
    RAISE EXCEPTION 'only a manager can override the schedule' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF char_length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'an override needs a reason of at least 5 characters' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT j."id", j."cityId", c."travelBufferMin" AS buf INTO jb
    FROM "jobs" j JOIN "cities" c ON c."id" = j."cityId" AND c."companyId" = j."companyId"
   WHERE j."id" = p_job AND j."companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'no_data_found'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', s."kind", 'refId', s."refId", 'startsAt', s."startsAt", 'endsAt', s."endsAt")), '[]'::jsonb)
    INTO found_conflicts FROM app_schedule_check(p_user, jb."cityId", p_start, p_end, p_job) s;
  IF found_conflicts = '[]'::jsonb THEN
    RAISE EXCEPTION 'nothing to override: no conflict for this person and time' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "schedule_overrides" ("id", "companyId", "cityId", "jobId", "userId", "reason", "actorId", "slotStart", "slotEnd", "conflicts")
  VALUES (new_id, app_company_id(), jb."cityId", p_job, p_user, btrim(p_reason), app_user_id(),
          p_start, p_end + make_interval(mins => jb.buf), found_conflicts);
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION app_schedule_override(uuid, uuid, timestamptz, timestamptz, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_schedule_override(uuid, uuid, timestamptz, timestamptz, text) TO dispatchly_app;

/* DOWN (manual): overrides and their audit rows are lost (audit_logs is append-only and keeps its OVERRIDE rows).
DROP FUNCTION app_schedule_override(uuid, uuid, timestamptz, timestamptz, text);
DROP FUNCTION app_schedule_check(uuid, uuid, timestamptz, timestamptz, uuid);
DROP TRIGGER jobs_sync_assignments ON "jobs"; DROP FUNCTION jobs_sync_assignments();
DROP TRIGGER job_assignments_slot ON "job_assignments"; DROP FUNCTION job_assignments_slot();
ALTER TABLE "job_assignments" DROP CONSTRAINT job_assignments_no_double_booking;
DROP INDEX job_assignments_user_slot_idx; DROP INDEX job_assignments_override_once;
ALTER TABLE "job_assignments" DROP CONSTRAINT "job_assignments_overrideId_companyId_jobId_userId_fkey", DROP CONSTRAINT job_assignments_slot_order;
ALTER TABLE "job_assignments" DROP COLUMN "overrideId", DROP COLUMN "active", DROP COLUMN "slotEnd", DROP COLUMN "slotStart";
DROP TABLE "schedule_overrides"; DROP FUNCTION schedule_overrides_audit(); DROP FUNCTION schedule_overrides_forbid_update();
-- btree_gist is left installed (harmless; other objects may use it) */
