-- SEC-34 (Low): a normal booking and an overridden one for the same person could race past each other.
--
-- WHY. job_assignments_no_double_booking (EXCLUDE ... WHERE active AND overrideId IS NULL) ignores rows that carry an override, so the
-- overlap against an overridden row is checked only by the job_assignments_slot trigger, which reads committed rows with no lock.
-- Two managers acting on one person in the same few milliseconds (one normal, one overridden) could both commit.
--
-- FIX. Serialise booking decisions per person with a transaction-level advisory lock, taken at the top of job_assignments_slot (and
-- by jobs_sync_assignments, in user-id order, so a reschedule of a job with several crew cannot deadlock another reschedule).
-- The constraint stays (it remains the race-proof guard for normal vs normal), the audited single-use overrides stay
-- (schedule_overrides, job_assignments_override_once), and the error is still SQLSTATE 23P01, so backend keeps mapping it to 409.
-- Only the function bodies change; no table, constraint or index changes. Lock key: hashtextextended('job_assignments:' || userId, 0).
-- A hash collision only makes two unrelated people wait for each other for one transaction; it cannot cause a wrong result.
-- Deadlocks (40P01) are still possible only if a caller itself holds one person's lock and asks for another's in another order
-- (a multi-person transaction by the API): backend should insert the crew of a job in user-id order, or retry 40P01 once.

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

CREATE OR REPLACE FUNCTION jobs_sync_assignments() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  -- take the per-person locks in a fixed order (by user id) so two reschedules that share crew cannot deadlock each other
  FOR r IN SELECT DISTINCT a."userId" FROM "job_assignments" a WHERE a."jobId" = NEW."id" AND a."companyId" = NEW."companyId" ORDER BY a."userId" LOOP
    IF app_role() IS NULL OR app_is_manager() THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('job_assignments:' || r."userId"::text, 0));
    END IF;
  END LOOP;
  UPDATE "job_assignments" SET "slotStart" = "slotStart" WHERE "jobId" = NEW."id" AND "companyId" = NEW."companyId";
  RETURN NULL;
END $$;

/* DOWN (manual): restore the two function bodies from migration 20261214000500_double_booking_guard (CREATE OR REPLACE with the old text). */
