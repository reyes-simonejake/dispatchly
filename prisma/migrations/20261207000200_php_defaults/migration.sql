-- Philippine defaults (handoff item 2): PHP currency and Asia/Manila timezone.
-- Prisma cannot express CHECK constraints, so they live here (the schema.prisma defaults are changed to match).
-- Money stays integer minor units (centavos). VAT (12%) is applied by the app via computeTotals; the DB only
-- checks that total = subtotal + tax - discount (invoices_total_matches / quotes_total_matches).

ALTER TABLE "companies" ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "quotes"    ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "invoices"  ALTER COLUMN "currency" SET DEFAULT 'PHP';
ALTER TABLE "cities"    ALTER COLUMN "timezone" SET DEFAULT 'Asia/Manila';

-- Pre-launch: the only rows that can exist are the fictional GBP demo seed. Relabel them PHP so the CHECKs can be
-- added (a NOT VALID check would still reject the later UPDATEs of those rows, e.g. the slug backfill). The AMOUNTS
-- are not converted: run `pnpm --filter @dispatchly/db reseed` on any database that held the old seed.
UPDATE "companies" SET "currency" = 'PHP' WHERE "currency" <> 'PHP';
UPDATE "quotes"    SET "currency" = 'PHP' WHERE "currency" <> 'PHP';
UPDATE "invoices"  SET "currency" = 'PHP' WHERE "currency" <> 'PHP';

ALTER TABLE "companies" ADD CONSTRAINT companies_currency_php CHECK ("currency" = 'PHP');
ALTER TABLE "quotes"    ADD CONSTRAINT quotes_currency_php    CHECK ("currency" = 'PHP');
ALTER TABLE "invoices"  ADD CONSTRAINT invoices_currency_php  CHECK ("currency" = 'PHP');

/* DOWN (manual):
ALTER TABLE "companies" DROP CONSTRAINT companies_currency_php;
ALTER TABLE "quotes"    DROP CONSTRAINT quotes_currency_php;
ALTER TABLE "invoices"  DROP CONSTRAINT invoices_currency_php;
ALTER TABLE "companies" ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "quotes"    ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "invoices"  ALTER COLUMN "currency" SET DEFAULT 'GBP';
ALTER TABLE "cities"    ALTER COLUMN "timezone" SET DEFAULT 'Europe/London'; */
