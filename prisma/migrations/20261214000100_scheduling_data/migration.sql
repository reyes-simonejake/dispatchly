-- Phase 3 (1/6): scheduling data. Time off, extra availability windows, service areas, checklist templates, travel buffer.
--
-- Why: SPEC 4.4 needs availability, working hours, time off, a travel buffer and service-area conflicts. Weekly working hours
-- stay where they are (users."workingHours", shape enforced by users_working_hours_shape); this migration adds only what was missing.
--
--   time_off              a person's absence (pending / approved / rejected / cancelled). Only APPROVED rows block scheduling.
--   availability_windows  one-off EXTRA availability (a Saturday shift) that adds to the weekly hours. NOT a second copy of working hours.
--   service_areas         where a city serves a service (postcode prefix; a service-specific row narrows the city's list for that service). Replaces cities."serviceAreaCodes" as the source for the
--                         area check (the array is kept and backfilled so nothing breaks; new code reads this table).
--   checklist_templates   the default checklist per service (optionally per city). Copied onto a job by app_job_checklist_apply().
--   cities.travelBufferMin   minutes of travel kept free after every job (used by the double-booking guard, migration 5).
--   checklist_items.required  an item that does not have to be ticked for DONE.
--
-- Tenant and city scope (SEC-05 pattern): every link is a composite foreign key (x, "companyId"); city-scoped tables add "cityId".
-- time_off and availability_windows belong to a PERSON, not a city, so they are scoped by "who may see this person"
-- (app_user_visible): the person themself, a city manager who shares a city with them, ADMIN / SYSTEM.
--
-- Who reads / writes (RLS):
--   time_off              read: self, manager of a shared city, ADMIN. write: self requests (PENDING) and cancels; a manager of a
--                         shared city (or ADMIN) decides. Nobody deletes. A manager cannot approve their own request (ADMIN may).
--   availability_windows  read: self and managers as above. write: managers only.
--   service_areas         read: managers of the city. write: ADMIN / SYSTEM. STAFF and SUBCONTRACTOR: none.
--   checklist_templates   read: managers (city rows only for their cities). write: ADMIN / SYSTEM. STAFF and SUBCONTRACTOR: none
--                         (crew get the copied items, not the templates).

CREATE TYPE "TimeOffKind" AS ENUM ('VACATION', 'SICK', 'PERSONAL', 'OTHER');
CREATE TYPE "TimeOffStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

ALTER TABLE "cities" ADD COLUMN "travelBufferMin" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "cities" ADD CONSTRAINT cities_travel_buffer CHECK ("travelBufferMin" BETWEEN 0 AND 240);

ALTER TABLE "checklist_items" ADD COLUMN "required" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "time_off" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "TimeOffKind" NOT NULL DEFAULT 'VACATION',
    "status" "TimeOffStatus" NOT NULL DEFAULT 'PENDING',
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "time_off_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "time_off_id_companyId_key" ON "time_off"("id", "companyId");
-- access paths: "is this person off during this window" (conflict check, crew suggestion) and the manager's pending queue
CREATE INDEX "time_off_userId_startsAt_endsAt_idx" ON "time_off"("userId", "startsAt", "endsAt");
CREATE INDEX "time_off_companyId_status_startsAt_idx" ON "time_off"("companyId", "status", "startsAt");
ALTER TABLE "time_off" ADD CONSTRAINT "time_off_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "time_off" ADD CONSTRAINT "time_off_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "time_off" ADD CONSTRAINT "time_off_decidedById_companyId_fkey" FOREIGN KEY ("decidedById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("decidedById") ON UPDATE CASCADE;
ALTER TABLE "time_off" ADD CONSTRAINT time_off_time_order CHECK ("endsAt" > "startsAt" AND "endsAt" - "startsAt" <= interval '60 days');
ALTER TABLE "time_off" ADD CONSTRAINT time_off_note_len CHECK ("note" IS NULL OR char_length("note") <= 500);
ALTER TABLE "time_off" ADD CONSTRAINT time_off_decision_shape CHECK (
  ("status" = 'PENDING' AND "decidedAt" IS NULL AND "decidedById" IS NULL)
  OR ("status" IN ('APPROVED', 'REJECTED') AND "decidedAt" IS NOT NULL)
  OR "status" = 'CANCELLED');

CREATE TABLE "availability_windows" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "availability_windows_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "availability_windows_id_companyId_key" ON "availability_windows"("id", "companyId");
CREATE INDEX "availability_windows_userId_startsAt_endsAt_idx" ON "availability_windows"("userId", "startsAt", "endsAt");
ALTER TABLE "availability_windows" ADD CONSTRAINT "availability_windows_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "availability_windows" ADD CONSTRAINT "availability_windows_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "availability_windows" ADD CONSTRAINT "availability_windows_createdById_companyId_fkey" FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("createdById") ON UPDATE CASCADE;
ALTER TABLE "availability_windows" ADD CONSTRAINT availability_windows_time_order CHECK ("endsAt" > "startsAt" AND "endsAt" - "startsAt" <= interval '24 hours');
ALTER TABLE "availability_windows" ADD CONSTRAINT availability_windows_note_len CHECK ("note" IS NULL OR char_length("note") <= 200);

CREATE TABLE "service_areas" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "serviceId" UUID,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "service_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "service_areas_id_companyId_key" ON "service_areas"("id", "companyId");
-- one row per (city, service or all services, code): a unique INDEX on an expression, because NULL serviceId means "every service"
CREATE UNIQUE INDEX service_areas_unique_code ON "service_areas"("companyId", "cityId", coalesce("serviceId", '00000000-0000-0000-0000-000000000000'::uuid), "code");
CREATE INDEX "service_areas_companyId_cityId_active_idx" ON "service_areas"("companyId", "cityId", "active");
ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "service_areas" ADD CONSTRAINT "service_areas_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId") REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
-- code is a postcode PREFIX: letters, digits, space, hyphen only (it is matched with LIKE code || '%', so no wildcard characters)
ALTER TABLE "service_areas" ADD CONSTRAINT service_areas_code_shape CHECK ("code" ~ '^[A-Za-z0-9 -]{1,12}$');
ALTER TABLE "service_areas" ADD CONSTRAINT service_areas_label_len CHECK (char_length("label") BETWEEN 1 AND 80);

-- Backfill from the old array so existing cities keep their areas (all services).
INSERT INTO "service_areas" ("id", "companyId", "cityId", "code", "label", "updatedAt")
SELECT gen_random_uuid(), c."companyId", c."id", code, code, now()
  FROM "cities" c, unnest(c."serviceAreaCodes") AS code
 WHERE code ~ '^[A-Za-z0-9 -]{1,12}$'
ON CONFLICT DO NOTHING;

CREATE TABLE "checklist_templates" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "serviceId" UUID NOT NULL,
    "cityId" UUID,
    "label" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "checklist_templates_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "checklist_templates_id_companyId_key" ON "checklist_templates"("id", "companyId");
CREATE INDEX "checklist_templates_companyId_serviceId_active_sort_idx" ON "checklist_templates"("companyId", "serviceId", "active", "sort");
CREATE INDEX "checklist_templates_cityId_idx" ON "checklist_templates"("cityId");
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_serviceId_companyId_fkey" FOREIGN KEY ("serviceId", "companyId") REFERENCES "services"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_templates" ADD CONSTRAINT "checklist_templates_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "checklist_templates" ADD CONSTRAINT checklist_templates_label_len CHECK (char_length("label") BETWEEN 1 AND 200);

-- ───── RLS ─────
-- "May the caller see this person's schedule data?": self, a city manager who shares a city with them, ADMIN / SYSTEM.
-- SECURITY DEFINER so it can read user_cities without the caller's own user_cities policy getting in the way.
CREATE FUNCTION app_user_visible(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT app_company_id() IS NOT NULL AND p_user IS NOT NULL AND (
    p_user = app_user_id()
    OR app_is_admin()
    OR (app_role() = 'CITY_MANAGER'
        AND EXISTS (SELECT 1 FROM "user_cities" uc
                     WHERE uc."userId" = p_user AND uc."companyId" = app_company_id() AND app_city_ok(uc."cityId"))))
$$;
REVOKE ALL ON FUNCTION app_user_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_visible(uuid) TO dispatchly_app;

ALTER TABLE "time_off" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "availability_windows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "service_areas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "checklist_templates" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON "time_off" TO dispatchly_app;                      -- no DELETE: history stays
GRANT SELECT, INSERT, UPDATE, DELETE ON "availability_windows" TO dispatchly_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "service_areas" TO dispatchly_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "checklist_templates" TO dispatchly_app;

CREATE POLICY time_off_select ON "time_off" FOR SELECT
  USING ("companyId" = app_company_id() AND app_user_visible("userId"));
CREATE POLICY time_off_insert ON "time_off" FOR INSERT
  WITH CHECK ("companyId" = app_company_id()
    AND (("userId" = app_user_id() AND "status" = 'PENDING' AND "decidedById" IS NULL)
         OR (app_is_manager() AND app_user_visible("userId")
             AND ("decidedById" = app_user_id() OR ("status" = 'PENDING' AND "decidedById" IS NULL)))));
CREATE POLICY time_off_update ON "time_off" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_user_visible("userId"))
  WITH CHECK ("companyId" = app_company_id() AND app_user_visible("userId"));

-- Column rules (the policy only says WHICH rows): the dates, kind and owner never change (cancel and ask again instead);
-- the owner may only cancel; a decision is made by a manager who is not the person themself (ADMIN may decide their own) and is
-- stamped with the caller and the time, whatever the client sent.
CREATE FUNCTION time_off_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF app_role() IS NULL THEN RETURN NEW; END IF;   -- owner: migrations, seed
  IF (to_jsonb(NEW) - ARRAY['status', 'decidedById', 'decidedAt', 'note', 'updatedAt'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decidedById', 'decidedAt', 'note', 'updatedAt']) THEN
    RAISE EXCEPTION 'time off % cannot change its dates, kind or owner; cancel it and ask again', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF OLD."status" IN ('REJECTED', 'CANCELLED') THEN
      RAISE EXCEPTION 'time off % is already %', OLD."id", OLD."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'CANCELLED' THEN
      NEW."decidedById" := OLD."decidedById"; NEW."decidedAt" := OLD."decidedAt";
    ELSIF NEW."status" IN ('APPROVED', 'REJECTED') AND OLD."status" = 'PENDING' THEN
      IF NOT app_is_manager() THEN
        RAISE EXCEPTION 'only a manager decides time off' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF OLD."userId" = app_user_id() AND NOT app_is_admin() THEN
        RAISE EXCEPTION 'a manager cannot decide their own time off' USING ERRCODE = 'insufficient_privilege';
      END IF;
      NEW."decidedById" := app_user_id();
      NEW."decidedAt" := now();
    ELSE
      RAISE EXCEPTION 'time off % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
  ELSIF (NEW."decidedById", NEW."decidedAt") IS DISTINCT FROM (OLD."decidedById", OLD."decidedAt") THEN
    RAISE EXCEPTION 'time off % decision is stamped by the database', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER time_off_guard BEFORE UPDATE ON "time_off" FOR EACH ROW EXECUTE FUNCTION time_off_guard();

CREATE POLICY availability_windows_select ON "availability_windows" FOR SELECT
  USING ("companyId" = app_company_id() AND app_user_visible("userId"));
CREATE POLICY availability_windows_write ON "availability_windows" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_user_visible("userId"))
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_user_visible("userId"));

CREATE POLICY service_areas_select ON "service_areas" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY service_areas_write ON "service_areas" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

CREATE POLICY checklist_templates_select ON "checklist_templates" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND ("cityId" IS NULL OR app_city_ok("cityId")));
CREATE POLICY checklist_templates_write ON "checklist_templates" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

-- ───── functions ─────
-- Copy the service's active templates onto a job that has NO checklist yet (city rows add to the company-wide rows).
-- SECURITY INVOKER: the caller needs the checklist INSERT right, which managers have only while the job is SCHEDULED.
-- Returns the number of items added (0 = job already had a checklist, or no template).
CREATE FUNCTION app_job_checklist_apply(p_job uuid) RETURNS integer
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  INSERT INTO "checklist_items" ("id", "companyId", "cityId", "jobId", "label", "sort", "required")
  SELECT gen_random_uuid(), j."companyId", j."cityId", j."id", t."label", t."sort", t."required"
    FROM "jobs" j
    JOIN "checklist_templates" t ON t."companyId" = j."companyId" AND t."serviceId" = j."serviceId" AND t."active"
                                AND (t."cityId" IS NULL OR t."cityId" = j."cityId")
   WHERE j."id" = p_job AND j."companyId" = app_company_id()
     AND NOT EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = j."id")
   ORDER BY t."sort", t."label";
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app_job_checklist_apply(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_job_checklist_apply(uuid) TO dispatchly_app;

-- Is this postcode inside the area the city serves for this service? Postcode PREFIX match (the postcode starts with a code).
-- Which rows count: if the city has active rows for exactly this service, only those (a service can be narrower than the city);
-- otherwise the city's all-service rows; a city with neither is unrestricted (true).
-- SECURITY INVOKER: managers see their cities' rows; others (no policy) see none and get "unrestricted", so call it as a manager or SYSTEM.
CREATE FUNCTION app_in_service_area(p_city uuid, p_service uuid, p_postcode text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH scoped AS (
    SELECT a."code", a."serviceId" IS NOT NULL AS specific FROM "service_areas" a
     WHERE a."cityId" = p_city AND a."companyId" = app_company_id() AND a."active"
       AND (a."serviceId" IS NULL OR a."serviceId" = p_service)
  ), pick AS (
    SELECT s."code" FROM scoped s
     WHERE s."specific" = EXISTS (SELECT 1 FROM scoped x WHERE x."specific")
  )
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM pick) THEN true
              ELSE EXISTS (SELECT 1 FROM pick WHERE upper(btrim(coalesce(p_postcode, ''))) LIKE upper(pick."code") || '%') END
$$;
REVOKE ALL ON FUNCTION app_in_service_area(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_in_service_area(uuid, uuid, text) TO dispatchly_app;

/* DOWN (manual): drops everything this migration added; time off, windows, areas and templates are lost (export first).
DROP FUNCTION app_in_service_area(uuid, uuid, text); DROP FUNCTION app_job_checklist_apply(uuid);
DROP TABLE "checklist_templates"; DROP TABLE "service_areas"; DROP TABLE "availability_windows";
DROP TABLE "time_off"; DROP FUNCTION time_off_guard();
DROP FUNCTION app_user_visible(uuid);
ALTER TABLE "checklist_items" DROP COLUMN "required";
ALTER TABLE "cities" DROP CONSTRAINT cities_travel_buffer, DROP COLUMN "travelBufferMin";
DROP TYPE "TimeOffStatus"; DROP TYPE "TimeOffKind"; */
