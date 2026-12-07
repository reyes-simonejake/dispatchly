-- Lead timeline and customer notes (handoff item 7), city-scoped exactly like leads / customers.
--  lead_events:    append-only (SELECT + INSERT only; UPDATE blocked by trigger even for the owner, like routing decisions).
--  customer_notes: authors edit/delete their own; ADMIN / SYSTEM any.
-- Both: subcontractors have NO access. Writes must carry the same cityId as the parent row (checked in the
-- policy, so a manager of city A cannot file an event under city B), and the actor / author must be the caller
-- unless the caller is ADMIN or SYSTEM (system events have a NULL actor).

CREATE TYPE "LeadEventKind" AS ENUM ('ASSIGNED', 'REPLIED', 'STATUS', 'NOTE');

CREATE TABLE "lead_events" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "kind" "LeadEventKind" NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "text" TEXT NOT NULL,
    "actorId" UUID,

    CONSTRAINT "lead_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "customer_notes" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "authorId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_notes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "lead_events_leadId_at_idx" ON "lead_events"("leadId", "at");
CREATE INDEX "customer_notes_customerId_createdAt_idx" ON "customer_notes"("customerId", "createdAt" DESC);

ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "lead_events"    ADD CONSTRAINT lead_events_text_len    CHECK (char_length("text") BETWEEN 1 AND 4000);
ALTER TABLE "customer_notes" ADD CONSTRAINT customer_notes_body_len CHECK (char_length("body") BETWEEN 1 AND 4000);

CREATE TRIGGER lead_events_append_only BEFORE UPDATE ON "lead_events"
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

ALTER TABLE "lead_events"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customer_notes" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "lead_events" TO dispatchly_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "customer_notes" TO dispatchly_app;

-- lead_events
CREATE POLICY lead_events_select ON "lead_events" FOR SELECT
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY lead_events_insert ON "lead_events" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
    AND ("actorId" = app_user_id() OR app_is_admin())
    AND EXISTS (SELECT 1 FROM "leads" l WHERE l."id" = "leadId" AND l."companyId" = "lead_events"."companyId"
                AND l."cityId" = "lead_events"."cityId"));

-- customer_notes
CREATE POLICY customer_notes_select ON "customer_notes" FOR SELECT
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId"));
CREATE POLICY customer_notes_insert ON "customer_notes" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
    AND ("authorId" = app_user_id() OR app_is_admin())
    AND EXISTS (SELECT 1 FROM "customers" c WHERE c."id" = "customerId" AND c."companyId" = "customer_notes"."companyId"
                AND c."cityId" = "customer_notes"."cityId"));
CREATE POLICY customer_notes_update ON "customer_notes" FOR UPDATE
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
         AND ("authorId" = app_user_id() OR app_is_admin()))
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
         AND ("authorId" = app_user_id() OR app_is_admin())
         AND EXISTS (SELECT 1 FROM "customers" c WHERE c."id" = "customerId" AND c."companyId" = "customer_notes"."companyId"
                     AND c."cityId" = "customer_notes"."cityId"));
CREATE POLICY customer_notes_delete ON "customer_notes" FOR DELETE
  USING ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
         AND ("authorId" = app_user_id() OR app_is_admin()));

/* DOWN (manual): DROP TABLE "customer_notes"; DROP TABLE "lead_events"; DROP TYPE "LeadEventKind"; */
