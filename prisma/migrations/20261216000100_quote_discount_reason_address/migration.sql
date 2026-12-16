-- Quotes: why a discount was given, and where the work will happen (backend handoff 2026-12-16, frontend PR #73).
--
--   quotes."discountReason"  text, 3..500 characters (spaces at the ends do not count), staff-only.
--   quotes."addressId"       the service location chosen at quote time. NULL = not chosen yet.
--
-- RULES
--   * A discount needs a reason: discountMinor > 0 requires discountReason (CHECK quotes_discount_reason_required).
--     A reason without a discount is allowed (a draft being edited). NUL cannot be stored in a PostgreSQL text value at all
--     (the server answers 22021), so the API must refuse it first (safeText); there is no CHECK for it because none is possible.
--   * The address must be a LIVE address of the quote's OWN customer, company and city:
--       - FK ("addressId","companyId","cityId") -> addresses("id","companyId","cityId") (unique key already exists): another
--         company or another city is refused (23503). ON DELETE RESTRICT: a hard delete of an address a quote points at is refused.
--       - trigger quotes_address_guard (SECURITY DEFINER, so it sees the address whatever the caller's RLS shows): refuses an address of
--         ANOTHER customer of the same company, and a soft-deleted address, when the address is set or changed (23514). A quote keeps
--         pointing at an address soft-deleted later; only choosing one is refused.
--       - deferred constraint triggers re-check "same customer" at COMMIT when quotes.customerId or addresses.customerId moves, so the
--         customer merge (which re-points quotes and addresses in two statements) still works and anything else cannot drift.
--     (A composite FK on customerId was rejected: it would make the merge fail halfway.)
--   * Once the quote leaves DRAFT, discountReason and addressId freeze with the price (quotes_guard extended; same 23514 error as
--     the price freeze). Sending, accepting, declining and expiry do not touch them and still work.
--
-- EXISTING ROWS. Rows with discountMinor > 0 and no reason exist (seed, dev data). NOT VALID would not help: PostgreSQL still checks a
-- NOT VALID CHECK on every UPDATE of such a row, so a legacy quote could not even be accepted. So they are BACKFILLED with the placeholder
-- 'Discount recorded before reasons were required' (46 chars, plain, recognisable) and the CHECKs are added fully validated. The backfill
-- runs BEFORE the freeze is extended (a sent quote could not be updated afterwards). It does not change price, status or updatedAt.
--
-- RLS: unchanged. The policies are per row, not per column: quotes stay closed to SUBCONTRACTOR (no policy) and STAFF sees only quotes of
-- their own leads (SEC-17); the new columns inherit that. The SEC-32 address window (20261215000300) is untouched; the guard function
-- reads addresses as owner only to answer "is this a live address of that customer", and returns no address data.
-- No index: addressId is only read together with its quote, and the FK parent keys already exist.

ALTER TABLE "quotes" ADD COLUMN "discountReason" TEXT;
ALTER TABLE "quotes" ADD COLUMN "addressId" UUID;

UPDATE "quotes" SET "discountReason" = 'Discount recorded before reasons were required'
 WHERE "discountMinor" > 0 AND "discountReason" IS NULL;

ALTER TABLE "quotes" ADD CONSTRAINT quotes_discount_reason_shape CHECK (
  "discountReason" IS NULL OR (char_length(btrim("discountReason")) >= 3 AND char_length("discountReason") <= 500));
ALTER TABLE "quotes" ADD CONSTRAINT quotes_discount_reason_required CHECK ("discountMinor" = 0 OR "discountReason" IS NOT NULL);

ALTER TABLE "quotes" ADD CONSTRAINT "quotes_addressId_companyId_cityId_fkey"
  FOREIGN KEY ("addressId", "companyId", "cityId") REFERENCES "addresses"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Choosing an address: live, and of the quote's own customer.
CREATE FUNCTION quotes_address_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a RECORD;
BEGIN
  IF NEW."addressId" IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."addressId" IS NOT DISTINCT FROM OLD."addressId" THEN RETURN NEW; END IF;
  SELECT "customerId", "deletedAt" INTO a FROM "addresses" WHERE "id" = NEW."addressId" AND "companyId" = NEW."companyId";
  IF NOT FOUND THEN
    RETURN NEW; -- the foreign key reports this (23503)
  END IF;
  IF a."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'quote % cannot use a deleted address', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF a."customerId" <> NEW."customerId" THEN
    RAISE EXCEPTION 'quote % address belongs to another customer', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION quotes_address_guard() FROM PUBLIC;
CREATE TRIGGER quotes_address_guard BEFORE INSERT OR UPDATE OF "addressId" ON "quotes"
  FOR EACH ROW EXECUTE FUNCTION quotes_address_guard();

-- At COMMIT: no quote may point at an address of a different customer (covers a moved quote.customerId and a moved address.customerId).
CREATE FUNCTION quotes_address_customer_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'quotes' THEN
    IF NEW."addressId" IS NOT NULL AND EXISTS (
         SELECT 1 FROM "addresses" a WHERE a."id" = NEW."addressId" AND a."customerId" <> NEW."customerId") THEN
      RAISE EXCEPTION 'quote % address belongs to another customer', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "quotes" q WHERE q."addressId" = NEW."id" AND q."customerId" <> NEW."customerId") THEN
    RAISE EXCEPTION 'address % is used by a quote of another customer', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION quotes_address_customer_check() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER quotes_address_customer_check AFTER UPDATE OF "customerId" ON "quotes"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotes_address_customer_check();
CREATE CONSTRAINT TRIGGER quotes_address_customer_check AFTER UPDATE OF "customerId" ON "addresses"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotes_address_customer_check();

-- The freeze (20261214000200) plus the two new columns.
CREATE OR REPLACE FUNCTION quotes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'DRAFT' AND NEW."status" IN ('SENT', 'DECLINED'))
         OR (OLD."status" = 'SENT' AND NEW."status" IN ('ACCEPTED', 'DECLINED', 'EXPIRED'))) THEN
      RAISE EXCEPTION 'quote % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'SENT' THEN
      NEW."sentAt" := coalesce(NEW."sentAt", now());
    ELSIF NEW."status" = 'ACCEPTED' THEN
      IF OLD."validUntil" IS NOT NULL AND OLD."validUntil" <= now() THEN
        RAISE EXCEPTION 'quote % has expired and cannot be accepted', OLD."id" USING ERRCODE = 'check_violation';
      END IF;
      NEW."acceptedAt" := coalesce(NEW."acceptedAt", now());
    ELSIF NEW."status" = 'DECLINED' THEN
      NEW."declinedAt" := coalesce(NEW."declinedAt", now());
    END IF;
  END IF;
  IF OLD."status" <> 'DRAFT' AND
     (NEW."lines", NEW."subtotalMinor", NEW."discountMinor", NEW."discountReason", NEW."taxMinor", NEW."totalMinor", NEW."currency",
      NEW."cityId", NEW."publicToken", NEW."addressId")
     IS DISTINCT FROM
     (OLD."lines", OLD."subtotalMinor", OLD."discountMinor", OLD."discountReason", OLD."taxMinor", OLD."totalMinor", OLD."currency",
      OLD."cityId", OLD."publicToken", OLD."addressId") THEN
    RAISE EXCEPTION 'quote % is no longer a draft: its price, discount reason, address, city and token are frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

/* DOWN (manual): restore the previous quotes_guard from 20261214000200_quote_acceptance (without discountReason and addressId), then
DROP TRIGGER quotes_address_customer_check ON "addresses"; DROP TRIGGER quotes_address_customer_check ON "quotes";
DROP FUNCTION quotes_address_customer_check();
DROP TRIGGER quotes_address_guard ON "quotes"; DROP FUNCTION quotes_address_guard();
ALTER TABLE "quotes" DROP CONSTRAINT "quotes_addressId_companyId_cityId_fkey";
ALTER TABLE "quotes" DROP CONSTRAINT quotes_discount_reason_required, DROP CONSTRAINT quotes_discount_reason_shape;
ALTER TABLE "quotes" DROP COLUMN "addressId", DROP COLUMN "discountReason";
(the placeholder backfill is not undone: the column it filled is dropped.) */
