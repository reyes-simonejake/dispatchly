-- Public lead intake with no session (Phase 2): app_public_lead_intake().
--
-- The website widget has no user. The API resolves nothing first: it calls this one function with the widget key, and
-- the function does everything inside one transaction, as the table owner (SECURITY DEFINER, search_path pinned, EXECUTE
-- granted to dispatchly_app only), so the request needs NO SYSTEM session and no company context:
--   1. widget key -> company (unknown or disabled key: P0002)
--   2. city and service must be ACTIVE and belong to that company (anything else: 22023, one message, no detail)
--   3. validates and caps every field (name, phone, email, message, attribution values)
--   4. rate limit per fingerprint (default 5 leads per hour per company; P0429 beyond it), serialised per fingerprint
--      with an advisory lock so a burst cannot slip past the count
--   5. find-or-create the customer (phone, then email), so a repeat contact never makes a second customer
--   6. double-submit guard: the same customer asking for the same service within 10 minutes returns the existing lead
--   7. inserts the lead (status NEW, unassigned, SLA clock started by the leads_default_sla trigger, first-touch carried
--      to the customer by leads_carry_first_touch), channel and campaign derived here, plus a timeline event
-- It returns ids and times only, never contact data. Routing happens afterwards, in the API, as SYSTEM.
--
-- p_fingerprint: hex HMAC-SHA256 of (ip + user-agent) computed by the API with a server secret. NEVER the raw IP.
-- p_attribution: JSON object with any of gclid, fbclid, utmSource, utmMedium, utmCampaign, utmTerm, utmContent,
--   landingPage, referrer (other keys are ignored; each value is capped at 512 characters, URLs at 2048).
-- p_channel: NULL = derive (gclid -> GOOGLE_ADS, fbclid -> META_ADS, paid utm -> that network, utmMedium referral ->
--   REFERRAL, a referrer -> ORGANIC, else DIRECT). The campaign is matched on utmCampaign.
--
-- Errors: P0002 unknown widget key | 22023 unknown city/service | 23514 invalid field | P0429 rate limited.

CREATE FUNCTION app_public_lead_intake(
  p_widget_key text, p_city uuid, p_service uuid, p_name text, p_phone text,
  p_email text DEFAULT NULL, p_message text DEFAULT NULL,
  p_attribution jsonb DEFAULT '{}'::jsonb, p_channel "LeadChannel" DEFAULT NULL,
  p_fingerprint text DEFAULT NULL, p_max_per_hour integer DEFAULT 5, p_now timestamptz DEFAULT now())
RETURNS TABLE ("leadId" uuid, "companyId" uuid, "cityId" uuid, "customerId" uuid, "customerCreated" boolean,
               "leadCreated" boolean, "slaDueAt" timestamptz, "createdAt" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_co uuid;
  v_a jsonb := coalesce(p_attribution, '{}'::jsonb);
  v_key text;
  v_name text := btrim(p_name);
  v_email text := app_norm_email(p_email);
  v_msg text := nullif(btrim(p_message), '');
  v_gclid text; v_fbclid text; v_source text; v_medium text; v_campaign text; v_term text; v_content text;
  v_landing text; v_referrer text;
  v_channel "LeadChannel";
  v_campaign_id uuid;
  v_cust uuid; v_cust_created boolean;
  v_lead uuid; v_lead_created boolean := true; v_sla timestamptz; v_created timestamptz;
BEGIN
  v_co := app_company_by_widget_key(p_widget_key);
  IF v_co IS NULL THEN
    RAISE EXCEPTION 'unknown widget key' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "cities" c WHERE c."id" = p_city AND c."companyId" = v_co AND c."active")
     OR NOT EXISTS (SELECT 1 FROM "services" s WHERE s."id" = p_service AND s."companyId" = v_co AND s."active") THEN
    RAISE EXCEPTION 'unknown city or service' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'name must be 1 to 120 characters' USING ERRCODE = 'check_violation';
  END IF;
  IF app_norm_phone(p_phone) IS NULL THEN
    RAISE EXCEPTION 'phone number is not valid' USING ERRCODE = 'check_violation';
  END IF;
  IF v_email IS NOT NULL AND (char_length(v_email) > 254 OR v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$') THEN
    RAISE EXCEPTION 'email is not valid' USING ERRCODE = 'check_violation';
  END IF;
  IF v_msg IS NOT NULL AND char_length(v_msg) > 2000 THEN
    RAISE EXCEPTION 'message is too long' USING ERRCODE = 'check_violation';
  END IF;
  IF p_fingerprint IS NOT NULL AND p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'fingerprint must be a 64-character lowercase hex digest' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_typeof(v_a) <> 'object' THEN
    RAISE EXCEPTION 'attribution must be a JSON object' USING ERRCODE = 'check_violation';
  END IF;
  FOREACH v_key IN ARRAY ARRAY['gclid','fbclid','utmSource','utmMedium','utmCampaign','utmTerm','utmContent'] LOOP
    IF jsonb_typeof(v_a -> v_key) NOT IN ('string', 'null') AND v_a ? v_key
       OR char_length(coalesce(v_a ->> v_key, '')) > 512 THEN
      RAISE EXCEPTION 'attribution value % is not valid', v_key USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOREACH v_key IN ARRAY ARRAY['landingPage','referrer'] LOOP
    IF jsonb_typeof(v_a -> v_key) NOT IN ('string', 'null') AND v_a ? v_key
       OR char_length(coalesce(v_a ->> v_key, '')) > 2048 THEN
      RAISE EXCEPTION 'attribution value % is not valid', v_key USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  v_gclid := nullif(btrim(v_a ->> 'gclid'), '');         v_fbclid := nullif(btrim(v_a ->> 'fbclid'), '');
  v_source := nullif(btrim(v_a ->> 'utmSource'), '');    v_medium := nullif(btrim(v_a ->> 'utmMedium'), '');
  v_campaign := nullif(btrim(v_a ->> 'utmCampaign'), ''); v_term := nullif(btrim(v_a ->> 'utmTerm'), '');
  v_content := nullif(btrim(v_a ->> 'utmContent'), '');
  v_landing := nullif(btrim(v_a ->> 'landingPage'), ''); v_referrer := nullif(btrim(v_a ->> 'referrer'), '');

  -- rate limit, exact per fingerprint
  IF p_fingerprint IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(v_co::text || p_fingerprint, 0));
    IF (SELECT count(*) FROM "leads" l
         WHERE l."companyId" = v_co AND l."intakeFingerprint" = p_fingerprint
           AND l."createdAt" > p_now - interval '1 hour') >= greatest(p_max_per_hour, 1) THEN
      RAISE EXCEPTION 'too many submissions' USING ERRCODE = 'P0429';
    END IF;
  END IF;

  SELECT f."customerId", f."created" INTO v_cust, v_cust_created
    FROM app_customer_find_or_create(v_co, p_city, v_name, p_phone, v_email, p_now) f;

  -- double submit: same customer, same service, last 10 minutes -> hand back that lead
  SELECT l."id", l."slaDueAt", l."createdAt" INTO v_lead, v_sla, v_created FROM "leads" l
   WHERE l."companyId" = v_co AND l."customerId" = v_cust AND l."serviceId" = p_service AND l."deletedAt" IS NULL
     AND l."createdAt" > p_now - interval '10 minutes'
   ORDER BY l."createdAt" DESC LIMIT 1;
  IF v_lead IS NOT NULL THEN
    RETURN QUERY SELECT v_lead, v_co, p_city, v_cust, v_cust_created, false, v_sla, v_created;
    RETURN;
  END IF;

  v_channel := coalesce(p_channel, CASE
    WHEN v_gclid IS NOT NULL THEN 'GOOGLE_ADS'
    WHEN v_fbclid IS NOT NULL THEN 'META_ADS'
    WHEN lower(coalesce(v_medium, '')) IN ('cpc', 'ppc', 'paid', 'paidsearch') AND lower(coalesce(v_source, '')) LIKE '%google%' THEN 'GOOGLE_ADS'
    WHEN lower(coalesce(v_medium, '')) IN ('cpc', 'ppc', 'paid', 'paid_social', 'paidsocial')
         AND lower(coalesce(v_source, '')) ~ '(facebook|instagram|meta|^fb$)' THEN 'META_ADS'
    WHEN lower(coalesce(v_medium, '')) = 'referral' THEN 'REFERRAL'
    WHEN v_referrer IS NOT NULL OR lower(coalesce(v_medium, '')) = 'organic' THEN 'ORGANIC'
    ELSE 'DIRECT' END::"LeadChannel");
  IF v_campaign IS NOT NULL THEN
    SELECT c."id" INTO v_campaign_id FROM "campaigns" c WHERE c."companyId" = v_co AND c."utmCampaign" = v_campaign;
  END IF;

  INSERT INTO "leads" ("id", "companyId", "cityId", "serviceId", "customerId", "name", "phone", "email", "message",
                       "channel", "campaignId", "gclid", "fbclid", "utmSource", "utmMedium", "utmCampaign", "utmTerm",
                       "utmContent", "landingPage", "referrer", "status", "intakeFingerprint", "createdAt", "updatedAt")
  VALUES (gen_random_uuid(), v_co, p_city, p_service, v_cust, v_name, btrim(p_phone), v_email, v_msg,
          v_channel, v_campaign_id, v_gclid, v_fbclid, v_source, v_medium, v_campaign, v_term,
          v_content, v_landing, v_referrer, 'NEW', p_fingerprint, p_now, p_now)
  RETURNING "id", "slaDueAt", "createdAt" INTO v_lead, v_sla, v_created;

  INSERT INTO "lead_events" ("id", "companyId", "cityId", "leadId", "kind", "at", "text", "actorId")
  VALUES (gen_random_uuid(), v_co, p_city, v_lead, 'STATUS', p_now, 'Lead received from the website form.', NULL);

  RETURN QUERY SELECT v_lead, v_co, p_city, v_cust, v_cust_created, true, v_sla, v_created;
END $$;
REVOKE ALL ON FUNCTION app_public_lead_intake(text, uuid, uuid, text, text, text, text, jsonb, "LeadChannel", text, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_public_lead_intake(text, uuid, uuid, text, text, text, text, jsonb, "LeadChannel", text, integer, timestamptz) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_public_lead_intake(text, uuid, uuid, text, text, text, text, jsonb, "LeadChannel", text, integer, timestamptz); */
