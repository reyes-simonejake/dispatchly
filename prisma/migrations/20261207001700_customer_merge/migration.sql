-- Merge two customers into one (Phase 2): app_merge_customers(survivor, duplicate).
--
-- One transaction (a function call is one statement): re-points leads, quotes, bookings, jobs, invoices, addresses and
-- notes of the duplicate to the survivor, soft-deletes the duplicate with mergedIntoId (which frees its phone and email
-- for the unique rule), gives the survivor the duplicate's email when it has none, unions the tags, keeps the EARLIER
-- first-touch attribution, leaves a note on the survivor and writes an audit row. Nothing is deleted.
--
-- SECURITY DEFINER with explicit checks, because customer_notes may only be edited by their author and a merge must move
-- every note. The checks mirror the RLS rules: a session (app.company_id) is required, SUBCONTRACTOR and STAFF are refused
-- (managers and admins merge), both customers must be live, in the caller's company, and in cities the caller may see.
-- Tenant-scoped foreign keys are respected: every UPDATE filters by companyId, and notes take the survivor's cityId
-- because customer_notes -> customers is keyed on (id, companyId, cityId).
--
-- Errors: 42501 not allowed (role, or a city the caller cannot see), P0002 customer not found (also another company's),
-- 22023 same customer twice, already merged or deleted.

CREATE FUNCTION app_merge_customers(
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

  -- the audit trail (ids derive from the duplicate's id, so a seeded merge is repeatable): a note on the survivor (keeps the other phone number visible) and an audit row
  v_actor := CASE WHEN app_role() = 'SYSTEM' THEN NULL ELSE app_user_id() END;
  INSERT INTO "customer_notes" ("id", "companyId", "cityId", "customerId", "body", "authorId", "createdAt")
  VALUES (md5('customer-merge-note:' || p_duplicate::text)::uuid, v_co, s."cityId", p_survivor,
          'Merged duplicate customer "' || d."name" || '" (' || d."phone" || coalesce(', ' || d."email", '') || ').'
            || coalesce(' Reason: ' || p_reason, ''), v_actor, p_now);
  INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "before", "after", "reason", "createdAt")
  VALUES (md5('customer-merge-audit:' || p_duplicate::text)::uuid, v_co, s."cityId", v_actor, 'UPDATE', 'customer', p_survivor::text,
          jsonb_build_object('duplicateId', p_duplicate, 'duplicatePhone', d."phone", 'duplicateEmail', d."email"),
          jsonb_build_object('survivorId', p_survivor, 'leads', n_leads, 'quotes', n_quotes, 'bookings', n_bookings,
                             'jobs', n_jobs, 'invoices', n_invoices, 'addresses', n_addresses, 'notes', n_notes),
          coalesce(p_reason, 'duplicate customer merged'), p_now);

  RETURN jsonb_build_object('survivorId', p_survivor, 'duplicateId', p_duplicate, 'leads', n_leads, 'quotes', n_quotes,
    'bookings', n_bookings, 'jobs', n_jobs, 'invoices', n_invoices, 'addresses', n_addresses, 'notes', n_notes);
END $$;
REVOKE ALL ON FUNCTION app_merge_customers(uuid, uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_merge_customers(uuid, uuid, text, timestamptz) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_merge_customers(uuid, uuid, text, timestamptz);
-- data already merged stays merged (no un-merge by design); restore from the audit row if ever needed. */
