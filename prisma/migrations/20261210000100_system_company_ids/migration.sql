-- Company enumeration for the SYSTEM role only (backend request: the SLA sweeper registers a repeating job for every
-- company at boot, before any lead has been routed, so there is no company context yet).
--
-- Why a function: RLS hides every company until app.company_id is set, and a policy that let SYSTEM read all companies
-- would also expose names, slugs, widget keys and settings. This returns ids and nothing else.
--   * SECURITY DEFINER, search_path pinned, EXECUTE for dispatchly_app only (revoked from PUBLIC).
--   * Allowed only when the session role is SYSTEM (app.role). ADMIN, CITY_MANAGER, STAFF, SUBCONTRACTOR and a call with
--     no session all get 42501 and no rows, so none of them can use it to learn other companies' ids.
--   * It needs NO app.company_id (that is the point), and it does not set one: the sweeper then runs
--     runAsSystem(companyId) per id, as before.
-- Residual risk (same as every SYSTEM path in this repo): app.role is a session setting the API itself writes, so this is
-- a narrowing of what a code path can read, not a boundary against a compromised API process.

CREATE FUNCTION app_system_company_ids() RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF app_role() IS DISTINCT FROM 'SYSTEM' THEN
    RAISE EXCEPTION 'only the SYSTEM role can list companies' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY SELECT c."id" FROM "companies" c ORDER BY c."id";
END $$;

REVOKE ALL ON FUNCTION app_system_company_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_system_company_ids() TO dispatchly_app;

/* DOWN (manual): DROP FUNCTION app_system_company_ids(); */
