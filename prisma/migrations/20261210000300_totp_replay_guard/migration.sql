-- TOTP login support (backend request 3). DECISION: the database does NOT hold or use the decryption key.
--
--  * Fetching the encrypted secret needs nothing new: app_login_lookup(company, email) is SECURITY DEFINER, already
--    returns "totpSecretEnc" to dispatchly_app, and nothing else can read the column (column privileges, SEC-02).
--  * The KEY stays in the API (env TOTP_ENCRYPTION_KEY, AES-256-GCM in the app). If Postgres held the key, a database
--    dump or a Neon branch copy would hold secret and key together, and the point of encrypting at rest is lost.
--    A pgcrypto function that decrypts inside the database would need that key as a setting or a table; rejected.
--  * What the database adds is the part the app cannot do safely alone: a REPLAY GUARD. A code (or its step) must not be
--    accepted twice (RFC 6238 section 5.2), and two parallel logins must not both succeed with one code.
--    users."totpLastStep" is the last accepted time step (unix seconds / 30). app_totp_consume_step() advances it with a
--    single compare-and-set UPDATE, so exactly one caller wins a given step.
--
-- Column: readable by dispatchly_app (a counter, not a secret; also keeps a Prisma `findMany` without `select` working),
-- NOT writable by UPDATE (not in the column UPDATE grant), so only the function can move it, and only forward.
--
-- app_totp_consume_step(p_user, p_step) -> boolean
--   true  : the step is newer than the last accepted one and is now recorded; the code may be accepted.
--   false : replay (step <= last accepted); reject the login as a wrong code.
--   Errors: 42501 not allowed (no session, or neither the user themself nor SYSTEM; an ADMIN cannot burn a colleague's step), P0002 user not found (also
--   another company's user: the company comes from the session, never from an argument), 22023 step out of range.
--   The step must be within 2 steps (60 s) of the server clock, so a caller cannot burn a far-future step and lock the
--   account out. Verify the code in the app against the window you allow (+/- 1 step), then call this with the matching
--   step. Call it in the same transaction that issues the session.

ALTER TABLE "users" ADD COLUMN "totpLastStep" BIGINT;
ALTER TABLE "users" ADD CONSTRAINT users_totp_last_step_positive CHECK ("totpLastStep" IS NULL OR "totpLastStep" > 0);
GRANT SELECT ("totpLastStep") ON "users" TO dispatchly_app;

CREATE FUNCTION app_totp_consume_step(p_user uuid, p_step bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_now bigint := floor(extract(epoch FROM now()) / 30)::bigint;
  v_hit uuid;
BEGIN
  IF app_company_id() IS NULL OR NOT (p_user = app_user_id() OR app_role() = 'SYSTEM') THEN
    RAISE EXCEPTION 'not allowed to use this 2FA step' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_step IS NULL OR p_step < v_now - 2 OR p_step > v_now + 2 THEN
    RAISE EXCEPTION 'time step out of range' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "users" WHERE "id" = p_user AND "companyId" = app_company_id()) THEN
    RAISE EXCEPTION 'user not found' USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE "users" SET "totpLastStep" = p_step
   WHERE "id" = p_user AND "companyId" = app_company_id()
     AND ("totpLastStep" IS NULL OR "totpLastStep" < p_step)
  RETURNING "id" INTO v_hit;
  RETURN v_hit IS NOT NULL;
END $$;

REVOKE ALL ON FUNCTION app_totp_consume_step(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_totp_consume_step(uuid, bigint) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_totp_consume_step(uuid, bigint);
ALTER TABLE "users" DROP CONSTRAINT users_totp_last_step_positive;
ALTER TABLE "users" DROP COLUMN "totpLastStep";   -- also drops the column grant */
