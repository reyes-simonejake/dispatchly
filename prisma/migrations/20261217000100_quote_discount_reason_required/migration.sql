-- Quotes: a discount always has a reason (CONTRACT step; expand was 20261216000100, API enforcement is backend PR #85).
--
--   1. Backfill: discounted quotes made before reasons were required get the fixed text below. It must stay identical to
--      LEGACY_DISCOUNT_REASON in packages/shared/src/quotes.ts (46 characters, inside the 3..500 shape CHECK).
--   2. CHECK quotes_discount_reason_required: "discountMinor" = 0 OR "discountReason" IS NOT NULL.
--
-- WHY THE TRIGGER IS SWITCHED OFF: quotes_guard freezes discountReason once a quote has left DRAFT, and most legacy discounted quotes
-- are SENT or ACCEPTED. quotes_guard is disabled for this one UPDATE only and enabled again right after, inside the migration
-- transaction. If anything fails the whole migration rolls back, so the trigger can never be left off. Only the reason of rows that had
-- none is written; no price, status or other column changes.
--
-- WHY VALIDATED DIRECTLY (not NOT VALID + VALIDATE): a NOT VALID CHECK is still enforced on every UPDATE of a row, so an old row that
-- breaks it could not be accepted or expired. After the backfill no row breaks it, and the scan of the quotes table is short (one row per
-- quote), so one step is enough. The ADD takes a brief ACCESS EXCLUSIVE lock on quotes.
--
-- SAFE TO RUN with or without legacy rows: the UPDATE matches nothing on a database that has none; the constraint is added only if absent.
-- Nothing is added for "no reason when there is no discount": the API refuses that case (discount_reason_without_discount) and clears the
-- reason when a draft discount goes to 0, but a stray reason on an undiscounted row is harmless, so the database does not forbid it.
--
-- RLS: unchanged. The migration runs as the table owner. Indexes: none (the CHECK is per row).

ALTER TABLE "quotes" DISABLE TRIGGER quotes_guard;

UPDATE "quotes"
   SET "discountReason" = 'Discount recorded before reasons were required'
 WHERE "discountMinor" > 0 AND "discountReason" IS NULL;

ALTER TABLE "quotes" ENABLE TRIGGER quotes_guard;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quotes_discount_reason_required' AND conrelid = 'public."quotes"'::regclass) THEN
    ALTER TABLE "quotes" ADD CONSTRAINT quotes_discount_reason_required CHECK ("discountMinor" = 0 OR "discountReason" IS NOT NULL);
  END IF;
END $$;

/* DOWN (manual): ALTER TABLE "quotes" DROP CONSTRAINT quotes_discount_reason_required;
   The backfilled text stays (it is true and harmless). To undo it too, while quotes_guard is disabled as above:
   UPDATE "quotes" SET "discountReason" = NULL WHERE "discountReason" = 'Discount recorded before reasons were required'; */
