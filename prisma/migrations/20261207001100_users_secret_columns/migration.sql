-- Secret and pay columns of users are not readable by the app role (security review SEC-02).
--
-- RLS filters ROWS only. Before this migration every internal role could run
--   SELECT "passwordHash", "totpSecretEnc", "rateMinor" FROM users
-- and get every user in the company (admins included), across cities. Now:
--   * Column privileges: dispatchly_app can SELECT and UPDATE every users column EXCEPT passwordHash, totpSecretEnc
--     and rateMinor (and cannot UPDATE id or companyId). INSERT stays table-wide, so an admin can still create a
--     user with a password hash and a rate; those columns are write-once through INSERT and never readable.
--   * Credentials are read ONLY by app_login_lookup() (already SECURITY DEFINER) and changed ONLY through
--     app_set_password_hash() / app_set_totp_secret() (caller is the user, or ADMIN / SYSTEM).
--   * rateMinor is read through app_user_rates(): ADMIN / SYSTEM all, a user their own, a CITY_MANAGER the users who
--     share one of their cities. It is changed by ADMIN / SYSTEM with app_set_user_rate().
--   * users / user_cities / user_services are no longer company-wide for internal roles: ADMIN / SYSTEM see everyone,
--     everybody sees themself, and CITY_MANAGER / STAFF also see users who share one of their cities.
--     SUBCONTRACTOR still sees only itself.
--
-- BACKEND MUST: never read users with an implicit column list through the app role. Prisma selects every column of
-- a model unless told otherwise, so use `select`, or a client-level
--   omit: { user: { passwordHash: true, totpSecretEnc: true, rateMinor: true } }
-- A new users column is NOT readable until it is added to the GRANT lists below (fail closed); prisma/verify.ts
-- fails when a column is neither granted nor on the secret list.

REVOKE SELECT, UPDATE ON "users" FROM dispatchly_app;
GRANT SELECT ("id", "companyId", "email", "name", "phone", "role", "active", "payType", "leadCapacity",
              "routingWeight", "insuranceExpiresAt", "idVerifiedAt", "workingHours", "createdAt", "updatedAt", "deletedAt")
  ON "users" TO dispatchly_app;
GRANT UPDATE ("email", "name", "phone", "role", "active", "payType", "leadCapacity", "routingWeight",
              "insuranceExpiresAt", "idVerifiedAt", "workingHours", "updatedAt", "deletedAt")
  ON "users" TO dispatchly_app;

-- ───── row visibility: share a city, not the whole company ─────
DROP POLICY users_read         ON "users";
DROP POLICY user_cities_read   ON "user_cities";
DROP POLICY user_services_read ON "user_services";

CREATE POLICY users_read ON "users" FOR SELECT
  USING ("companyId" = app_company_id()
         AND (app_is_admin() OR "id" = app_user_id()
              OR (NOT app_is_crew_external()
                  AND EXISTS (SELECT 1 FROM "user_cities" uc WHERE uc."userId" = "users"."id" AND app_city_ok(uc."cityId")))));
CREATE POLICY user_cities_read ON "user_cities" FOR SELECT
  USING ("companyId" = app_company_id()
         AND (app_is_admin() OR "userId" = app_user_id() OR (NOT app_is_crew_external() AND app_city_ok("cityId"))));
CREATE POLICY user_services_read ON "user_services" FOR SELECT
  USING ("companyId" = app_company_id()
         AND (app_is_admin() OR "userId" = app_user_id()
              OR (NOT app_is_crew_external()
                  AND EXISTS (SELECT 1 FROM "user_cities" uc WHERE uc."userId" = "user_services"."userId" AND app_city_ok(uc."cityId")))));

-- ───── pay rate, behind a row rule ─────
CREATE FUNCTION app_user_rates() RETURNS TABLE (id uuid, "rateMinor" integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u."id", u."rateMinor" FROM "users" u
  WHERE u."companyId" = app_company_id()
    AND (app_is_admin() OR u."id" = app_user_id()
         OR (app_role() = 'CITY_MANAGER'
             AND EXISTS (SELECT 1 FROM "user_cities" uc WHERE uc."userId" = u."id" AND app_city_ok(uc."cityId"))))
$$;

-- ───── credential and rate setters (the company comes from the session, never from an argument) ─────
CREATE FUNCTION app_set_password_hash(p_user uuid, p_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_company_id() IS NULL OR p_hash IS NULL OR p_hash = ''
     OR NOT (p_user = app_user_id() OR app_is_admin()) THEN
    RAISE EXCEPTION 'not allowed to set this password' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "users" SET "passwordHash" = p_hash, "updatedAt" = now()
   WHERE "id" = p_user AND "companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'user not found' USING ERRCODE = 'no_data_found'; END IF;
END $$;

CREATE FUNCTION app_set_totp_secret(p_user uuid, p_secret_enc text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_company_id() IS NULL OR NOT (p_user = app_user_id() OR app_is_admin()) THEN
    RAISE EXCEPTION 'not allowed to set this 2FA secret' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "users" SET "totpSecretEnc" = p_secret_enc, "updatedAt" = now()
   WHERE "id" = p_user AND "companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'user not found' USING ERRCODE = 'no_data_found'; END IF;
END $$;

CREATE FUNCTION app_set_user_rate(p_user uuid, p_rate integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_company_id() IS NULL OR NOT app_is_admin() THEN
    RAISE EXCEPTION 'only an admin can set a pay rate' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_rate IS NOT NULL AND p_rate < 0 THEN
    RAISE EXCEPTION 'pay rate cannot be negative' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "users" SET "rateMinor" = p_rate, "updatedAt" = now()
   WHERE "id" = p_user AND "companyId" = app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'user not found' USING ERRCODE = 'no_data_found'; END IF;
END $$;

REVOKE ALL ON FUNCTION app_user_rates(), app_set_password_hash(uuid, text), app_set_totp_secret(uuid, text),
  app_set_user_rate(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_user_rates(), app_set_password_hash(uuid, text), app_set_totp_secret(uuid, text),
  app_set_user_rate(uuid, integer) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_set_user_rate(uuid, integer); DROP FUNCTION app_set_totp_secret(uuid, text);
DROP FUNCTION app_set_password_hash(uuid, text); DROP FUNCTION app_user_rates();
DROP POLICY user_services_read ON "user_services"; DROP POLICY user_cities_read ON "user_cities"; DROP POLICY users_read ON "users";
CREATE POLICY users_read ON "users" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "id" = app_user_id()));
CREATE POLICY user_cities_read ON "user_cities" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "userId" = app_user_id()));
CREATE POLICY user_services_read ON "user_services" FOR SELECT
  USING ("companyId" = app_company_id() AND (NOT app_is_crew_external() OR "userId" = app_user_id()));
REVOKE SELECT, UPDATE ON "users" FROM dispatchly_app;   -- also drops the column grants
GRANT SELECT, UPDATE ON "users" TO dispatchly_app;  */
