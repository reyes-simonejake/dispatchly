-- Phase 3 (6/6): inputs for the crew suggestion (SPEC 4.6: "nearest, free, highest rated; the manager confirms").
--
-- The database ranks; the API and the manager decide. Nothing here assigns anyone.
--   addresses.latitude / longitude   WGS84 degrees, both or neither. Written by the API after geocoding (no geocoder here).
--                                    They sit beside the street address that crew assigned to the job already read; no new audience.
--   user_rating_stats                one row per person: average review (1.00..5.00) and how many reviews it rests on. A CACHE:
--                                    Phase 4 (reviews) keeps it current; until then the seed fills it. Read: the person, managers of a
--                                    shared city, ADMIN. Write: ADMIN / SYSTEM only.
--   app_distance_km()                great-circle distance (haversine), no PostGIS needed.
--   app_crew_suggestion()            ranked candidates for a city, service, time range and (optional) address.
--
-- Ranking (best first): free before busy; then nearest; then best rated; then fewest jobs that day; then name.
--   free      = app_schedule_check returns nothing (no double booking, no approved time off, inside working hours).
--               `conflicts` lists the kinds when not free, so the UI can say why. A busy person is still returned (a manager may
--               override), after every free one.
--   nearest   = km from the delivery address to the person's job immediately BEFORE the start (ends within 12 h) or immediately AFTER
--               the end (starts within 12 h), whichever is closer. NULL when the person has neither or a coordinate is missing: such
--               a person ranks after those with a distance but is not excluded. (There is no home address: none is stored.)
--   rating    = user_rating_stats.ratingAvg; NULL (unrated) ranks after rated people.
-- Candidates: active STAFF and SUBCONTRACTOR who work the city (user_cities) and offer the service (user_services).
-- Callable by managers only (ADMIN, SYSTEM, CITY_MANAGER) for a city they can see; everyone else gets SQLSTATE 42501. SECURITY INVOKER, so a
-- city manager only ranks people and jobs their RLS shows. search_path is pinned, PUBLIC cannot execute it.
-- It never returns pay rate, phone, e-mail or anything from `users` besides id, name and role.

ALTER TABLE "addresses" ADD COLUMN "latitude" DOUBLE PRECISION;
ALTER TABLE "addresses" ADD COLUMN "longitude" DOUBLE PRECISION;
ALTER TABLE "addresses" ADD CONSTRAINT addresses_coordinates CHECK (
  (("latitude" IS NULL) = ("longitude" IS NULL))
  AND ("latitude" IS NULL OR ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180)));

CREATE TABLE "user_rating_stats" (
    "userId" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "ratingAvg" DECIMAL(3,2) NOT NULL,
    "ratingCount" INTEGER NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_rating_stats_pkey" PRIMARY KEY ("userId")
);
CREATE INDEX "user_rating_stats_companyId_idx" ON "user_rating_stats"("companyId");
ALTER TABLE "user_rating_stats" ADD CONSTRAINT "user_rating_stats_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_rating_stats" ADD CONSTRAINT "user_rating_stats_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_rating_stats" ADD CONSTRAINT user_rating_stats_range CHECK ("ratingAvg" BETWEEN 1 AND 5 AND "ratingCount" >= 1);

ALTER TABLE "user_rating_stats" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "user_rating_stats" TO dispatchly_app;
CREATE POLICY user_rating_stats_select ON "user_rating_stats" FOR SELECT
  USING ("companyId" = app_company_id() AND app_user_visible("userId"));
CREATE POLICY user_rating_stats_write ON "user_rating_stats" FOR ALL
  USING ("companyId" = app_company_id() AND app_is_admin())
  WITH CHECK ("companyId" = app_company_id() AND app_is_admin());

CREATE FUNCTION app_distance_km(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog AS $$
  SELECT 2 * 6371.0088 * asin(least(1.0, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))
$$;
REVOKE ALL ON FUNCTION app_distance_km(double precision, double precision, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_distance_km(double precision, double precision, double precision, double precision) TO dispatchly_app;

CREATE FUNCTION app_crew_suggestion(p_city uuid, p_service uuid, p_start timestamptz, p_end timestamptz,
                                    p_address uuid DEFAULT NULL, p_exclude_job uuid DEFAULT NULL, p_limit integer DEFAULT 8)
RETURNS TABLE ("rank" integer, "userId" uuid, "name" text, "role" "Role", "isFree" boolean, "conflicts" text[],
               "distanceKm" double precision, "rating" numeric, "ratingCount" integer, "jobsThatDay" integer)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  tz text; tlat double precision; tlng double precision; day_start timestamptz; day_end timestamptz;
BEGIN
  IF NOT app_is_manager() OR app_company_id() IS NULL OR NOT app_city_ok(p_city) THEN
    RAISE EXCEPTION 'crew suggestion is for managers of this city' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_end <= p_start THEN RAISE EXCEPTION 'the end must be after the start' USING ERRCODE = 'invalid_parameter_value'; END IF;
  SELECT c."timezone" INTO tz FROM "cities" c WHERE c."id" = p_city AND c."companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown city' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_address IS NOT NULL THEN
    SELECT ad."latitude", ad."longitude" INTO tlat, tlng FROM "addresses" ad WHERE ad."id" = p_address AND ad."companyId" = app_company_id();
  END IF;
  day_start := date_trunc('day', p_start AT TIME ZONE tz) AT TIME ZONE tz;
  day_end := day_start + interval '1 day';

  RETURN QUERY
  WITH cand AS (
    SELECT u."id" AS uid, u."name" AS uname, u."role" AS urole
      FROM "users" u
      JOIN "user_cities" uc   ON uc."userId" = u."id" AND uc."companyId" = u."companyId" AND uc."cityId" = p_city
      JOIN "user_services" us ON us."userId" = u."id" AND us."companyId" = u."companyId" AND us."serviceId" = p_service
     WHERE u."companyId" = app_company_id() AND u."active" AND u."deletedAt" IS NULL AND u."role" IN ('STAFF', 'SUBCONTRACTOR')
  ), scored AS (
    SELECT cand.uid, cand.uname, cand.urole,
           ck.kinds, (ck.kinds IS NULL) AS free,
           CASE WHEN tlat IS NULL THEN NULL ELSE nb.km END AS km,
           rs."ratingAvg" AS rating, rs."ratingCount" AS rcount,
           coalesce(dj.n, 0)::integer AS jobs_day
      FROM cand
      LEFT JOIN LATERAL (SELECT array_agg(DISTINCT s."kind" ORDER BY s."kind") AS kinds
                           FROM app_schedule_check(cand.uid, p_city, p_start, p_end, p_exclude_job) s) ck ON true
      LEFT JOIN LATERAL (
        SELECT min(app_distance_km(tlat, tlng, ad."latitude", ad."longitude")) AS km FROM (
          (SELECT j."addressId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId" AND j."companyId" = a."companyId"
            WHERE a."userId" = cand.uid AND a."active" AND (p_exclude_job IS NULL OR a."jobId" <> p_exclude_job)
              AND j."scheduledEnd" <= p_start AND j."scheduledEnd" >= p_start - interval '12 hours'
            ORDER BY j."scheduledEnd" DESC LIMIT 1)
          UNION ALL
          (SELECT j."addressId" FROM "job_assignments" a JOIN "jobs" j ON j."id" = a."jobId" AND j."companyId" = a."companyId"
            WHERE a."userId" = cand.uid AND a."active" AND (p_exclude_job IS NULL OR a."jobId" <> p_exclude_job)
              AND j."scheduledStart" >= p_end AND j."scheduledStart" <= p_end + interval '12 hours'
            ORDER BY j."scheduledStart" LIMIT 1)) near
        JOIN "addresses" ad ON ad."id" = near."addressId" AND ad."latitude" IS NOT NULL) nb ON true
      LEFT JOIN "user_rating_stats" rs ON rs."userId" = cand.uid AND rs."companyId" = app_company_id()
      LEFT JOIN LATERAL (SELECT count(*) AS n FROM "job_assignments" a
                          WHERE a."userId" = cand.uid AND a."active" AND a."slotStart" >= day_start AND a."slotStart" < day_end) dj ON true
  )
  SELECT (row_number() OVER (ORDER BY sc.free DESC, sc.km ASC NULLS LAST, sc.rating DESC NULLS LAST, sc.jobs_day ASC, sc.uname, sc.uid))::integer,
         sc.uid, sc.uname, sc.urole, sc.free, coalesce(sc.kinds, ARRAY[]::text[]), sc.km, sc.rating, sc.rcount, sc.jobs_day
    FROM scored sc
   ORDER BY 1
   LIMIT greatest(1, least(coalesce(p_limit, 8), 50));
END $$;
REVOKE ALL ON FUNCTION app_crew_suggestion(uuid, uuid, timestamptz, timestamptz, uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_crew_suggestion(uuid, uuid, timestamptz, timestamptz, uuid, uuid, integer) TO dispatchly_app;

/* DOWN (manual): ratings are lost (Phase 4 rebuilds them from reviews).
DROP FUNCTION app_crew_suggestion(uuid, uuid, timestamptz, timestamptz, uuid, uuid, integer);
DROP FUNCTION app_distance_km(double precision, double precision, double precision, double precision);
DROP TABLE "user_rating_stats";
ALTER TABLE "addresses" DROP CONSTRAINT addresses_coordinates, DROP COLUMN "longitude", DROP COLUMN "latitude"; */
