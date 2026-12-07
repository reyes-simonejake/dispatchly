-- Per-user session cut-off (backend handoff, SEC-10): "log out everywhere", password reset and refresh-family revocation.
-- The API rejects any access token whose iat is before users."sessionsValidAfter". NULL = no cut-off.
--
-- Not a secret column, so the app role can SELECT it (the per-request validator reads it by primary key; the existing
-- users_read policy already lets every login role read its OWN row, so this adds no new row access). It is NOT in the
-- UPDATE column list on purpose: nothing can set it directly, and nothing can move it backwards. It is bumped only by
-- app_revoke_sessions(), which the user themself or an ADMIN / SYSTEM may call (same rule as app_set_password_hash).
-- No index: the read is by primary key.

ALTER TABLE "users" ADD COLUMN "sessionsValidAfter" TIMESTAMPTZ(3);

GRANT SELECT ("sessionsValidAfter") ON "users" TO dispatchly_app;

-- Sets the cut-off to "now" (millisecond precision, never earlier than the current value) and returns it.
-- p_user NULL = the caller. Errors: 42501 not allowed, P0002 user not found (also for another company's user).
CREATE FUNCTION app_revoke_sessions(p_user uuid DEFAULT NULL) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_target uuid := coalesce(p_user, app_user_id());
  v_at timestamptz;
BEGIN
  IF app_company_id() IS NULL OR v_target IS NULL
     OR NOT (v_target = app_user_id() OR app_is_admin()) THEN
    RAISE EXCEPTION 'not allowed to revoke these sessions' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE "users"
     SET "sessionsValidAfter" = greatest(coalesce("sessionsValidAfter", '-infinity'::timestamptz),
                                         date_trunc('milliseconds', clock_timestamp())),
         "updatedAt" = now()
   WHERE "id" = v_target AND "companyId" = app_company_id()
  RETURNING "sessionsValidAfter" INTO v_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'user not found' USING ERRCODE = 'no_data_found'; END IF;
  RETURN v_at;
END $$;
REVOKE ALL ON FUNCTION app_revoke_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_revoke_sessions(uuid) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_revoke_sessions(uuid);
ALTER TABLE "users" DROP COLUMN "sessionsValidAfter";   -- also drops its column grant */
