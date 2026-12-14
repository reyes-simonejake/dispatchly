-- Phase 3 (2/6): quote acceptance (SPEC 4.7, demo step 4: the customer accepts online and a booking is created).
--
-- quotes already had publicToken (unique), validUntil (expiry), sentAt and acceptedAt. Added:
--   acceptedByName   the name typed on the public page when accepting (2..120 chars); no IP, e-mail or user agent is kept
--   declinedAt, declineReason
-- Rules the database now enforces (CHECKs are NOT VALID so an older dev row does not block the migration; every new or
-- changed row is checked):
--   * ACCEPTED needs acceptedAt and acceptedByName; DECLINED needs declinedAt; anything sent needs sentAt.
--   * Status moves DRAFT -> SENT -> ACCEPTED | DECLINED | EXPIRED (DRAFT -> DECLINED allowed: a coordinator withdraws a draft).
--     ACCEPTED, DECLINED and EXPIRED are final. A quote cannot be accepted after validUntil.
--   * Once a quote leaves DRAFT its price (lines, subtotal, discount, tax, total), currency, city and token are frozen, so the
--     customer accepts exactly what they were shown. To change a price, write a new quote. (customerId may still move: a customer
--     merge re-points it.)
--   * A booking that names a quote needs that quote ACCEPTED, for the same customer and city.
-- Public acceptance has no session: look the company up with app_company_by_quote_token(token) (uuid only, like the slug and
-- widget-key lookups), then run the update as SYSTEM for that company. Rate-limit the endpoint: it reveals whether a token exists.

ALTER TABLE "quotes" ADD COLUMN "acceptedByName" TEXT;
ALTER TABLE "quotes" ADD COLUMN "declinedAt" TIMESTAMPTZ(3);
ALTER TABLE "quotes" ADD COLUMN "declineReason" TEXT;

ALTER TABLE "quotes" ADD CONSTRAINT quotes_acceptance_shape CHECK (
  ("status" = 'ACCEPTED') = ("acceptedAt" IS NOT NULL)
  AND ("status" <> 'ACCEPTED' OR ("acceptedByName" IS NOT NULL AND char_length(btrim("acceptedByName")) BETWEEN 2 AND 120))
  AND ("acceptedByName" IS NULL OR "status" = 'ACCEPTED')) NOT VALID;
ALTER TABLE "quotes" ADD CONSTRAINT quotes_decline_shape CHECK (
  ("status" = 'DECLINED') = ("declinedAt" IS NOT NULL)
  AND ("declineReason" IS NULL OR ("status" = 'DECLINED' AND char_length("declineReason") <= 500))) NOT VALID;
ALTER TABLE "quotes" ADD CONSTRAINT quotes_sent_shape CHECK (
  "status" = 'DRAFT' OR "status" = 'DECLINED' OR "sentAt" IS NOT NULL) NOT VALID;
ALTER TABLE "quotes" ADD CONSTRAINT quotes_validity_order CHECK ("validUntil" IS NULL OR "sentAt" IS NULL OR "validUntil" > "sentAt") NOT VALID;

-- the public page finds a quote by token (unique index quotes_publicToken_key already exists); the expiry sweep finds SENT quotes by date
CREATE INDEX quotes_open_expiry_idx ON "quotes" ("validUntil") WHERE "status" = 'SENT';

CREATE FUNCTION quotes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
     (NEW."lines", NEW."subtotalMinor", NEW."discountMinor", NEW."taxMinor", NEW."totalMinor", NEW."currency",
      NEW."cityId", NEW."publicToken")
     IS DISTINCT FROM
     (OLD."lines", OLD."subtotalMinor", OLD."discountMinor", OLD."taxMinor", OLD."totalMinor", OLD."currency",
      OLD."cityId", OLD."publicToken") THEN
    RAISE EXCEPTION 'quote % is no longer a draft: its price, city and token are frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotes_guard BEFORE UPDATE ON "quotes" FOR EACH ROW EXECUTE FUNCTION quotes_guard();

-- Company of a quote token, before a session exists. Returns only the uuid.
CREATE FUNCTION app_company_by_quote_token(p_token text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT q."companyId" FROM "quotes" q WHERE p_token IS NOT NULL AND q."publicToken" = p_token AND q."deletedAt" IS NULL
$$;
REVOKE ALL ON FUNCTION app_company_by_quote_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_company_by_quote_token(text) TO dispatchly_app;

-- Mark every SENT quote past its validUntil as EXPIRED (a worker runs this; returns the count). SECURITY INVOKER: a manager
-- expires only the quotes they can see, SYSTEM all of the company.
CREATE FUNCTION app_quotes_expire_due() RETURNS integer
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE n integer;
BEGIN
  UPDATE "quotes" SET "status" = 'EXPIRED', "updatedAt" = now()
   WHERE "companyId" = app_company_id() AND "status" = 'SENT' AND "validUntil" IS NOT NULL AND "validUntil" <= now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION app_quotes_expire_due() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_quotes_expire_due() TO dispatchly_app;

-- A booking that names a quote needs it accepted, for the same customer and city.
CREATE FUNCTION bookings_quote_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record;
BEGIN
  IF NEW."quoteId" IS NULL THEN RETURN NEW; END IF;
  SELECT "status", "customerId", "cityId" INTO q FROM "quotes" WHERE "id" = NEW."quoteId" AND "companyId" = NEW."companyId";
  IF NOT FOUND OR q."status" <> 'ACCEPTED' THEN
    RAISE EXCEPTION 'booking % needs an ACCEPTED quote', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  IF q."customerId" <> NEW."customerId" OR q."cityId" <> NEW."cityId" THEN
    RAISE EXCEPTION 'booking % does not match the customer and city of its quote', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_quote_guard BEFORE INSERT OR UPDATE OF "quoteId" ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION bookings_quote_guard();

/* DOWN (manual):
DROP TRIGGER bookings_quote_guard ON "bookings"; DROP FUNCTION bookings_quote_guard();
DROP FUNCTION app_quotes_expire_due(); DROP FUNCTION app_company_by_quote_token(text);
DROP TRIGGER quotes_guard ON "quotes"; DROP FUNCTION quotes_guard();
DROP INDEX quotes_open_expiry_idx;
ALTER TABLE "quotes" DROP CONSTRAINT quotes_validity_order, DROP CONSTRAINT quotes_sent_shape,
  DROP CONSTRAINT quotes_decline_shape, DROP CONSTRAINT quotes_acceptance_shape;
ALTER TABLE "quotes" DROP COLUMN "declineReason", DROP COLUMN "declinedAt", DROP COLUMN "acceptedByName"; */
