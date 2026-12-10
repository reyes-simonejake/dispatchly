-- app_merge_customers(), two changes (same signature, so grants are kept):
--  * SEC-21: a CITY_MANAGER is refused (42501) when any row that would move belongs to a city they cannot see.
--    Before, only the two customers' home cities were checked, so a manager re-pointed another city's leads and jobs.
--  * SEC-19 (part): the duplicate's phone and email are no longer copied into audit_logs.before or the merge note.
--    audit_logs cannot be edited, so a copy there could never be erased. Rows written before this migration keep theirs.

CREATE OR REPLACE FUNCTION app_merge_customers(
  p_survivor uuid, p_duplicate uuid, p_reason text DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_co uuid := app_company_id();
  s record; d record;
  v_actor uuid;
  n_leads int; n_quotes int; n_bookings int; n_jobs int; n_invoices int; n_addresses int; n_notes int;
BEGIN
  IF v_co IS NULL OR app_role() NOT IN ('ADMIN', 'SYSTEM', 'CITY_MANAGER') THEN
    RAISE EXCEPTION 'not allowed to merge customers' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_survivor IS NULL OR p_duplicate IS NULL OR p_survivor = p_duplicate THEN
    RAISE EXCEPTION 'pick two different customers' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- lock both rows in a fixed order so two opposite merges cannot deadlock
  PERFORM 1 FROM "customers" WHERE "companyId" = v_co AND "id" IN (p_survivor, p_duplicate) ORDER BY "id" FOR UPDATE;
  SELECT * INTO s FROM "customers" WHERE "id" = p_survivor AND "companyId" = v_co;
  SELECT * INTO d FROM "customers" WHERE "id" = p_duplicate AND "companyId" = v_co;
  IF s."id" IS NULL OR d."id" IS NULL THEN
    RAISE EXCEPTION 'customer not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT (app_city_ok(s."cityId") AND app_city_ok(d."cityId")) THEN
    RAISE EXCEPTION 'not allowed to merge customers outside your cities' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s."mergedIntoId" IS NOT NULL OR s."deletedAt" IS NOT NULL OR d."mergedIntoId" IS NOT NULL OR d."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'both customers must be live (not merged or deleted)' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- SEC-21: the duplicate's rows move with it. A non-admin may not move rows of a city they cannot see.
  IF NOT app_is_admin() AND EXISTS (
       SELECT 1 FROM (
         SELECT "cityId" FROM "leads"          WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "quotes"         WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "bookings"       WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "jobs"           WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "invoices"       WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "addresses"      WHERE "customerId" = p_duplicate AND "companyId" = v_co
         UNION ALL SELECT "cityId" FROM "customer_notes" WHERE "customerId" = p_duplicate AND "companyId" = v_co
       ) x WHERE NOT app_city_ok(x."cityId")) THEN
    RAISE EXCEPTION 'not allowed: the duplicate has records outside your cities, ask an admin to merge'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- customers already merged into the duplicate follow it to the survivor, then the duplicate itself is retired
  UPDATE "customers" SET "mergedIntoId" = p_survivor, "updatedAt" = p_now
   WHERE "companyId" = v_co AND "mergedIntoId" = p_duplicate;
  UPDATE "customers" SET "mergedIntoId" = p_survivor, "deletedAt" = p_now, "updatedAt" = p_now
   WHERE "id" = p_duplicate AND "companyId" = v_co;

  -- survivor: fill a missing email (free now), union tags, adopt an earlier first touch
  UPDATE "customers" SET
    "email" = coalesce("email", d."email"),
    "tags" = (SELECT coalesce(array_agg(DISTINCT t ORDER BY t), ARRAY[]::text[]) FROM unnest(coalesce(s."tags", '{}') || coalesce(d."tags", '{}')) t),
    "updatedAt" = p_now
   WHERE "id" = p_survivor AND "companyId" = v_co;
  IF d."firstTouchAt" IS NOT NULL AND (s."firstTouchAt" IS NULL OR d."firstTouchAt" < s."firstTouchAt") THEN
    UPDATE "customers" SET
      "firstTouchAt" = d."firstTouchAt", "firstTouchLeadId" = d."firstTouchLeadId", "firstTouchChannel" = d."firstTouchChannel",
      "firstTouchCampaignId" = d."firstTouchCampaignId", "firstTouchUtmSource" = d."firstTouchUtmSource",
      "firstTouchUtmMedium" = d."firstTouchUtmMedium", "firstTouchUtmCampaign" = d."firstTouchUtmCampaign",
      "firstTouchLandingPage" = d."firstTouchLandingPage", "firstTouchReferrer" = d."firstTouchReferrer"
     WHERE "id" = p_survivor AND "companyId" = v_co;
  END IF;

  -- children (each indexed on customerId)
  UPDATE "leads"     SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_leads = ROW_COUNT;
  UPDATE "quotes"    SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_quotes = ROW_COUNT;
  UPDATE "bookings"  SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_bookings = ROW_COUNT;
  UPDATE "jobs"      SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_jobs = ROW_COUNT;
  UPDATE "invoices"  SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_invoices = ROW_COUNT;
  UPDATE "addresses" SET "customerId" = p_survivor, "updatedAt" = p_now WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_addresses = ROW_COUNT;
  UPDATE "customer_notes" SET "customerId" = p_survivor, "cityId" = s."cityId" WHERE "customerId" = p_duplicate AND "companyId" = v_co;
  GET DIAGNOSTICS n_notes = ROW_COUNT;

  -- the audit trail (ids derive from the duplicate's id, so a seeded merge is repeatable): a note on the survivor and an
  -- audit row. SEC-19: no phone or email is copied; audit rows cannot be changed, and the retired row still holds both.
  v_actor := CASE WHEN app_role() = 'SYSTEM' THEN NULL ELSE app_user_id() END;
  INSERT INTO "customer_notes" ("id", "companyId", "cityId", "customerId", "body", "authorId", "createdAt")
  VALUES (md5('customer-merge-note:' || p_duplicate::text)::uuid, v_co, s."cityId", p_survivor,
          'Merged duplicate customer "' || d."name" || '".'
            || coalesce(' Reason: ' || p_reason, ''), v_actor, p_now);
  INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "before", "after", "reason", "createdAt")
  VALUES (md5('customer-merge-audit:' || p_duplicate::text)::uuid, v_co, s."cityId", v_actor, 'UPDATE', 'customer', p_survivor::text,
          jsonb_build_object('duplicateId', p_duplicate),
          jsonb_build_object('survivorId', p_survivor, 'leads', n_leads, 'quotes', n_quotes, 'bookings', n_bookings,
                             'jobs', n_jobs, 'invoices', n_invoices, 'addresses', n_addresses, 'notes', n_notes),
          coalesce(p_reason, 'duplicate customer merged'), p_now);

  RETURN jsonb_build_object('survivorId', p_survivor, 'duplicateId', p_duplicate, 'leads', n_leads, 'quotes', n_quotes,
    'bookings', n_bookings, 'jobs', n_jobs, 'invoices', n_invoices, 'addresses', n_addresses, 'notes', n_notes);
END $$;
/* DOWN (manual): re-run the function from 20261207001700_customer_merge as CREATE OR REPLACE FUNCTION. */
