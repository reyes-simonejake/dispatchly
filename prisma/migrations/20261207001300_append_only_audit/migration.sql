-- Append-only logs are append-only for the app role too (security review SEC-07).
--
--  * audit_logs: an INSERT must name the caller as actor. SYSTEM (webhooks, workers: no user) writes a NULL actor.
--    Before, any session could insert a row with another person's actorId (for example an ADMIN's) and any reason text.
--    Rows keep their company check; the actor and the company both now come from the session.
--  * lead_routing_decisions (rule 2: routing must stay explainable): DELETE is revoked from the app role and the
--    append-only trigger now also blocks a direct DELETE, for the owner as well. Deleting the LEAD still cascades
--    (the trigger lets a cascade through: pg_trigger_depth() > 1), so a lead can be erased on purpose, but a
--    decision cannot be removed on its own.
--  * TRUNCATE is not granted to the app role (only SELECT, INSERT, UPDATE, DELETE are), so there is nothing to guard.

DROP POLICY audit_insert ON "audit_logs";
CREATE POLICY audit_insert ON "audit_logs" FOR INSERT
  WITH CHECK ("companyId" = app_company_id()
              AND ("actorId" = app_user_id() OR (app_role() = 'SYSTEM' AND "actorId" IS NULL)));

REVOKE DELETE ON "lead_routing_decisions" FROM dispatchly_app;

CREATE FUNCTION forbid_direct_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER routing_decisions_no_delete BEFORE DELETE ON "lead_routing_decisions"
  FOR EACH ROW EXECUTE FUNCTION forbid_direct_delete();

/* DOWN (manual):
DROP TRIGGER routing_decisions_no_delete ON "lead_routing_decisions"; DROP FUNCTION forbid_direct_delete();
GRANT DELETE ON "lead_routing_decisions" TO dispatchly_app;
DROP POLICY audit_insert ON "audit_logs";
CREATE POLICY audit_insert ON "audit_logs" FOR INSERT WITH CHECK ("companyId" = app_company_id()); */
