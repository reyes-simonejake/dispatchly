-- SEC-33 (Low): abandoned PENDING photos never expired and filled the 40-per-job cap.
--
-- RULE. A PENDING photo is an upload slot that lives for 1 hour (job_photo_pending_ttl()). After that:
--   * it no longer counts toward the 40-per-job cap (job_photos_guard counts READY rows plus PENDING rows younger than the ttl);
--   * it cannot be confirmed any more (PENDING -> READY after the ttl is refused with check_violation: the signed upload link lived
--     5 minutes, so a late confirm means a stale or replayed request; the crew announces a new photo instead);
--   * the sweeper app_job_photos_expire_pending() soft-deletes it and hands back the storage key so backend can remove the object.
-- Nothing is hard-deleted (no DELETE grant); a manager can already soft-delete any photo of their city (policy job_photos_manager, FOR ALL),
-- which also frees the slot. Crew still cannot edit or remove a photo.
--
-- THE 40 CAP IS NOW EXACT. The insert path takes a transaction-level advisory lock per job before counting, so two concurrent announces
-- cannot both see 39. (The old comment called it approximate.)
--
-- SWEEPER, for backend (the quote sweep pattern: a BullMQ job per company, run with role SYSTEM and app.company_id set):
--   SELECT * FROM app_job_photos_expire_pending(500);      -- returns ("id", "jobId", "storageKey") of each row it soft-deleted
--   then delete each object from storage (idempotent: ignore "not found"). Call again while it returns the full limit.
-- If the process dies after the commit and before the objects are removed, the leftovers are the rows with status = 'PENDING' AND
-- "deletedAt" IS NOT NULL: a retry can list them (as SYSTEM) and delete the objects again. The function skips rows another sweeper has locked.
-- Not for field roles (refused). A manager running it expires only photos of their cities (RLS), SYSTEM and ADMIN all of the company.

CREATE FUNCTION job_photo_pending_ttl() RETURNS interval LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT interval '1 hour' $$;
REVOKE ALL ON FUNCTION job_photo_pending_ttl() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION job_photo_pending_ttl() TO dispatchly_app;

CREATE OR REPLACE FUNCTION job_photos_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- one announce per job at a time, so the cap below is exact
    PERFORM pg_advisory_xact_lock(hashtextextended('job_photos:' || NEW."jobId"::text, 0));
    IF (SELECT count(*) FROM "job_photos" p
         WHERE p."jobId" = NEW."jobId" AND p."deletedAt" IS NULL
           AND (p."status" = 'READY' OR p."createdAt" > now() - job_photo_pending_ttl())) >= 40 THEN
      RAISE EXCEPTION 'job % already has 40 photos', NEW."jobId" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: a photo is never re-pointed (key, job, uploader, kind, type); the size may be corrected when it is confirmed
  IF (to_jsonb(NEW) - ARRAY['status', 'readyAt', 'sizeBytes', 'caption', 'deletedAt'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'readyAt', 'sizeBytes', 'caption', 'deletedAt']) THEN
    RAISE EXCEPTION 'photo % cannot be re-pointed', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'READY' AND NEW."status" = 'PENDING' THEN
    RAISE EXCEPTION 'photo % is already confirmed', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'PENDING' AND NEW."status" = 'READY' AND OLD."createdAt" <= now() - job_photo_pending_ttl() THEN
    RAISE EXCEPTION 'the upload window of photo % has expired; announce the photo again', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF app_is_field() AND (NEW."caption", NEW."deletedAt") IS DISTINCT FROM (OLD."caption", OLD."deletedAt") THEN
    RAISE EXCEPTION 'crew cannot edit or remove a photo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_is_field() AND OLD."status" = 'READY' AND NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes" THEN
    RAISE EXCEPTION 'crew cannot change a confirmed photo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

-- the sweeper's access path: live PENDING rows by age. Replaces job_photos_pending_idx, which also kept every swept row forever.
CREATE INDEX job_photos_pending_live_idx ON "job_photos"("createdAt") WHERE "status" = 'PENDING' AND "deletedAt" IS NULL;
DROP INDEX job_photos_pending_idx;

-- SECURITY INVOKER: row-level security decides which rows the caller may soft-delete.
CREATE FUNCTION app_job_photos_expire_pending(p_limit integer DEFAULT 500)
RETURNS TABLE ("id" uuid, "jobId" uuid, "storageKey" text)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF NOT app_is_manager() OR app_company_id() IS NULL THEN
    RAISE EXCEPTION 'photo clean-up is for managers and the system' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 5000 THEN
    RAISE EXCEPTION 'limit must be between 1 and 5000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- MATERIALIZED: pick the rows (and lock them) exactly once; a plain IN (subselect with LIMIT) may be re-run by the planner
  RETURN QUERY
    WITH picked AS MATERIALIZED (
      SELECT x."id" FROM "job_photos" x
       WHERE x."companyId" = app_company_id() AND x."status" = 'PENDING' AND x."deletedAt" IS NULL
         AND x."createdAt" <= now() - job_photo_pending_ttl()
       ORDER BY x."createdAt", x."id" LIMIT p_limit FOR UPDATE SKIP LOCKED)
    UPDATE "job_photos" p SET "deletedAt" = now()
      FROM picked WHERE p."id" = picked."id"
    RETURNING p."id", p."jobId", p."storageKey";
END $$;
REVOKE ALL ON FUNCTION app_job_photos_expire_pending(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_job_photos_expire_pending(integer) TO dispatchly_app;

/* DOWN (manual): restores the previous guard (count of every non-deleted photo, no expiry).
DROP FUNCTION app_job_photos_expire_pending(integer);
-- re-create job_photos_guard from migration 20261214000400_job_photos (CREATE OR REPLACE with the old text), then:
DROP FUNCTION job_photo_pending_ttl();
DROP INDEX job_photos_pending_live_idx; CREATE INDEX job_photos_pending_idx ON "job_photos"("createdAt") WHERE "status" = 'PENDING'; */
