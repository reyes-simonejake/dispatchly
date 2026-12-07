-- Explainable routing log (Phase 2): why a lead went to a person, who else was considered, which rule version decided,
-- and why it was reassigned. lead_routing_decisions stays append-only (UPDATE and DELETE blocked; see earlier migrations).
--
--   kind               INITIAL first assignment | SLA_BREACH reassigned because first contact was late |
--                      MANUAL a manager chose the person (actorId required) | CAPACITY assignee was full |
--                      ESCALATED nobody eligible, sent to a manager (assigneeId may be NULL)
--   ruleVersion        version of the routing rules that produced the decision (>= 1), so old decisions stay explainable
--   explanation        one human-readable sentence for the UI, e.g. "Assigned to Sam in 12s: city + service + capacity, lowest load"
--   candidates         JSON array, one element per person considered:
--                      [{ "userId", "name", "eligible": bool, "selected": bool, "reasons": ["out of capacity", ...],
--                         "openLeads": n, "capacity": n, "weight": n }]
--   previousAssigneeId who held the lead before a reassignment (required for SLA_BREACH)
-- The older columns keep their meaning: rule = short rule chain, detail = free-form extra JSON, reason = free-text note,
-- actorId = the person who overrode (NULL = the system), decidedInMs = lead creation to decision.

CREATE TYPE "RoutingDecisionKind" AS ENUM ('INITIAL', 'SLA_BREACH', 'MANUAL', 'CAPACITY', 'ESCALATED');

ALTER TABLE "lead_routing_decisions"
  ADD COLUMN "kind" "RoutingDecisionKind" NOT NULL DEFAULT 'INITIAL',
  ADD COLUMN "ruleVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "explanation" TEXT,
  ADD COLUMN "candidates" JSONB,
  ADD COLUMN "previousAssigneeId" UUID;

-- Existing SLA reassignments (dev data) get their kind; the append-only trigger is paused for this one backfill.
ALTER TABLE "lead_routing_decisions" DISABLE TRIGGER routing_decisions_append_only;
UPDATE "lead_routing_decisions" r
   SET "kind" = 'SLA_BREACH', "previousAssigneeId" = (r."detail"->>'from')::uuid
 WHERE r."rule" = 'sla-breach-reassign' AND r."detail"->>'from' ~ '^[0-9a-f-]{36}$'
   AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = (r."detail"->>'from')::uuid AND u."companyId" = r."companyId");
ALTER TABLE "lead_routing_decisions" ENABLE TRIGGER routing_decisions_append_only;

ALTER TABLE "lead_routing_decisions"
  ADD CONSTRAINT "lead_routing_decisions_previousAssigneeId_companyId_fkey" FOREIGN KEY ("previousAssigneeId", "companyId")
    REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("previousAssigneeId") ON UPDATE CASCADE,
  ADD CONSTRAINT lead_routing_rule_version CHECK ("ruleVersion" >= 1),
  ADD CONSTRAINT lead_routing_explanation_len CHECK ("explanation" IS NULL OR char_length("explanation") <= 2000),
  ADD CONSTRAINT lead_routing_candidates_shape CHECK
    ("candidates" IS NULL OR (jsonb_typeof("candidates") = 'array' AND jsonb_array_length("candidates") <= 200)),
  ADD CONSTRAINT lead_routing_manual_has_actor CHECK ("kind" <> 'MANUAL' OR "actorId" IS NOT NULL),
  ADD CONSTRAINT lead_routing_breach_has_previous CHECK ("kind" <> 'SLA_BREACH' OR "previousAssigneeId" IS NOT NULL);

-- Round-robin fairness: when did this person last receive a lead?
CREATE INDEX lead_routing_assignee_recent_idx ON "lead_routing_decisions" ("companyId", "assigneeId", "createdAt" DESC)
  WHERE "assigneeId" IS NOT NULL;
CREATE INDEX "lead_routing_decisions_previousAssigneeId_idx" ON "lead_routing_decisions"("previousAssigneeId");

/* DOWN (manual):
DROP INDEX "lead_routing_decisions_previousAssigneeId_idx"; DROP INDEX lead_routing_assignee_recent_idx;
ALTER TABLE "lead_routing_decisions" DROP COLUMN "previousAssigneeId", DROP COLUMN "candidates",
  DROP COLUMN "explanation", DROP COLUMN "ruleVersion", DROP COLUMN "kind";   -- drops the CHECKs and the foreign key too
DROP TYPE "RoutingDecisionKind"; */
