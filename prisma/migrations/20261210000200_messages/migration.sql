-- Sent-messages log (SPEC 4.9; backend request 2). Replaces "manager notified" as a NOTE lead event with a real record.
--
-- One row per delivery ATTEMPT. APPEND-ONLY for every role, the owner included, in the same way as lead_events and
-- lead_routing_decisions: the app role has SELECT + INSERT only, UPDATE is blocked by a trigger, DELETE by a trigger.
-- A retry is a new row (attempt + 1). Delivery receipts are out of scope for the demo (no provider webhook): a row records
-- the outcome known when it was written (SENT, DELIVERED, FAILED, SKIPPED). Demo mode: provider = 'demo-log', nothing
-- leaves the system.
--
-- Tenant and city scope (SEC-05 pattern): every link is a composite foreign key.
--   (cityId, companyId)                          -> cities
--   (recipientUserId, companyId)                 -> users
--   (recipientCustomerId, companyId, cityId)     -> customers  (the message sits in the customer's home city)
--   (leadId | jobId | invoiceId, companyId, cityId) -> the parent, so a message cannot hang off another city's lead
-- leadId / jobId / invoiceId and actorId use ON DELETE SET NULL (col): the log survives a hard delete of the parent.
-- That cascade is an UPDATE, which the append-only trigger lets through only at trigger depth > 1 (an FK action), never
-- from a statement. Recipients are RESTRICT (users and customers are soft-deleted; a merged duplicate keeps its history
-- under its own id, follow customers."mergedIntoId" to read a merged customer's whole log).
--
-- Who reads (RLS):
--   ADMIN, SYSTEM    every message of the company
--   CITY_MANAGER     messages of their cities (to staff and to customers)
--   STAFF, SUBCONTRACTOR  only messages addressed to themself (their own notifications), never customer messages
-- Who writes (INSERT only): ADMIN, SYSTEM, CITY_MANAGER, STAFF, in a city they can see; the actor must be the caller
-- (SYSTEM: NULL), so a row cannot be forged in someone else's name. SUBCONTRACTOR cannot insert.
--
-- Secrets: subject and body are plain text that managers read. A CHECK refuses text that looks like "password: ..",
-- "token=..", "secret=..", "api key: ..". It is a tripwire, not a guarantee: the backend must never put a login link,
-- code or token in a message. recipientMasked holds a masked address only; the full address is never stored here.

CREATE TYPE "MessageKind" AS ENUM ('LEAD_ASSIGNED', 'LEAD_REASSIGNED', 'SLA_BREACH_ALERT', 'FIRST_RESPONSE', 'QUOTE_SENT',
  'BOOKING_CONFIRMED', 'JOB_REMINDER', 'JOB_ASSIGNED', 'JOB_COMPLETE', 'INVOICE_SENT', 'PAYMENT_REMINDER',
  'PAYMENT_RECEIVED', 'REVIEW_REQUEST', 'MANUAL');
CREATE TYPE "MessageChannel" AS ENUM ('EMAIL', 'SMS', 'IN_APP');
CREATE TYPE "MessageStatus" AS ENUM ('SENT', 'DELIVERED', 'FAILED', 'SKIPPED');

CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "cityId" UUID NOT NULL,
    "kind" "MessageKind" NOT NULL,
    "channel" "MessageChannel" NOT NULL,
    "status" "MessageStatus" NOT NULL,
    "template" TEXT NOT NULL,
    "recipientUserId" UUID,
    "recipientCustomerId" UUID,
    "recipientMasked" TEXT,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "leadId" UUID,
    "jobId" UUID,
    "invoiceId" UUID,
    "provider" TEXT NOT NULL DEFAULT 'demo-log',
    "providerRef" TEXT,
    "failureReason" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "dedupeKey" TEXT,
    "actorId" UUID,
    "sentAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- indexes (access paths: city log newest first, my notifications, history of a customer / lead / job / invoice,
-- idempotency, failed-delivery review). FK support indexes where a SET NULL / RESTRICT check scans the child.
CREATE INDEX "messages_companyId_cityId_createdAt_idx" ON "messages"("companyId", "cityId", "createdAt" DESC);
CREATE INDEX "messages_recipientUserId_createdAt_idx" ON "messages"("recipientUserId", "createdAt" DESC);
CREATE INDEX "messages_recipientCustomerId_idx" ON "messages"("recipientCustomerId");
CREATE INDEX "messages_leadId_createdAt_idx" ON "messages"("leadId", "createdAt");
CREATE INDEX "messages_jobId_createdAt_idx" ON "messages"("jobId", "createdAt");
CREATE INDEX "messages_invoiceId_createdAt_idx" ON "messages"("invoiceId", "createdAt");
CREATE UNIQUE INDEX "messages_company_dedupe_key" ON "messages"("companyId", "dedupeKey") WHERE "dedupeKey" IS NOT NULL;
CREATE INDEX "messages_failed_idx" ON "messages"("companyId", "createdAt" DESC) WHERE "status" IN ('FAILED', 'SKIPPED');

ALTER TABLE "messages" ADD CONSTRAINT "messages_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_recipientUserId_companyId_fkey" FOREIGN KEY ("recipientUserId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_recipientCustomerId_companyId_cityId_fkey" FOREIGN KEY ("recipientCustomerId", "companyId", "cityId") REFERENCES "customers"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_leadId_companyId_cityId_fkey" FOREIGN KEY ("leadId", "companyId", "cityId") REFERENCES "leads"("id", "companyId", "cityId") ON DELETE SET NULL ("leadId") ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE SET NULL ("jobId") ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_invoiceId_companyId_cityId_fkey" FOREIGN KEY ("invoiceId", "companyId", "cityId") REFERENCES "invoices"("id", "companyId", "cityId") ON DELETE SET NULL ("invoiceId") ON UPDATE CASCADE;
ALTER TABLE "messages" ADD CONSTRAINT "messages_actorId_companyId_fkey" FOREIGN KEY ("actorId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE SET NULL ("actorId") ON UPDATE CASCADE;

ALTER TABLE "messages" ADD CONSTRAINT messages_one_recipient CHECK (num_nonnulls("recipientUserId", "recipientCustomerId") = 1);
ALTER TABLE "messages" ADD CONSTRAINT messages_template_shape CHECK ("template" ~ '^[a-z0-9][a-z0-9._-]{0,79}$');
ALTER TABLE "messages" ADD CONSTRAINT messages_body_len CHECK (char_length("body") BETWEEN 1 AND 4000);
ALTER TABLE "messages" ADD CONSTRAINT messages_subject_by_channel CHECK (
  ("channel" = 'EMAIL' AND "subject" IS NOT NULL AND char_length("subject") BETWEEN 1 AND 200)
  OR ("channel" = 'SMS' AND "subject" IS NULL)
  OR ("channel" = 'IN_APP' AND ("subject" IS NULL OR char_length("subject") BETWEEN 1 AND 200)));
ALTER TABLE "messages" ADD CONSTRAINT messages_failure_reason CHECK (
  ("status" IN ('FAILED', 'SKIPPED')) = ("failureReason" IS NOT NULL)
  AND ("failureReason" IS NULL OR char_length("failureReason") BETWEEN 1 AND 500));
ALTER TABLE "messages" ADD CONSTRAINT messages_sent_at CHECK (("status" IN ('SENT', 'DELIVERED')) = ("sentAt" IS NOT NULL));
ALTER TABLE "messages" ADD CONSTRAINT messages_attempt_positive CHECK ("attempt" BETWEEN 1 AND 20);
ALTER TABLE "messages" ADD CONSTRAINT messages_small_text CHECK (
  char_length("provider") BETWEEN 1 AND 40
  AND ("providerRef" IS NULL OR char_length("providerRef") <= 200)
  AND ("dedupeKey" IS NULL OR char_length("dedupeKey") BETWEEN 1 AND 200)
  AND ("recipientMasked" IS NULL OR char_length("recipientMasked") <= 120));
ALTER TABLE "messages" ADD CONSTRAINT messages_no_secret_shape CHECK (
  "body" !~* '(password|passcode|token|secret|api[ _-]?key)[[:space:]]*[=:]'
  AND coalesce("subject", '') !~* '(password|passcode|token|secret|api[ _-]?key)[[:space:]]*[=:]');

-- append-only: UPDATE only as an FK action (SET NULL on a deleted parent), DELETE never directly.
CREATE FUNCTION messages_forbid_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'messages is append-only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_append_only BEFORE UPDATE ON "messages"
  FOR EACH ROW EXECUTE FUNCTION messages_forbid_update();
CREATE TRIGGER messages_no_delete BEFORE DELETE ON "messages"
  FOR EACH ROW EXECUTE FUNCTION forbid_direct_delete();

ALTER TABLE "messages" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON "messages" TO dispatchly_app;

CREATE POLICY messages_select ON "messages" FOR SELECT
  USING ("companyId" = app_company_id()
         AND (app_is_admin()
              OR (app_role() = 'CITY_MANAGER' AND app_city_ok("cityId"))
              OR "recipientUserId" = app_user_id()));
CREATE POLICY messages_insert ON "messages" FOR INSERT
  WITH CHECK ("companyId" = app_company_id() AND NOT app_is_crew_external() AND app_city_ok("cityId")
              AND ("actorId" = app_user_id() OR (app_role() = 'SYSTEM' AND "actorId" IS NULL)));

/* DOWN (manual):
DROP TABLE "messages"; DROP FUNCTION messages_forbid_update();
DROP TYPE "MessageStatus"; DROP TYPE "MessageChannel"; DROP TYPE "MessageKind";   -- the log is lost: export it first */
