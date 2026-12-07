-- Customer duplicate rule: one live customer per phone and per email inside a company, race-proof (Phase 2).
--
-- WHAT IS UNIQUE: among customers that are not merged away and not soft-deleted,
--     (companyId, phoneNorm)                       is unique
--     (companyId, emailNorm) WHERE emailNorm NOT NULL  is unique
--   Company-wide on purpose: the same person reaching two cities is one customer. Merged rows (mergedIntoId set,
--   always soft-deleted too) and deleted rows are excluded, so a merge frees the phone and email of the duplicate.
--
-- WHO NORMALISES: the database. A BEFORE INSERT/UPDATE trigger overwrites phoneNorm and emailNorm from phone and
-- email, so the API cannot disagree with the index. app_norm_phone():
--     digits only, keep a leading '+'. Philippine local numbers become international:
--     0917 123 4567 / 63917... / +63 917... -> +639171234567; landline 02 8123 4567 -> +63281234567.
--     Anything else keeps its digits (7..15 of them); fewer or more is rejected (SQLSTATE 23514).
--
-- HOW TO CREATE A CUSTOMER FROM A CONTACT: app_customer_find_or_create() (SECURITY INVOKER, so RLS applies).
-- It finds by phone, then by email, else inserts; a unique violation raised by a concurrent insert is caught and the
-- winner is read back, so two simultaneous calls with the same contact produce ONE customer.
--
-- phoneNorm now defaults to '' so Prisma create() can omit it (the trigger replaces it).

-- ───── normalisation ─────
CREATE FUNCTION app_norm_phone(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN p IS NULL THEN NULL
    WHEN x.plus AND x.d ~ '^[0-9]{7,15}$' THEN '+' || x.d
    WHEN x.d ~ '^0[0-9]{9,10}$'           THEN '+63' || substr(x.d, 2)
    WHEN x.d ~ '^63[0-9]{10}$'            THEN '+' || x.d
    WHEN x.d ~ '^[0-9]{7,15}$'            THEN x.d
    ELSE NULL
  END
  FROM (SELECT regexp_replace(p, '[^0-9]', '', 'g') AS d, btrim(p) LIKE '+%' AS plus) x
$$;

CREATE FUNCTION app_norm_email(p text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT nullif(lower(btrim(p)), '') $$;

CREATE FUNCTION customers_normalise() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."phoneNorm" := app_norm_phone(NEW."phone");
  IF NEW."phoneNorm" IS NULL THEN
    RAISE EXCEPTION 'phone number is not valid' USING ERRCODE = 'check_violation';
  END IF;
  NEW."emailNorm" := app_norm_email(NEW."email");
  RETURN NEW;
END $$;
CREATE TRIGGER customers_normalise BEFORE INSERT OR UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_normalise();

ALTER TABLE "customers" ALTER COLUMN "phoneNorm" SET DEFAULT '';
ALTER TABLE "customers" ADD CONSTRAINT customers_email_shape
  CHECK ("emailNorm" IS NULL OR "emailNorm" ~ '^[^@[:space:]]+@[^@[:space:]]+$');

-- ───── merge bookkeeping: merged rows are soft-deleted, one level deep, never un-merged ─────
ALTER TABLE "customers" ADD CONSTRAINT customers_merged_is_deleted
  CHECK ("mergedIntoId" IS NULL OR ("deletedAt" IS NOT NULL AND "mergedIntoId" <> "id"));

CREATE FUNCTION customers_merge_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."mergedIntoId" IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM "customers" t WHERE t."id" = NEW."mergedIntoId" AND t."mergedIntoId" IS NOT NULL) THEN
      RAISE EXCEPTION 'cannot merge into a customer that is itself merged' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM "customers" k WHERE k."mergedIntoId" = NEW."id") THEN
      RAISE EXCEPTION 'customers merged into this one must be re-pointed first' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- no un-merge (a foreign-key SET NULL from deleting the target runs at depth > 1 and is let through)
  IF TG_OP = 'UPDATE' AND OLD."mergedIntoId" IS NOT NULL AND NEW."mergedIntoId" IS NULL AND pg_trigger_depth() = 1 THEN
    RAISE EXCEPTION 'a merged customer cannot be un-merged' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_merge_guard BEFORE INSERT OR UPDATE OF "mergedIntoId" ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_merge_guard();

-- ───── the rule itself ─────
-- Fails (and changes nothing) when existing live customers already share a phone or email.
CREATE UNIQUE INDEX customers_company_phone_live_key ON "customers" ("companyId", "phoneNorm")
  WHERE "mergedIntoId" IS NULL AND "deletedAt" IS NULL;
CREATE UNIQUE INDEX customers_company_email_live_key ON "customers" ("companyId", "emailNorm")
  WHERE "emailNorm" IS NOT NULL AND "mergedIntoId" IS NULL AND "deletedAt" IS NULL;
-- the non-unique lookups they replace
DROP INDEX "customers_companyId_phoneNorm_idx";
DROP INDEX "customers_companyId_emailNorm_idx";

-- ───── atomic find-or-create ─────
-- Returns one row: "customerId", "cityId" (the customer's HOME city, which can differ from p_city when the match
-- lives in another city), "created", "matchedBy" ('PHONE' | 'EMAIL' | NULL when created) and "otherMatchId": a
-- DIFFERENT live customer that matches by email when the phone matched another (a merge suggestion, else NULL).
-- Existing customers are returned untouched (nothing is overwritten). SQLSTATE: 23514 bad phone, 42501 the contact
-- belongs to a customer this session cannot see (RLS),.
CREATE FUNCTION app_customer_find_or_create(
  p_company uuid, p_city uuid, p_name text, p_phone text, p_email text DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS TABLE ("customerId" uuid, "cityId" uuid, "created" boolean, "matchedBy" text, "otherMatchId" uuid)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_phone text := app_norm_phone(p_phone);
  v_email text := app_norm_email(p_email);
  v_pid uuid; v_pcity uuid; v_eid uuid; v_ecity uuid;
  v_id uuid;
  v_try int := 0;
BEGIN
  IF v_phone IS NULL THEN
    RAISE EXCEPTION 'phone number is not valid' USING ERRCODE = 'check_violation';
  END IF;
  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'name is required' USING ERRCODE = 'check_violation';
  END IF;
  LOOP
    v_try := v_try + 1;
    v_pid := NULL; v_eid := NULL;
    SELECT c."id", c."cityId" INTO v_pid, v_pcity FROM "customers" c
     WHERE c."companyId" = p_company AND c."phoneNorm" = v_phone AND c."mergedIntoId" IS NULL AND c."deletedAt" IS NULL;
    IF v_email IS NOT NULL THEN
      SELECT c."id", c."cityId" INTO v_eid, v_ecity FROM "customers" c
       WHERE c."companyId" = p_company AND c."emailNorm" = v_email AND c."mergedIntoId" IS NULL AND c."deletedAt" IS NULL;
    END IF;
    IF v_pid IS NOT NULL THEN
      RETURN QUERY SELECT v_pid, v_pcity, false, 'PHONE'::text,
                          CASE WHEN v_eid IS DISTINCT FROM v_pid THEN v_eid END;
      RETURN;
    ELSIF v_eid IS NOT NULL THEN
      RETURN QUERY SELECT v_eid, v_ecity, false, 'EMAIL'::text, NULL::uuid;
      RETURN;
    END IF;
    BEGIN
      INSERT INTO "customers" ("id", "companyId", "cityId", "name", "phone", "email", "tags", "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), p_company, p_city, btrim(p_name), btrim(p_phone), nullif(btrim(p_email), ''),
              ARRAY[]::text[], p_now, p_now)
      RETURNING "customers"."id" INTO v_id;
      RETURN QUERY SELECT v_id, p_city, true, NULL::text, NULL::uuid;
      RETURN;
    EXCEPTION WHEN unique_violation THEN
      -- A concurrent call inserted the same phone or email first (we waited for it to commit). Read it back.
      IF v_try >= 3 THEN
        RAISE EXCEPTION 'this contact already belongs to a customer outside your access' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION app_customer_find_or_create(uuid, uuid, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_customer_find_or_create(uuid, uuid, text, text, text, timestamptz) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_customer_find_or_create(uuid, uuid, text, text, text, timestamptz);
CREATE INDEX "customers_companyId_phoneNorm_idx" ON "customers"("companyId", "phoneNorm");
CREATE INDEX "customers_companyId_emailNorm_idx" ON "customers"("companyId", "emailNorm");
DROP INDEX customers_company_email_live_key; DROP INDEX customers_company_phone_live_key;
DROP TRIGGER customers_merge_guard ON "customers"; DROP FUNCTION customers_merge_guard();
ALTER TABLE "customers" DROP CONSTRAINT customers_merged_is_deleted, DROP CONSTRAINT customers_email_shape;
ALTER TABLE "customers" ALTER COLUMN "phoneNorm" DROP DEFAULT;
DROP TRIGGER customers_normalise ON "customers"; DROP FUNCTION customers_normalise();
DROP FUNCTION app_norm_email(text); DROP FUNCTION app_norm_phone(text); */
