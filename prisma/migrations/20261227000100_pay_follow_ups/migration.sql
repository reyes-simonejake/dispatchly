-- Phase 4c follow-ups (handoff backend -> db 2026-12-26: SEC-75 to SEC-78). Functions and one trigger only; no table or data changes.
--
--   SEC-77  app_job_payouts(job): a job's subcontractors, their agreed amount and whether it is locked, choosing people by the role
--           recorded for the job (else the current role), exactly as app_job_payout_set does. Read only, no pay lock.
--   SEC-78  app_job_payout_set and the direct write: only an ADMIN sets an amount for someone who is now a manager (P7).
--   SEC-75  the application cannot change jobs."deletedAt" once a job was ever finished (the rule of jobs_pay_delete_guard).
--   SEC-76  CREW_CHANGED is raised only for STAFF and SUBCONTRACTOR.
--
-- DOWN is at the end.

-- ───── SEC-77 ─────
-- The gate of pay_gate without its lock. STABLE: the database refuses any write from inside it.
CREATE FUNCTION app_job_payouts(p_job uuid) RETURNS TABLE ("userId" uuid, "payoutMinor" integer, "locked" boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
#variable_conflict use_column
DECLARE cid uuid;
BEGIN
  SELECT j."cityId" INTO cid FROM "jobs" j WHERE j."id" = p_job AND j."companyId" = public.app_company_id() AND j."deletedAt" IS NULL;
  IF coalesce(public.app_role(), '') NOT IN ('ADMIN', 'CITY_MANAGER') OR public.app_user_id() IS NULL
     OR cid IS NULL OR NOT coalesce(public.app_city_ok(cid), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT a."userId", a."payoutMinor",
         EXISTS (SELECT 1 FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
                  WHERE l."jobId" = p_job AND l."userId" = a."userId" AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION') AND s."status" <> 'DRAFT')
    FROM "job_assignments" a JOIN "users" u ON u."id" = a."userId"
   WHERE a."jobId" = p_job AND a."companyId" = public.app_company_id()
     AND coalesce((SELECT x."role" FROM "job_pay_people" x WHERE x."jobId" = p_job AND x."userId" = a."userId"), u."role") = 'SUBCONTRACTOR'
   ORDER BY a."userId";
END $f$;
REVOKE ALL ON FUNCTION app_job_payouts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_job_payouts(uuid) TO dispatchly_app;

-- ───── SEC-78 (CREATE OR REPLACE keeps the grants) ─────
CREATE OR REPLACE FUNCTION app_job_payout_set(p_job uuid, p_user uuid, p_amount integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE cid uuid; aid uuid; rid uuid;
BEGIN
  SELECT j."cityId" INTO cid FROM "jobs" j WHERE j."id" = p_job AND j."companyId" = public.app_company_id() AND j."deletedAt" IS NULL;
  PERFORM public.pay_gate(cid);
  IF p_user = public.app_user_id() THEN RAISE EXCEPTION 'pay_statement_own: nobody sets their own amount' USING ERRCODE = 'PC008'; END IF;
  -- SEC-72: the person's booking lock BEFORE the row lock, the order a status change takes them in (jobs_sync_assignments)
  PERFORM pg_advisory_xact_lock(hashtextextended('job_assignments:' || p_user::text, 0));
  SELECT a."id" INTO aid FROM "job_assignments" a JOIN "users" u ON u."id" = a."userId"
   WHERE a."jobId" = p_job AND a."userId" = p_user AND a."companyId" = public.app_company_id()
     AND coalesce((SELECT x."role" FROM "job_pay_people" x WHERE x."jobId" = p_job AND x."userId" = p_user), u."role") = 'SUBCONTRACTOR'
   FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  -- SEC-78 (P7, as pay_statement_gate): a manager's pay is the ADMIN's to decide
  IF public.app_role() = 'CITY_MANAGER' AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = p_user AND u."role" = 'CITY_MANAGER') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_amount < 0 THEN RAISE EXCEPTION 'invalid payout amount' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF EXISTS (SELECT 1 FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
              WHERE l."jobId" = p_job AND l."userId" = p_user AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION') AND s."status" <> 'DRAFT') THEN
    RAISE EXCEPTION 'payout_locked: the amount is on an approved statement; add an adjustment instead' USING ERRCODE = 'PC010';
  END IF;
  UPDATE "job_assignments" SET "payoutMinor" = p_amount WHERE "id" = aid;   -- the trigger audits it
  -- keep the city's draft in step, so the missing-amount block clears at once
  SELECT r."id" INTO rid FROM "pay_runs" r WHERE r."cityId" = cid AND r."status" = 'DRAFT';
  IF FOUND THEN PERFORM public.pay_run_calculate(rid); END IF;
  RETURN jsonb_build_object('jobId', p_job, 'userId', p_user, 'payoutMinor', p_amount, 'payRunId', rid);
END $f$;

CREATE OR REPLACE FUNCTION job_assignments_payout_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE agreed bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."payoutMinor" IS NOT DISTINCT FROM OLD."payoutMinor" THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW."payoutMinor" IS NULL THEN RETURN NEW; END IF;
  -- anyone row-level security will refuse gets that refusal: no lock and no verdict about another city's pay
  IF public.app_role() IS NOT NULL AND NOT coalesce(public.app_is_manager() AND public.app_city_ok(NEW."cityId") AND NEW."companyId" = public.app_company_id(), false) THEN
    RETURN NEW;
  END IF;
  IF NEW."userId" = public.app_user_id() THEN RAISE EXCEPTION 'pay_statement_own: nobody sets their own amount' USING ERRCODE = 'PC008'; END IF;  -- SEC-70
  -- SEC-78: the same rule for a direct write
  IF public.app_role() = 'CITY_MANAGER' AND EXISTS (SELECT 1 FROM "users" u WHERE u."id" = NEW."userId" AND u."role" = 'CITY_MANAGER') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pay:' || NEW."cityId"::text, 0));
  -- what was approved: the net paid for this job, or, if that was taken back, the first amount approved
  SELECT coalesce(nullif(sum(l."amountMinor"), 0), (array_agg(l."amountMinor" ORDER BY s."approvedAt") FILTER (WHERE l."kind" = 'SUBCONTRACTOR_PAYOUT'))[1])
    INTO agreed
    FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
   WHERE l."jobId" = NEW."jobId" AND l."userId" = NEW."userId" AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION') AND s."status" <> 'DRAFT'
     -- only this company's and city's lines, so the refusal says nothing about anybody else's pay (SEC-66)
     AND l."companyId" = NEW."companyId" AND l."cityId" = NEW."cityId";
  IF agreed IS NOT NULL AND (TG_OP = 'UPDATE' OR NEW."payoutMinor" <> agreed) THEN
    RAISE EXCEPTION 'payout_locked: the amount is on an approved statement; add an adjustment instead' USING ERRCODE = 'PC010';
  END IF;
  IF public.app_user_id() IS NOT NULL THEN
    INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "before", "after")
    VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", public.app_user_id(), 'UPDATE', 'job_assignment', NEW."id"::text,
            CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('jobId', OLD."jobId", 'userId', OLD."userId", 'payoutMinor', OLD."payoutMinor") END,
            jsonb_build_object('jobId', NEW."jobId", 'userId', NEW."userId", 'payoutMinor', NEW."payoutMinor"));
  END IF;
  RETURN NEW;
END $$;

-- ───── SEC-75 ─────
CREATE OR REPLACE FUNCTION jobs_pay_delete_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.pay_is_app_session()
     -- SEC-75: also an UPDATE of "deletedAt", including the one that finishes the job
     AND (OLD."status" IN ('DONE', 'PAID') OR (TG_OP = 'UPDATE' AND NEW."status" IN ('DONE', 'PAID'))
          OR EXISTS (SELECT 1 FROM "job_pay_facts" f WHERE f."jobId" = OLD."id")
          OR EXISTS (SELECT 1 FROM "job_pay_cutover" c WHERE c."jobId" = OLD."id")
          OR EXISTS (SELECT 1 FROM "job_status_events" e WHERE e."jobId" = OLD."id" AND e."toStatus" IN ('DONE', 'PAID'))) THEN
    RAISE EXCEPTION 'job % was finished: it cannot be deleted', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER jobs_pay_softdelete_guard BEFORE UPDATE ON "jobs" FOR EACH ROW
  WHEN (OLD."deletedAt" IS DISTINCT FROM NEW."deletedAt") EXECUTE FUNCTION jobs_pay_delete_guard();

-- ───── SEC-76 ─────
CREATE OR REPLACE FUNCTION pay_run_calculate(p_run uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp SET jit = off AS $$
DECLARE run "pay_runs"%ROWTYPE; tz text; v_from timestamptz; v_before timestamptz; pend jsonb; sid uuid;
  max_computed constant integer := 900;  -- the API returns at most 1000 lines per statement; the rest goes on the next run
BEGIN
  SELECT * INTO run FROM "pay_runs" WHERE "id" = p_run;
  SELECT c."timezone" INTO tz FROM "cities" c WHERE c."id" = run."cityId";
  v_from := run."periodStart"::timestamp AT TIME ZONE tz;
  v_before := (run."periodEnd" + 1)::timestamp AT TIME ZONE tz;

  PERFORM public.pay_snapshot_earnings(run."companyId", run."cityId", v_before);
  SELECT coalesce(jsonb_agg(to_jsonb(p)), '[]') INTO pend FROM public.pay_pending_lines(run."companyId", run."cityId", v_before) p;

  DELETE FROM "pay_lines" l USING "pay_statements" s
   WHERE s."id" = l."statementId" AND s."payRunId" = run."id" AND s."status" = 'DRAFT' AND l."kind" <> 'ADJUSTMENT';

  INSERT INTO "pay_statements" ("id", "companyId", "cityId", "payRunId", "userId", "role")
  SELECT md5('pay_statement:' || run."id"::text || ':' || u."id"::text)::uuid, run."companyId", run."cityId", run."id", u."id", u."role"
    FROM "users" u WHERE u."id" IN (SELECT (e ->> 'user_id')::uuid FROM jsonb_array_elements(pend) e)
  ON CONFLICT ("payRunId", "userId") DO NOTHING;

  INSERT INTO "pay_lines" ("id", "companyId", "cityId", "statementId", "userId", "kind", "amountMinor", "jobId", "refundId", "earningId")
  SELECT md5('pay_line:' || s."id"::text || ':' || x.job_id::text)::uuid, run."companyId", run."cityId", s."id", s."userId", x.kind, x.amount, x.job_id, x.refund_id, x.earning_id
    FROM (SELECT p.*, row_number() OVER (PARTITION BY p.user_id ORDER BY p.completed_at, p.job_id) AS rn
            FROM jsonb_to_recordset(pend) AS p(user_id uuid, job_id uuid, kind "PayLineKind", amount integer, refund_id uuid, earning_id uuid, missing boolean, completed_at timestamptz)
           WHERE NOT p.missing) x
    JOIN "pay_statements" s ON s."payRunId" = run."id" AND s."userId" = x.user_id AND s."status" = 'DRAFT'
   WHERE x.rn <= max_computed;

  UPDATE "pay_statements" s SET "missingAmountCount" =
         (SELECT count(*) FROM jsonb_array_elements(pend) e WHERE (e ->> 'missing')::boolean AND (e ->> 'user_id')::uuid = s."userId")
   WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT';

  DELETE FROM "pay_statements" s WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT' AND s."missingAmountCount" = 0
     AND NOT EXISTS (SELECT 1 FROM "pay_lines" l WHERE l."statementId" = s."id");

  FOR sid IN SELECT s."id" FROM "pay_statements" s WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT' ORDER BY s."id" LOOP
    PERFORM public.pay_carry_sync(sid);
    PERFORM public.pay_totals_sync(sid);
  END LOOP;

  DELETE FROM "pay_run_warnings" WHERE "payRunId" = run."id";
  INSERT INTO "pay_run_warnings" ("id", "companyId", "cityId", "payRunId", "kind", "jobId", "userId")
  WITH period_jobs AS (
    SELECT j.job_id FROM public.pay_earned_jobs(run."companyId", run."cityId", v_before) j WHERE j.earned_at >= v_from
  ), w AS (
    SELECT 'PAYOUT_AMOUNT_MISSING'::"PayRunWarningKind" AS kind, (e ->> 'job_id')::uuid AS job_id, (e ->> 'user_id')::uuid AS user_id
      FROM jsonb_array_elements(pend) e WHERE (e ->> 'missing')::boolean
    UNION ALL
    SELECT 'NO_CREW', p.job_id, NULL FROM period_jobs p
     WHERE NOT public.pay_job_has_crew(p.job_id)
    UNION ALL
    SELECT 'NO_RULE', p.job_id, NULL FROM period_jobs p
     WHERE public.pay_job_has_crew(p.job_id) AND EXISTS (SELECT 1 FROM public.pay_job_earners(p.job_id) x
                    WHERE NOT EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = p.job_id AND e."role" = x.role))
    UNION ALL
    -- on the job now but not in its recorded crew (added after a reopen): not paid automatically. Listed from the period of the last
    -- finish on, until an approved run has shown it.
    SELECT 'CREW_CHANGED', f."jobId", a."userId"
      FROM "job_pay_facts" f
      JOIN "jobs" j ON j."id" = f."jobId" AND j."status" IN ('DONE', 'PAID') AND j."deletedAt" IS NULL
      JOIN "job_assignments" a ON a."jobId" = f."jobId"
     WHERE f."companyId" = run."companyId" AND f."cityId" = run."cityId"
       -- SEC-76: only crew who are paid for a job. Their role as recorded for it, else their current one.
       AND coalesce((SELECT x."role" FROM "job_pay_people" x WHERE x."jobId" = f."jobId" AND x."userId" = a."userId"),
                    (SELECT u."role" FROM "users" u WHERE u."id" = a."userId")) IN ('STAFF', 'SUBCONTRACTOR')
       AND NOT EXISTS (SELECT 1 FROM "job_pay_people" x WHERE x."jobId" = f."jobId" AND x."userId" = a."userId" AND x."onCrew")
       AND (SELECT max(s."at") FROM "job_status_events" s WHERE s."jobId" = f."jobId" AND s."toStatus" = 'DONE') < v_before
       AND NOT EXISTS (SELECT 1 FROM "pay_run_warnings" o JOIN "pay_runs" r ON r."id" = o."payRunId" AND r."status" <> 'DRAFT' AND r."id" <> run."id"
                        WHERE o."jobId" = f."jobId" AND o."userId" = a."userId" AND o."kind" = 'CREW_CHANGED')
  )
  SELECT md5('pay_warning:' || run."id"::text || ':' || w.kind::text || ':' || w.job_id::text || ':' || coalesce(w.user_id::text, ''))::uuid,
         run."companyId", run."cityId", run."id", w.kind, w.job_id, w.user_id
    FROM w ORDER BY w.kind DESC, w.job_id LIMIT 500;

  UPDATE "pay_runs" SET "calculatedAt" = now() WHERE "id" = run."id";
  PERFORM public.pay_run_status_sync(run."id");
END $$;

/* DOWN (manual): the four functions as 20261226000100 made them.
DROP TRIGGER jobs_pay_softdelete_guard ON "jobs";
DROP FUNCTION app_job_payouts(uuid);
CREATE OR REPLACE FUNCTION app_job_payout_set(p_job uuid, p_user uuid, p_amount integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE cid uuid; aid uuid; rid uuid;
BEGIN
  SELECT j."cityId" INTO cid FROM "jobs" j WHERE j."id" = p_job AND j."companyId" = public.app_company_id() AND j."deletedAt" IS NULL;
  PERFORM public.pay_gate(cid);
  IF p_user = public.app_user_id() THEN RAISE EXCEPTION 'pay_statement_own: nobody sets their own amount' USING ERRCODE = 'PC008'; END IF;
  -- SEC-72: the person's booking lock BEFORE the row lock, the order a status change takes them in (jobs_sync_assignments)
  PERFORM pg_advisory_xact_lock(hashtextextended('job_assignments:' || p_user::text, 0));
  SELECT a."id" INTO aid FROM "job_assignments" a JOIN "users" u ON u."id" = a."userId"
   WHERE a."jobId" = p_job AND a."userId" = p_user AND a."companyId" = public.app_company_id()
     AND coalesce((SELECT x."role" FROM "job_pay_people" x WHERE x."jobId" = p_job AND x."userId" = p_user), u."role") = 'SUBCONTRACTOR'
   FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_amount < 0 THEN RAISE EXCEPTION 'invalid payout amount' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF EXISTS (SELECT 1 FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
              WHERE l."jobId" = p_job AND l."userId" = p_user AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION') AND s."status" <> 'DRAFT') THEN
    RAISE EXCEPTION 'payout_locked: the amount is on an approved statement; add an adjustment instead' USING ERRCODE = 'PC010';
  END IF;
  UPDATE "job_assignments" SET "payoutMinor" = p_amount WHERE "id" = aid;   -- the trigger audits it
  -- keep the city's draft in step, so the missing-amount block clears at once
  SELECT r."id" INTO rid FROM "pay_runs" r WHERE r."cityId" = cid AND r."status" = 'DRAFT';
  IF FOUND THEN PERFORM public.pay_run_calculate(rid); END IF;
  RETURN jsonb_build_object('jobId', p_job, 'userId', p_user, 'payoutMinor', p_amount, 'payRunId', rid);
END $f$;
CREATE OR REPLACE FUNCTION job_assignments_payout_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE agreed bigint;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."payoutMinor" IS NOT DISTINCT FROM OLD."payoutMinor" THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND NEW."payoutMinor" IS NULL THEN RETURN NEW; END IF;
  -- anyone row-level security will refuse gets that refusal: no lock and no verdict about another city's pay
  IF public.app_role() IS NOT NULL AND NOT coalesce(public.app_is_manager() AND public.app_city_ok(NEW."cityId") AND NEW."companyId" = public.app_company_id(), false) THEN
    RETURN NEW;
  END IF;
  IF NEW."userId" = public.app_user_id() THEN RAISE EXCEPTION 'pay_statement_own: nobody sets their own amount' USING ERRCODE = 'PC008'; END IF;  -- SEC-70
  PERFORM pg_advisory_xact_lock(hashtextextended('pay:' || NEW."cityId"::text, 0));
  -- what was approved: the net paid for this job, or, if that was taken back, the first amount approved
  SELECT coalesce(nullif(sum(l."amountMinor"), 0), (array_agg(l."amountMinor" ORDER BY s."approvedAt") FILTER (WHERE l."kind" = 'SUBCONTRACTOR_PAYOUT'))[1])
    INTO agreed
    FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
   WHERE l."jobId" = NEW."jobId" AND l."userId" = NEW."userId" AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION') AND s."status" <> 'DRAFT'
     -- only this company's and city's lines, so the refusal says nothing about anybody else's pay (SEC-66)
     AND l."companyId" = NEW."companyId" AND l."cityId" = NEW."cityId";
  IF agreed IS NOT NULL AND (TG_OP = 'UPDATE' OR NEW."payoutMinor" <> agreed) THEN
    RAISE EXCEPTION 'payout_locked: the amount is on an approved statement; add an adjustment instead' USING ERRCODE = 'PC010';
  END IF;
  IF public.app_user_id() IS NOT NULL THEN
    INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "before", "after")
    VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", public.app_user_id(), 'UPDATE', 'job_assignment', NEW."id"::text,
            CASE WHEN TG_OP = 'UPDATE' THEN jsonb_build_object('jobId', OLD."jobId", 'userId', OLD."userId", 'payoutMinor', OLD."payoutMinor") END,
            jsonb_build_object('jobId', NEW."jobId", 'userId', NEW."userId", 'payoutMinor', NEW."payoutMinor"));
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION jobs_pay_delete_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.pay_is_app_session()
     AND (OLD."status" IN ('DONE', 'PAID')
          OR EXISTS (SELECT 1 FROM "job_pay_facts" f WHERE f."jobId" = OLD."id")
          OR EXISTS (SELECT 1 FROM "job_pay_cutover" c WHERE c."jobId" = OLD."id")
          OR EXISTS (SELECT 1 FROM "job_status_events" e WHERE e."jobId" = OLD."id" AND e."toStatus" IN ('DONE', 'PAID'))) THEN
    RAISE EXCEPTION 'job % was finished: it cannot be deleted', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END $$;
CREATE OR REPLACE FUNCTION pay_run_calculate(p_run uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp SET jit = off AS $$
DECLARE run "pay_runs"%ROWTYPE; tz text; v_from timestamptz; v_before timestamptz; pend jsonb; sid uuid;
  max_computed constant integer := 900;  -- the API returns at most 1000 lines per statement; the rest goes on the next run
BEGIN
  SELECT * INTO run FROM "pay_runs" WHERE "id" = p_run;
  SELECT c."timezone" INTO tz FROM "cities" c WHERE c."id" = run."cityId";
  v_from := run."periodStart"::timestamp AT TIME ZONE tz;
  v_before := (run."periodEnd" + 1)::timestamp AT TIME ZONE tz;

  PERFORM public.pay_snapshot_earnings(run."companyId", run."cityId", v_before);
  SELECT coalesce(jsonb_agg(to_jsonb(p)), '[]') INTO pend FROM public.pay_pending_lines(run."companyId", run."cityId", v_before) p;

  DELETE FROM "pay_lines" l USING "pay_statements" s
   WHERE s."id" = l."statementId" AND s."payRunId" = run."id" AND s."status" = 'DRAFT' AND l."kind" <> 'ADJUSTMENT';

  INSERT INTO "pay_statements" ("id", "companyId", "cityId", "payRunId", "userId", "role")
  SELECT md5('pay_statement:' || run."id"::text || ':' || u."id"::text)::uuid, run."companyId", run."cityId", run."id", u."id", u."role"
    FROM "users" u WHERE u."id" IN (SELECT (e ->> 'user_id')::uuid FROM jsonb_array_elements(pend) e)
  ON CONFLICT ("payRunId", "userId") DO NOTHING;

  INSERT INTO "pay_lines" ("id", "companyId", "cityId", "statementId", "userId", "kind", "amountMinor", "jobId", "refundId", "earningId")
  SELECT md5('pay_line:' || s."id"::text || ':' || x.job_id::text)::uuid, run."companyId", run."cityId", s."id", s."userId", x.kind, x.amount, x.job_id, x.refund_id, x.earning_id
    FROM (SELECT p.*, row_number() OVER (PARTITION BY p.user_id ORDER BY p.completed_at, p.job_id) AS rn
            FROM jsonb_to_recordset(pend) AS p(user_id uuid, job_id uuid, kind "PayLineKind", amount integer, refund_id uuid, earning_id uuid, missing boolean, completed_at timestamptz)
           WHERE NOT p.missing) x
    JOIN "pay_statements" s ON s."payRunId" = run."id" AND s."userId" = x.user_id AND s."status" = 'DRAFT'
   WHERE x.rn <= max_computed;

  UPDATE "pay_statements" s SET "missingAmountCount" =
         (SELECT count(*) FROM jsonb_array_elements(pend) e WHERE (e ->> 'missing')::boolean AND (e ->> 'user_id')::uuid = s."userId")
   WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT';

  DELETE FROM "pay_statements" s WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT' AND s."missingAmountCount" = 0
     AND NOT EXISTS (SELECT 1 FROM "pay_lines" l WHERE l."statementId" = s."id");

  FOR sid IN SELECT s."id" FROM "pay_statements" s WHERE s."payRunId" = run."id" AND s."status" = 'DRAFT' ORDER BY s."id" LOOP
    PERFORM public.pay_carry_sync(sid);
    PERFORM public.pay_totals_sync(sid);
  END LOOP;

  DELETE FROM "pay_run_warnings" WHERE "payRunId" = run."id";
  INSERT INTO "pay_run_warnings" ("id", "companyId", "cityId", "payRunId", "kind", "jobId", "userId")
  WITH period_jobs AS (
    SELECT j.job_id FROM public.pay_earned_jobs(run."companyId", run."cityId", v_before) j WHERE j.earned_at >= v_from
  ), w AS (
    SELECT 'PAYOUT_AMOUNT_MISSING'::"PayRunWarningKind" AS kind, (e ->> 'job_id')::uuid AS job_id, (e ->> 'user_id')::uuid AS user_id
      FROM jsonb_array_elements(pend) e WHERE (e ->> 'missing')::boolean
    UNION ALL
    SELECT 'NO_CREW', p.job_id, NULL FROM period_jobs p
     WHERE NOT public.pay_job_has_crew(p.job_id)
    UNION ALL
    SELECT 'NO_RULE', p.job_id, NULL FROM period_jobs p
     WHERE public.pay_job_has_crew(p.job_id) AND EXISTS (SELECT 1 FROM public.pay_job_earners(p.job_id) x
                    WHERE NOT EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = p.job_id AND e."role" = x.role))
    UNION ALL
    -- on the job now but not in its recorded crew (added after a reopen): not paid automatically. Listed from the period of the last
    -- finish on, until an approved run has shown it.
    SELECT 'CREW_CHANGED', f."jobId", a."userId"
      FROM "job_pay_facts" f
      JOIN "jobs" j ON j."id" = f."jobId" AND j."status" IN ('DONE', 'PAID') AND j."deletedAt" IS NULL
      JOIN "job_assignments" a ON a."jobId" = f."jobId"
     WHERE f."companyId" = run."companyId" AND f."cityId" = run."cityId"
       AND NOT EXISTS (SELECT 1 FROM "job_pay_people" x WHERE x."jobId" = f."jobId" AND x."userId" = a."userId" AND x."onCrew")
       AND (SELECT max(s."at") FROM "job_status_events" s WHERE s."jobId" = f."jobId" AND s."toStatus" = 'DONE') < v_before
       AND NOT EXISTS (SELECT 1 FROM "pay_run_warnings" o JOIN "pay_runs" r ON r."id" = o."payRunId" AND r."status" <> 'DRAFT' AND r."id" <> run."id"
                        WHERE o."jobId" = f."jobId" AND o."userId" = a."userId" AND o."kind" = 'CREW_CHANGED')
  )
  SELECT md5('pay_warning:' || run."id"::text || ':' || w.kind::text || ':' || w.job_id::text || ':' || coalesce(w.user_id::text, ''))::uuid,
         run."companyId", run."cityId", run."id", w.kind, w.job_id, w.user_id
    FROM w ORDER BY w.kind DESC, w.job_id LIMIT 500;

  UPDATE "pay_runs" SET "calculatedAt" = now() WHERE "id" = run."id";
  PERFORM public.pay_run_status_sync(run."id");
END $$; */
