-- SEC-27: only ADMIN, SYSTEM and CITY_MANAGER may write the sent-messages log.
-- Before, STAFF could insert a "delivered" in-app message to anyone (an admin included) and reserve a dedupeKey, which
-- made the real system message with that key fail. Notifications caused by a staff action must be written as SYSTEM.

DROP POLICY messages_insert ON "messages";
CREATE POLICY messages_insert ON "messages" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId")
              AND ("actorId" = app_user_id() OR (app_role() = 'SYSTEM' AND "actorId" IS NULL)));

/* DOWN (manual):
DROP POLICY messages_insert ON "messages";
CREATE POLICY messages_insert ON "messages" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
              AND ("actorId" = app_user_id() OR (app_role() = 'SYSTEM' AND "actorId" IS NULL))); */
