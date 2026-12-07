-- Philippine defaults (handoff item 2): PHP currency and Asia/Manila timezone.
-- Prisma cannot express CHECK constraints, so they live here (the schema.prisma defaults are changed to match).
-- Money stays integer minor units (centavos). VAT (12%) is applied by the app via computeTotals; the DB only
-- checks that total = subtotal + tax - discount (invoices_total_matches / quotes_total_matches).

ALTER TABLE "companies" ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "quotes"    ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "invoices"  ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "cities"    ALTER COLUMN "timezone" SET DEFAULT 'Asia/Manila';

-- CHECK is added NOT VALID (enforced for every new or changed row immediately), then validated only if no
-- legacy non-PHP row exists. A dev database still holding the old GBP seed therefore migrates cleanly;
-- run `pnpm --filter @dispatchly/db reseed` and then `ALTER TABLE ... VALIDATE CONSTRAINT ...` to finish.
ALTER TABLE "companies" ADD CONSTRAINT companies_currency_php CHECK ("currency" = 'PHP') NOT VALID;
ALTER TABLE "quotes"    ADD CONSTRAINT quotes_currency_php    CHECK ("currency" = 'PHP') NOT VALID;
ALTER TABLE "invoices"  ADD CONSTRAINT invoices_currency_php  CHECK ("currency" = 'PHP') NOT VALID;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "companies" WHERE "currency" <> 'PHP') THEN
    ALTER TABLE "companies" VALIDATE CONSTRAINT companies_currency_php;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "quotes" WHERE "currency" <> 'PHP') THEN
    ALTER TABLE "quotes" VALIDATE CONSTRAINT quotes_currency_php;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "invoices" WHERE "currency" <> 'PHP') THEN
    ALTER TABLE "invoices" VALIDATE CONSTRAINT invoices_currency_php;
  END IF;
END $$;

/* DOWN (manual):
ALTER TABLE "companies" DROP CONSTRAINT companies_currency_php;
ALTER TABLE "quotes"    DROP CONSTRAINT quotes_currency_php;
ALTER TABLE "invoices"  DROP CONSTRAINT invoices_currency_php;
ALTER TABLE "companies" ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "quotes"    ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "invoices"  ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "cities"    ALTER COLUMN "timezone" SET DEFAULT 'Europe/London'; */
