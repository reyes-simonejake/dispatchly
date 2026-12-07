-- When the last payment reminder was sent for an invoice (handoff item 8). NULL = never reminded.
-- Covered by the existing invoices_outstanding_idx access path; no new index until the reminder job proves it needs one.
ALTER TABLE "invoices" ADD COLUMN "lastReminderAt" TIMESTAMPTZ(3);

/* DOWN (manual): ALTER TABLE "invoices" DROP COLUMN "lastReminderAt"; */
