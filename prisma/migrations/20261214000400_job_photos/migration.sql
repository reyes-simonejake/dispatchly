-- Phase 3 (4/6): before / after photos on a job (SPEC 4.6). METADATA ONLY: the file itself lives in private object storage.
-- Nothing here stores bytes, a URL or a signed URL.
--
-- One row = one object. The row is created PENDING when the API hands out an upload URL and moves to READY when the API has
-- confirmed the object exists (and its real size). Soft delete only (deletedAt); the evidence is not erased by a crew member.
--
-- storageKey is built by the SERVER and bound to the row by a CHECK:
--     jobs/<companyId>/<jobId>/<photoId>.<ext>        ext from the mime type: jpg, png, webp, heic
-- so a key can never point at another tenant's or another job's object, never contains "..", and the client never chooses it.
-- Unique per company. The CHECK also pins mimeType to an allow-list and sizeBytes to 1 byte .. 10 MiB; a job holds at most 40
-- live photos (trigger; approximate under heavy concurrency, an abuse bound and not a quota).
--
-- SIGNED-URL SCOPE (for backend and security; the database cannot enforce these, the API must):
--   upload (PUT):   issue only after INSERTing the PENDING row as the caller (RLS decides if they may); sign exactly that one key,
--                   with that content-type and a max content-length of sizeBytes, expiry <= 5 minutes; never a prefix or wildcard.
--   download (GET): read the row as the caller first (RLS = who may see it: managers of the city, crew assigned to the job, and
--                   nobody else); sign only that key, expiry <= 5 minutes; never store or log the URL; the bucket is private and not listable.
--   Re-check mime and size from the stored object before setting READY (sniff the bytes: the Content-Type header is client-supplied).
--
-- Who (RLS): managers read and write photos of their city (no delete). STAFF and SUBCONTRACTOR read photos of jobs they are assigned
-- to (including a colleague's on the same job) and INSERT their own (uploadedById = themself, PENDING) while the job is SCHEDULED
-- or IN_PROGRESS; they may only confirm their own pending photo (PENDING -> READY). They never delete or edit.

CREATE TYPE "PhotoKind" AS ENUM ('BEFORE', 'AFTER');
CREATE TYPE "PhotoStatus" AS ENUM ('PENDING', 'READY');

CREATE TABLE "job_photos" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "uploadedById" UUID,
    "kind" "PhotoKind" NOT NULL,
    "status" "PhotoStatus" NOT NULL DEFAULT 'PENDING',
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "caption" TEXT,
    "takenAt" TIMESTAMPTZ(3),
    "readyAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "job_photos_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "job_photos_companyId_storageKey_key" ON "job_photos"("companyId", "storageKey");
-- the job screen: photos of a job, by kind, oldest first
CREATE INDEX "job_photos_jobId_kind_createdAt_idx" ON "job_photos"("jobId", "kind", "createdAt");
CREATE INDEX "job_photos_uploadedById_createdAt_idx" ON "job_photos"("uploadedById", "createdAt" DESC);
-- housekeeping: uploads that never completed
CREATE INDEX job_photos_pending_idx ON "job_photos"("createdAt") WHERE "status" = 'PENDING';
ALTER TABLE "job_photos" ADD CONSTRAINT "job_photos_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_photos" ADD CONSTRAINT "job_photos_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_photos" ADD CONSTRAINT "job_photos_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "job_photos" ADD CONSTRAINT "job_photos_uploadedById_companyId_fkey" FOREIGN KEY ("uploadedById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("uploadedById") ON UPDATE CASCADE;

ALTER TABLE "job_photos" ADD CONSTRAINT job_photos_mime CHECK ("mimeType" IN ('image/jpeg', 'image/png', 'image/webp', 'image/heic'));
ALTER TABLE "job_photos" ADD CONSTRAINT job_photos_size CHECK ("sizeBytes" BETWEEN 1 AND 10485760);
ALTER TABLE "job_photos" ADD CONSTRAINT job_photos_key_bound CHECK (
  "storageKey" = 'jobs/' || "companyId" || '/' || "jobId" || '/' || "id" || '.' ||
    CASE "mimeType" WHEN 'image/jpeg' THEN 'jpg' WHEN 'image/png' THEN 'png' WHEN 'image/webp' THEN 'webp' ELSE 'heic' END);
ALTER TABLE "job_photos" ADD CONSTRAINT job_photos_ready_shape CHECK (("status" = 'READY') = ("readyAt" IS NOT NULL));
ALTER TABLE "job_photos" ADD CONSTRAINT job_photos_caption_len CHECK ("caption" IS NULL OR char_length("caption") <= 200);

CREATE FUNCTION job_photos_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (SELECT count(*) FROM "job_photos" p WHERE p."jobId" = NEW."jobId" AND p."deletedAt" IS NULL) >= 40 THEN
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
  IF app_is_field() AND (NEW."caption", NEW."deletedAt") IS DISTINCT FROM (OLD."caption", OLD."deletedAt") THEN
    RAISE EXCEPTION 'crew cannot edit or remove a photo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF app_is_field() AND OLD."status" = 'READY' AND NEW."sizeBytes" IS DISTINCT FROM OLD."sizeBytes" THEN
    RAISE EXCEPTION 'crew cannot change a confirmed photo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_photos_guard BEFORE INSERT OR UPDATE ON "job_photos" FOR EACH ROW EXECUTE FUNCTION job_photos_guard();

ALTER TABLE "job_photos" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "job_photos" TO dispatchly_app;     -- no DELETE

CREATE POLICY job_photos_manager ON "job_photos" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY job_photos_field_read ON "job_photos" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_field() AND "deletedAt" IS NULL
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "job_photos"."jobId" AND a."userId" = app_user_id()));
CREATE POLICY job_photos_field_insert ON "job_photos" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_is_field() AND "uploadedById" = app_user_id()
              AND "status" = 'PENDING' AND "deletedAt" IS NULL
              AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "job_photos"."jobId" AND a."userId" = app_user_id())
              AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = "job_photos"."jobId" AND j."status" IN ('SCHEDULED', 'IN_PROGRESS')));
CREATE POLICY job_photos_field_confirm ON "job_photos" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_is_field() AND "uploadedById" = app_user_id() AND "status" = 'PENDING' AND "deletedAt" IS NULL
         AND EXISTS (SELECT 1 FROM "job_assignments" a WHERE a."jobId" = "job_photos"."jobId" AND a."userId" = app_user_id()))
  WITH CHECK ("companyId" = app_company_id() AND app_is_field() AND "uploadedById" = app_user_id() AND "deletedAt" IS NULL);

/* DOWN (manual): photo metadata is lost (the objects in storage stay: export the keys first).
DROP TABLE "job_photos"; DROP FUNCTION job_photos_guard(); DROP TYPE "PhotoStatus"; DROP TYPE "PhotoKind"; */
