-- Tighten city scope of schedule checks. Results, error messages and override records carry booking detail only for the cities they
-- belong to. The double-booking rule itself (constraint, trigger, overrides) is unchanged. Three function bodies and one data step
-- on schedule_overrides; no table, column or index changes. DOWN is at the end.

CREATE OR REPLACE FUNCTION job_assignments_slot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  jb record;
  hit record;
BEGIN
  -- SEC-34: one booking decision per person at a time. The exclusion constraint skips overridden rows, and this function reads other
  -- rows under READ COMMITTED, so without a lock a normal and an overridden insert for the same person could both pass. The lock is
  -- held to the end of the transaction, so the second writer waits for the first to commit and then READS its row (each statement
  -- of a READ COMMITTED transaction gets a fresh snapshot). Managers and the owner only: crew cannot write here (row-level
  -- security), so they must not be able to queue on someone else's lock either.
  IF app_role() IS NULL OR app_is_manager() THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('job_assignments:' || NEW."userId"::text, 0));
  END IF;
  SELECT j."scheduledStart", j."scheduledEnd", j."status", j."deletedAt", j."cityId", c."travelBufferMin" AS buf INTO jb
    FROM "jobs" j JOIN "cities" c ON c."id" = j."cityId" AND c."companyId" = j."companyId"
   WHERE j."id" = NEW."jobId" AND j."companyId" = NEW."companyId";
  IF NOT FOUND THEN
    NEW."active" := false;                            -- no job, no slot: the foreign key reports the missing job
    RETURN NEW;
  END IF;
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

  -- a city manager books jobs of their own cities, and adds people who work in one of them
  IF app_role() = 'CITY_MANAGER'
     AND (NOT app_city_ok(jb."cityId")
          OR ((TG_OP = 'INSERT' OR NEW."userId" IS DISTINCT FROM OLD."userId") AND NOT app_user_visible(NEW."userId"))) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW."active" THEN
    SELECT a."jobId", a."cityId", a."slotStart", a."slotEnd" INTO hit
      FROM "job_assignments" a
     WHERE a."companyId" = NEW."companyId" AND a."userId" = NEW."userId" AND a."active" AND a."id" <> NEW."id"
       AND tstzrange(a."slotStart", a."slotEnd") && tstzrange(NEW."slotStart", NEW."slotEnd")
     ORDER BY coalesce(app_city_ok(a."cityId"), false) DESC, a."slotStart" LIMIT 1;
    IF FOUND AND NEW."overrideId" IS NULL THEN
      SELECT o."id" INTO NEW."overrideId" FROM "schedule_overrides" o
       WHERE o."companyId" = NEW."companyId" AND o."jobId" = NEW."jobId" AND o."userId" = NEW."userId"
         AND o."slotStart" <= NEW."slotStart" AND o."slotEnd" >= NEW."slotEnd"
         AND NOT EXISTS (SELECT 1 FROM "job_assignments" x WHERE x."overrideId" = o."id" AND x."id" <> NEW."id")
       ORDER BY o."createdAt" DESC, o."id" LIMIT 1;
      IF NEW."overrideId" IS NULL THEN
        -- times and job only for the caller's own cities
        RAISE EXCEPTION '%', format('user %s is %s; a manager can override with a reason', NEW."userId",
                                    CASE WHEN app_role() IS NULL OR app_city_ok(hit."cityId")
                                         THEN format('already booked between %s and %s (job %s)', hit."slotStart", hit."slotEnd", hit."jobId")
                                         ELSE 'not available at that time' END)
          USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'job_assignments_no_double_booking',
                HINT = 'call app_schedule_override(job, user, start, end, reason), then repeat the statement';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION app_schedule_check(p_user uuid, p_city uuid, p_start timestamptz, p_end timestamptz, p_exclude_job uuid DEFAULT NULL)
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
  -- a city manager asks about people who work in one of their cities, or who are on the job being moved
  SELECT u."workingHours" INTO wh FROM "users" u
   WHERE u."id" = p_user AND u."companyId" = app_company_id()
     AND (app_role() <> 'CITY_MANAGER' OR app_user_visible(u."id")
          OR EXISTS (SELECT 1 FROM "job_assignments" x
                      WHERE x."jobId" = p_exclude_job AND x."userId" = u."id" AND x."companyId" = app_company_id() AND app_city_ok(x."cityId")));
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown user' USING ERRCODE = 'invalid_parameter_value'; END IF;

  -- detail for the caller's cities; otherwise one row that repeats the asked range and says only "not available"
  RETURN QUERY
    WITH busy AS (
      SELECT a."jobId" AS job, a."slotStart" AS s, a."slotEnd" AS e, coalesce(app_city_ok(a."cityId"), false) AS mine
        FROM "job_assignments" a
       WHERE a."companyId" = app_company_id() AND a."userId" = p_user AND a."active"
         AND (p_exclude_job IS NULL OR a."jobId" <> p_exclude_job)
         AND tstzrange(a."slotStart", a."slotEnd") && tstzrange(p_start, p_end + make_interval(mins => buf))
    ), answer AS (
      SELECT b.job, b.s, b.e FROM busy b WHERE b.mine
      UNION ALL
      SELECT NULL::uuid, p_start, p_end WHERE EXISTS (SELECT 1 FROM busy) AND NOT EXISTS (SELECT 1 FROM busy b WHERE b.mine)
    )
    SELECT 'DOUBLE_BOOKED'::text, n.job, n.s, n.e FROM answer n ORDER BY n.s;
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

CREATE OR REPLACE FUNCTION app_schedule_override(p_job uuid, p_user uuid, p_start timestamptz, p_end timestamptz, p_reason text) RETURNS uuid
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
  -- the record is read per city, so it keeps booking detail of this job's city only
  SELECT coalesce(jsonb_agg(t.c ORDER BY t.n), '[]'::jsonb) INTO found_conflicts
    FROM (SELECT x.c, min(x.n) AS n
            FROM (SELECT s."n", CASE
                    WHEN s."kind" = 'DOUBLE_BOOKED' AND NOT EXISTS (SELECT 1 FROM "jobs" o WHERE o."id" = s."refId" AND o."cityId" = jb."cityId")
                      THEN jsonb_build_object('kind', s."kind", 'refId', NULL, 'startsAt', p_start, 'endsAt', p_end)
                    ELSE jsonb_build_object('kind', s."kind", 'refId', s."refId", 'startsAt', s."startsAt", 'endsAt', s."endsAt") END AS c
                    FROM app_schedule_check(p_user, jb."cityId", p_start, p_end, p_job) WITH ORDINALITY AS s("kind", "refId", "startsAt", "endsAt", "n")) x
           GROUP BY x.c) t;
  IF found_conflicts = '[]'::jsonb THEN
    RAISE EXCEPTION 'nothing to override: no conflict for this person and time' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO "schedule_overrides" ("id", "companyId", "cityId", "jobId", "userId", "reason", "actorId", "slotStart", "slotEnd", "conflicts")
  VALUES (new_id, app_company_id(), jb."cityId", p_job, p_user, btrim(p_reason), app_user_id(),
          p_start, p_end + make_interval(mins => jb.buf), found_conflicts);
  RETURN new_id;
END $$;

-- existing override records, brought to the same shape
ALTER TABLE "schedule_overrides" DISABLE TRIGGER schedule_overrides_append_only;
UPDATE "schedule_overrides" o
   SET "conflicts" = (SELECT jsonb_agg(CASE
           WHEN t.e ->> 'kind' = 'DOUBLE_BOOKED'
                AND NOT EXISTS (SELECT 1 FROM "jobs" j WHERE j."id"::text = t.e ->> 'refId' AND j."cityId" = o."cityId")
             THEN jsonb_build_object('kind', 'DOUBLE_BOOKED', 'refId', NULL, 'startsAt', o."slotStart", 'endsAt', o."slotEnd")
           ELSE t.e END ORDER BY t.n)
         FROM jsonb_array_elements(o."conflicts") WITH ORDINALITY AS t(e, n))
 WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(o."conflicts") AS t(e)
                WHERE t.e ->> 'kind' = 'DOUBLE_BOOKED'
                  AND NOT EXISTS (SELECT 1 FROM "jobs" j WHERE j."id"::text = t.e ->> 'refId' AND j."cityId" = o."cityId"));
ALTER TABLE "schedule_overrides" ENABLE TRIGGER schedule_overrides_append_only;

/* DOWN (manual): the three functions as 20261214000500 and 20261215000200 made them. The data step is not reversed.
CREATE OR REPLACE FUNCTION job_assignments_slot() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  jb record;
  hit record;
BEGIN
  -- SEC-34: one booking decision per person at a time. The exclusion constraint skips overridden rows, and this function reads other
  -- rows under READ COMMITTED, so without a lock a normal and an overridden insert for the same person could both pass. The lock is
  -- held to the end of the transaction, so the second writer waits for the first to commit and then READS its row (each statement
  -- of a READ COMMITTED transaction gets a fresh snapshot). Managers and the owner only: crew cannot write here (row-level
  -- security), so they must not be able to queue on someone else's lock either.
  IF app_role() IS NULL OR app_is_manager() THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('job_assignments:' || NEW."userId"::text, 0));
  END IF;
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
CREATE OR REPLACE FUNCTION app_schedule_check(p_user uuid, p_city uuid, p_start timestamptz, p_end timestamptz, p_exclude_job uuid DEFAULT NULL)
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
CREATE OR REPLACE FUNCTION app_schedule_override(p_job uuid, p_user uuid, p_start timestamptz, p_end timestamptz, p_reason text) RETURNS uuid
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
END $$; */
