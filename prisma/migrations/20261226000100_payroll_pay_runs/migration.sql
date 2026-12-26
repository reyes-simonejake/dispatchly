-- Phase 4c: commission and pay runs (handoff backend -> db 2026-12-26; design docs/PAYROLL.md; reference calculator
-- packages/shared/src/payroll.ts, which the SQL below must agree with to the centavo).
--
-- EXPAND ONLY. No existing table loses a column or a row, and no payment or invoice behaviour changes. Triggers added to existing tables:
-- commission_rules (no endpoint writes rules yet), job_assignments (payout lock; crew frozen on a finished job) and jobs (pay facts
-- captured on DONE; finish time and service frozen afterwards). None of these refuses anything the API does today.
--
-- PAY FACTS (SEC-64, SEC-65): what a job pays on is recorded when it becomes DONE, never read from live rows later: the FIRST time it was
-- ever DONE (chooses the rule), its service, the crew with role, lead flag and standard rate, and the city's active managers.
-- CUT-OVER: jobs already finished when this runs get no facts and are never paid by this system.
--
-- WHAT THIS DOES
--   enums    PayStatus, PayLineKind, PayRunWarningKind.
--   commission_rules  + usedAt. Guard: tiers valid, no overlap per (service, role) with NULL as a value, a rule that is used or already in
--            force changes only at its end, a used rule is never deleted, the app role cannot start or end one in the past, and every
--            change by a signed-in user is audited. The role CHECK is NOT VALID: an older database may hold a SUBCONTRACTOR rule, which
--            is left as it is (nothing ever matches it) and can be deleted by an ADMIN while unused.
--   tables   commission_earnings (snapshot), pay_runs, pay_statements, pay_lines, pay_run_warnings, pay_adjustment_keys.
--            The app role has SELECT only (none at all on pay_adjustment_keys). Only the functions below write.
--   functions (SECURITY DEFINER, search_path = public, pg_temp, EXECUTE for dispatchly_app only):
--            app_pay_run_build, app_pay_adjustment_add, app_pay_adjustment_remove, app_pay_statement_approve,
--            app_pay_statement_mark_paid, app_job_payout_set, app_my_pay_statements.
--            Internal helpers (pay_*): no grant.
--
-- LOCKS: one transaction-scoped advisory lock per city ('pay:<cityId>') taken first by every function, so builds, approvals, adjustments
-- and payout changes of one city run one after the other. A refund never takes it: it is picked up by the next calculation.
--
-- ERRORS (SQLSTATE: message starts with the problem code of packages/shared Phase4cProblemCode):
--   PC001 commission_rule_backdated    PC002 commission_rule_overlap    PC003 commission_rule_locked
--   PC004 pay_run_draft_exists: <payRunId>    PC005 pay_period_invalid    PC006 pay_run_changed: net is now <n>
--   PC007 pay_statement_invalid_transition    PC008 pay_statement_own    PC009 payout_amount_missing    PC010 payout_locked
--   42501 'not allowed' (role, company, city, or no such row: they are not told apart)
--   22023 'idempotency key reused' | 'invalid <what>'

-- ───── 1. enums ─────
CREATE TYPE "PayStatus" AS ENUM ('DRAFT', 'APPROVED', 'PAID');
CREATE TYPE "PayLineKind" AS ENUM ('COMMISSION', 'REFUND_DEDUCTION', 'SUBCONTRACTOR_PAYOUT', 'CORRECTION', 'ADJUSTMENT', 'BROUGHT_FORWARD');
CREATE TYPE "PayRunWarningKind" AS ENUM ('NO_CREW', 'NO_RULE', 'PAYOUT_AMOUNT_MISSING', 'CREW_CHANGED');

-- ───── 2. commission_rules ─────
ALTER TABLE "commission_rules" ADD COLUMN "usedAt" TIMESTAMPTZ(3);
ALTER TABLE "commission_rules" ADD CONSTRAINT commission_rules_role CHECK ("role" IS NULL OR "role" IN ('STAFF', 'CITY_MANAGER')) NOT VALID;
CREATE UNIQUE INDEX "commission_rules_id_companyId_key" ON "commission_rules"("id", "companyId");

-- Tiers start at 0, touch each other, only the last is open, at most 10, whole numbers, rate 0..10000.
CREATE FUNCTION pay_tiers_valid(p_tiers jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE t jsonb; i integer := 0; n integer; prev numeric := 0; f numeric; u numeric; r numeric;
BEGIN
  IF p_tiers IS NULL OR jsonb_typeof(p_tiers) <> 'array' THEN RETURN false; END IF;
  n := jsonb_array_length(p_tiers);
  IF n NOT BETWEEN 1 AND 10 THEN RETURN false; END IF;
  FOR t IN SELECT e.value FROM jsonb_array_elements(p_tiers) WITH ORDINALITY e(value, o) ORDER BY e.o LOOP
    i := i + 1;
    IF jsonb_typeof(t) <> 'object' OR jsonb_typeof(t -> 'fromMinor') IS DISTINCT FROM 'number' OR jsonb_typeof(t -> 'rateBps') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
    f := (t ->> 'fromMinor')::numeric; r := (t ->> 'rateBps')::numeric;
    IF f <> prev OR r <> trunc(r) OR r < 0 OR r > 10000 THEN RETURN false; END IF;
    IF i = n THEN RETURN coalesce(jsonb_typeof(t -> 'toMinor') = 'null', false); END IF;
    IF jsonb_typeof(t -> 'toMinor') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
    u := (t ->> 'toMinor')::numeric;
    IF u <> trunc(u) OR u <= f OR u > 2147483647 THEN RETURN false; END IF;
    prev := u;
  END LOOP;
  RETURN false;
END $$;

CREATE FUNCTION commission_rules_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE is_app boolean := current_user IN ('dispatchly_app', 'dispatchly_api'); slack constant interval := interval '5 minutes';
  -- "in force" also covers a start that the column's millisecond rounding put a fraction after now()
  started timestamptz := now() + interval '1 second';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."usedAt" IS NOT NULL OR (is_app AND OLD."effectiveFrom" <= started) THEN
      RAISE EXCEPTION 'commission_rule_locked: a rule that is used or in force is ended, not deleted' USING ERRCODE = 'PC003';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF is_app THEN
      IF NEW."usedAt" IS NOT NULL THEN RAISE EXCEPTION 'commission_rule_locked: usedAt is set by the database' USING ERRCODE = 'PC003'; END IF;
      IF NEW."effectiveFrom" < now() - slack OR NEW."effectiveTo" < now() - slack THEN
        RAISE EXCEPTION 'commission_rule_backdated: a rule cannot start or end in the past' USING ERRCODE = 'PC001';
      END IF;
      -- "now" sent by a client arrives a moment late: it means now, never earlier
      NEW."effectiveFrom" := greatest(NEW."effectiveFrom", now()::timestamptz(3));
      IF NEW."effectiveTo" IS NOT NULL THEN NEW."effectiveTo" := greatest(NEW."effectiveTo", now()::timestamptz(3)); END IF;
    END IF;
  ELSE
    IF (NEW."id", NEW."companyId", NEW."serviceId", NEW."role", NEW."kind", NEW."rateBps", NEW."flatMinor", NEW."tiers", NEW."effectiveFrom")
       IS DISTINCT FROM (OLD."id", OLD."companyId", OLD."serviceId", OLD."role", OLD."kind", OLD."rateBps", OLD."flatMinor", OLD."tiers", OLD."effectiveFrom")
       AND (OLD."usedAt" IS NOT NULL OR (is_app AND OLD."effectiveFrom" <= started)) THEN
      RAISE EXCEPTION 'commission_rule_locked: only the end of a rule that is used or in force can change' USING ERRCODE = 'PC003';
    END IF;
    IF NEW."usedAt" IS DISTINCT FROM OLD."usedAt" AND (is_app OR OLD."usedAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'commission_rule_locked: usedAt is set by the database, once' USING ERRCODE = 'PC003';
    END IF;
    IF is_app AND NEW."effectiveTo" IS DISTINCT FROM OLD."effectiveTo" THEN
      IF OLD."effectiveTo" <= now() THEN RAISE EXCEPTION 'commission_rule_locked: the rule has already ended' USING ERRCODE = 'PC003'; END IF;
      IF NEW."effectiveTo" < now() - slack THEN RAISE EXCEPTION 'commission_rule_backdated: a rule cannot start or end in the past' USING ERRCODE = 'PC001'; END IF;
      IF NEW."effectiveTo" IS NOT NULL THEN NEW."effectiveTo" := greatest(NEW."effectiveTo", now()::timestamptz(3)); END IF;
    END IF;
    IF is_app AND NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom" THEN
      IF NEW."effectiveFrom" < now() - slack THEN RAISE EXCEPTION 'commission_rule_backdated: a rule cannot start or end in the past' USING ERRCODE = 'PC001'; END IF;
      NEW."effectiveFrom" := greatest(NEW."effectiveFrom", now()::timestamptz(3));
    END IF;
    IF (NEW."kind", NEW."tiers", NEW."serviceId", NEW."role", NEW."effectiveFrom", NEW."effectiveTo")
       IS NOT DISTINCT FROM (OLD."kind", OLD."tiers", OLD."serviceId", OLD."role", OLD."effectiveFrom", OLD."effectiveTo") THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NEW."kind" = 'TIERED' AND NOT public.pay_tiers_valid(NEW."tiers") THEN
    RAISE EXCEPTION 'invalid commission tiers: they start at 0, touch each other and only the last is open' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('commission_rules:' || NEW."companyId"::text, 0));
  IF EXISTS (SELECT 1 FROM "commission_rules" r
              WHERE r."companyId" = NEW."companyId" AND r."id" <> NEW."id"
                AND r."serviceId" IS NOT DISTINCT FROM NEW."serviceId" AND r."role" IS NOT DISTINCT FROM NEW."role"
                AND r."effectiveFrom" < coalesce(NEW."effectiveTo", 'infinity') AND NEW."effectiveFrom" < coalesce(r."effectiveTo", 'infinity')) THEN
    RAISE EXCEPTION 'commission_rule_overlap: another rule for the same service and role is in force in that time' USING ERRCODE = 'PC002';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER commission_rules_guard BEFORE INSERT OR UPDATE OR DELETE ON "commission_rules" FOR EACH ROW EXECUTE FUNCTION commission_rules_guard();

CREATE FUNCTION commission_rules_audit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r "commission_rules"%ROWTYPE;
BEGIN
  IF public.app_user_id() IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'usedAt') = (to_jsonb(OLD) - 'usedAt') THEN RETURN NULL; END IF;
  INSERT INTO "audit_logs" ("id", "companyId", "actorId", "action", "entity", "entityId", "before", "after")
  VALUES (gen_random_uuid(), r."companyId", public.app_user_id(),
          (CASE TG_OP WHEN 'INSERT' THEN 'CREATE' WHEN 'UPDATE' THEN 'UPDATE' ELSE 'DELETE' END)::"AuditAction", 'commission_rule', r."id"::text,
          CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END, CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END);
  RETURN NULL;
END $$;
CREATE TRIGGER commission_rules_audit AFTER INSERT OR UPDATE OR DELETE ON "commission_rules" FOR EACH ROW EXECUTE FUNCTION commission_rules_audit();

-- ───── 3. tables ─────
CREATE TABLE "commission_earnings" (
  "id"                 UUID NOT NULL,
  "companyId"          UUID NOT NULL,
  "cityId"             UUID NOT NULL,
  "jobId"              UUID NOT NULL,
  "userId"             UUID NOT NULL,
  "ruleId"             UUID NOT NULL,
  "role"               "Role" NOT NULL,
  "baseMinor"          INTEGER NOT NULL,
  "jobCommissionMinor" INTEGER NOT NULL,
  "shareMinor"         INTEGER NOT NULL,
  "sharedBy"           INTEGER NOT NULL,
  "earnedAt"           TIMESTAMPTZ(3) NOT NULL,
  "createdAt"          TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "commission_earnings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT commission_earnings_role CHECK ("role" IN ('STAFF', 'CITY_MANAGER')),
  CONSTRAINT commission_earnings_amounts CHECK ("baseMinor" >= 0 AND "jobCommissionMinor" >= 0 AND "shareMinor" >= 0 AND "shareMinor" <= "jobCommissionMinor" AND "sharedBy" >= 1),
  CONSTRAINT "commission_earnings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commission_earnings_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commission_earnings_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commission_earnings_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "commission_earnings_ruleId_companyId_fkey" FOREIGN KEY ("ruleId", "companyId") REFERENCES "commission_rules"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "commission_earnings_jobId_userId_key" ON "commission_earnings"("jobId", "userId");
CREATE UNIQUE INDEX "commission_earnings_id_companyId_cityId_key" ON "commission_earnings"("id", "companyId", "cityId");
CREATE INDEX "commission_earnings_companyId_cityId_earnedAt_idx" ON "commission_earnings"("companyId", "cityId", "earnedAt");
CREATE INDEX "commission_earnings_ruleId_idx" ON "commission_earnings"("ruleId");

CREATE TABLE "pay_runs" (
  "id"           UUID NOT NULL,
  "companyId"    UUID NOT NULL,
  "cityId"       UUID NOT NULL,
  "currency"     CHAR(3) NOT NULL DEFAULT 'PHP',
  "periodStart"  DATE NOT NULL,
  "periodEnd"    DATE NOT NULL,
  "status"       "PayStatus" NOT NULL DEFAULT 'DRAFT',
  "calculatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "createdById"  UUID NOT NULL,
  "createdAt"    TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "pay_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pay_runs_currency_php CHECK ("currency" = 'PHP'),
  CONSTRAINT pay_runs_half_month CHECK (
    (extract(day FROM "periodStart") = 1 AND "periodEnd" = "periodStart" + 14)
    OR (extract(day FROM "periodStart") = 16 AND extract(day FROM "periodEnd" + 1) = 1 AND "periodEnd" - "periodStart" BETWEEN 12 AND 15)),
  CONSTRAINT "pay_runs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_runs_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_runs_createdById_companyId_fkey" FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "pay_runs_cityId_periodStart_key" ON "pay_runs"("cityId", "periodStart");
CREATE UNIQUE INDEX "pay_runs_one_draft_per_city" ON "pay_runs"("cityId") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "pay_runs_id_companyId_cityId_key" ON "pay_runs"("id", "companyId", "cityId");
CREATE INDEX "pay_runs_companyId_cityId_periodStart_idx" ON "pay_runs"("companyId", "cityId", "periodStart" DESC);

CREATE TABLE "pay_statements" (
  "id"                 UUID NOT NULL,
  "companyId"          UUID NOT NULL,
  "cityId"             UUID NOT NULL,
  "payRunId"           UUID NOT NULL,
  "userId"             UUID NOT NULL,
  "role"               "Role" NOT NULL,
  "status"             "PayStatus" NOT NULL DEFAULT 'DRAFT',
  "number"             TEXT,
  "netMinor"           INTEGER NOT NULL DEFAULT 0,
  "payoutMinor"        INTEGER NOT NULL DEFAULT 0,
  "missingAmountCount" INTEGER NOT NULL DEFAULT 0,
  "approvedAt"         TIMESTAMPTZ(3),
  "approvedById"       UUID,
  "paidAt"             TIMESTAMPTZ(3),
  "paidById"           UUID,
  "createdAt"          TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "pay_statements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pay_statements_payout CHECK ("payoutMinor" = greatest("netMinor", 0) AND "missingAmountCount" >= 0),
  CONSTRAINT pay_statements_number_shape CHECK ("number" IS NULL OR "number" ~ '^PS-[0-9]{6,}$'),
  CONSTRAINT pay_statements_approved_shape CHECK (
    ("status" = 'DRAFT') = ("number" IS NULL) AND ("status" = 'DRAFT') = ("approvedAt" IS NULL) AND ("status" = 'DRAFT') = ("approvedById" IS NULL)),
  CONSTRAINT pay_statements_paid_shape CHECK (("status" = 'PAID') = ("paidAt" IS NOT NULL) AND ("status" = 'PAID') = ("paidById" IS NOT NULL)),
  CONSTRAINT pay_statements_not_own CHECK ("approvedById" IS DISTINCT FROM "userId" AND "paidById" IS DISTINCT FROM "userId"),
  CONSTRAINT "pay_statements_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_statements_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_statements_payRunId_companyId_cityId_fkey" FOREIGN KEY ("payRunId", "companyId", "cityId") REFERENCES "pay_runs"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_statements_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_statements_approvedById_companyId_fkey" FOREIGN KEY ("approvedById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_statements_paidById_companyId_fkey" FOREIGN KEY ("paidById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "pay_statements_payRunId_userId_key" ON "pay_statements"("payRunId", "userId");
CREATE UNIQUE INDEX "pay_statements_companyId_number_key" ON "pay_statements"("companyId", "number");
CREATE UNIQUE INDEX "pay_statements_id_companyId_cityId_userId_key" ON "pay_statements"("id", "companyId", "cityId", "userId");
CREATE INDEX "pay_statements_companyId_userId_cityId_approvedAt_idx" ON "pay_statements"("companyId", "userId", "cityId", "approvedAt" DESC);
CREATE INDEX "pay_statements_companyId_cityId_status_idx" ON "pay_statements"("companyId", "cityId", "status");

CREATE TABLE "pay_lines" (
  "id"                     UUID NOT NULL,
  "companyId"              UUID NOT NULL,
  "cityId"                 UUID NOT NULL,
  "statementId"            UUID NOT NULL,
  "userId"                 UUID NOT NULL,
  "kind"                   "PayLineKind" NOT NULL,
  "amountMinor"            INTEGER NOT NULL,
  "jobId"                  UUID,
  "refundId"               UUID,
  "earningId"              UUID,
  "broughtFromStatementId" UUID,
  "reason"                 TEXT,
  "createdById"            UUID,
  "createdAt"              TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "pay_lines_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pay_lines_shape CHECK (
    "amountMinor" <> 0
    AND ("kind" IN ('ADJUSTMENT', 'BROUGHT_FORWARD')) = ("jobId" IS NULL)
    AND ("kind" IN ('COMMISSION', 'REFUND_DEDUCTION')) = ("earningId" IS NOT NULL)
    AND ("kind" = 'BROUGHT_FORWARD') = ("broughtFromStatementId" IS NOT NULL)
    AND ("kind" = 'ADJUSTMENT') = ("reason" IS NOT NULL)
    AND ("kind" = 'ADJUSTMENT') = ("createdById" IS NOT NULL)
    AND ("refundId" IS NULL OR "kind" = 'REFUND_DEDUCTION')
    AND ("kind" <> 'COMMISSION' OR "amountMinor" > 0)
    AND ("kind" <> 'SUBCONTRACTOR_PAYOUT' OR "amountMinor" > 0)
    AND ("kind" <> 'REFUND_DEDUCTION' OR "amountMinor" < 0)
    AND ("kind" <> 'BROUGHT_FORWARD' OR "amountMinor" < 0)),
  CONSTRAINT pay_lines_reason_shape CHECK ("reason" IS NULL OR (char_length(btrim("reason")) >= 3 AND char_length("reason") <= 500 AND "reason" !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]')),
  CONSTRAINT "pay_lines_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_statement_fkey" FOREIGN KEY ("statementId", "companyId", "cityId", "userId") REFERENCES "pay_statements"("id", "companyId", "cityId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_refundId_companyId_cityId_fkey" FOREIGN KEY ("refundId", "companyId", "cityId") REFERENCES "refunds"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_earningId_companyId_cityId_fkey" FOREIGN KEY ("earningId", "companyId", "cityId") REFERENCES "commission_earnings"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_broughtFrom_fkey" FOREIGN KEY ("broughtFromStatementId", "companyId", "cityId", "userId") REFERENCES "pay_statements"("id", "companyId", "cityId", "userId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_lines_createdById_companyId_fkey" FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "pay_lines_statementId_idx" ON "pay_lines"("statementId");
CREATE INDEX "pay_lines_jobId_userId_idx" ON "pay_lines"("jobId", "userId");
CREATE INDEX "pay_lines_companyId_cityId_idx" ON "pay_lines"("companyId", "cityId") WHERE "jobId" IS NOT NULL;
CREATE UNIQUE INDEX "pay_lines_one_per_job" ON "pay_lines"("statementId", "jobId") WHERE "jobId" IS NOT NULL;
CREATE UNIQUE INDEX "pay_lines_broughtFromStatementId_key" ON "pay_lines"("broughtFromStatementId");

CREATE TABLE "pay_run_warnings" (
  "id"        UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "cityId"    UUID NOT NULL,
  "payRunId"  UUID NOT NULL,
  "kind"      "PayRunWarningKind" NOT NULL,
  "jobId"     UUID NOT NULL,
  "userId"    UUID,
  CONSTRAINT "pay_run_warnings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT pay_run_warnings_user CHECK (("kind" IN ('PAYOUT_AMOUNT_MISSING', 'CREW_CHANGED')) = ("userId" IS NOT NULL)),
  CONSTRAINT "pay_run_warnings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_run_warnings_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "pay_run_warnings_payRunId_companyId_cityId_fkey" FOREIGN KEY ("payRunId", "companyId", "cityId") REFERENCES "pay_runs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "pay_run_warnings_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "pay_run_warnings_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "pay_run_warnings_payRunId_idx" ON "pay_run_warnings"("payRunId");
CREATE INDEX "pay_run_warnings_jobId_userId_idx" ON "pay_run_warnings"("jobId", "userId");

-- A used Idempotency-Key stays used even when its adjustment is removed again.
CREATE TABLE "pay_adjustment_keys" (
  "companyId"   UUID NOT NULL,
  "createdById" UUID NOT NULL,
  "key"         TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "statementId" UUID NOT NULL,
  "lineId"      UUID NOT NULL,
  "createdAt"   TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "pay_adjustment_keys_pkey" PRIMARY KEY ("companyId", "createdById", "key"),
  CONSTRAINT pay_adjustment_keys_shape CHECK (char_length("key") BETWEEN 8 AND 255 AND "key" ~ '^[A-Za-z0-9_:.-]+$' AND "requestHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "pay_adjustment_keys_createdById_companyId_fkey" FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- ───── 4. guards: what is approved is frozen, for every role ─────
CREATE TRIGGER commission_earnings_no_delete BEFORE DELETE ON "commission_earnings" FOR EACH ROW EXECUTE FUNCTION legal_record_no_delete();
CREATE FUNCTION commission_earnings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'commission earning % is a snapshot and never changes', OLD."id" USING ERRCODE = 'check_violation';
END $$;
CREATE TRIGGER commission_earnings_guard BEFORE UPDATE ON "commission_earnings" FOR EACH ROW EXECUTE FUNCTION commission_earnings_guard();

CREATE FUNCTION pay_statements_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'DRAFT' OR (coalesce(current_setting('dispatchly.allow_legal_delete', true), '') = 'on' AND current_user NOT IN ('dispatchly_app', 'dispatchly_api')) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'pay statement % is approved and cannot be deleted', OLD."number" USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."id", NEW."companyId", NEW."cityId", NEW."payRunId", NEW."userId") IS DISTINCT FROM (OLD."id", OLD."companyId", OLD."cityId", OLD."payRunId", OLD."userId") THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: a statement does not move' USING ERRCODE = 'PC007';
  END IF;
  IF OLD."status" = 'DRAFT' AND NEW."status" IN ('DRAFT', 'APPROVED') THEN RETURN NEW; END IF;
  IF OLD."status" = 'APPROVED' AND NEW."status" = 'PAID'
     AND (to_jsonb(NEW) - ARRAY['status', 'paidAt', 'paidById']) = (to_jsonb(OLD) - ARRAY['status', 'paidAt', 'paidById']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'pay_statement_invalid_transition: an approved statement is frozen' USING ERRCODE = 'PC007';
END $$;
CREATE TRIGGER pay_statements_guard BEFORE UPDATE OR DELETE ON "pay_statements" FOR EACH ROW EXECUTE FUNCTION pay_statements_guard();

CREATE FUNCTION pay_lines_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE st "PayStatus";
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'pay_statement_invalid_transition: a pay line never changes' USING ERRCODE = 'PC007'; END IF;
  SELECT s."status" INTO st FROM "pay_statements" s WHERE s."id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."statementId" ELSE NEW."statementId" END;
  IF st IS DISTINCT FROM 'DRAFT'
     AND NOT (TG_OP = 'DELETE' AND coalesce(current_setting('dispatchly.allow_legal_delete', true), '') = 'on' AND current_user NOT IN ('dispatchly_app', 'dispatchly_api')) THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: the lines of an approved statement are frozen' USING ERRCODE = 'PC007';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pay_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "pay_lines" FOR EACH ROW EXECUTE FUNCTION pay_lines_guard();

-- ───── 4b. pay facts, frozen when a job becomes DONE; only the functions below and the capture trigger touch these tables ─────
-- jobs finished before this migration: they were settled outside the app and never get facts
CREATE TABLE "job_pay_cutover" (
  "jobId"     UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "cityId"    UUID NOT NULL,
  CONSTRAINT "job_pay_cutover_pkey" PRIMARY KEY ("jobId"),
  CONSTRAINT "job_pay_cutover_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "job_pay_cutover_jobId_companyId_cityId_key" ON "job_pay_cutover"("jobId", "companyId", "cityId");
CREATE TABLE "job_pay_facts" (
  "jobId"       UUID NOT NULL,
  "companyId"   UUID NOT NULL,
  "cityId"      UUID NOT NULL,
  "serviceId"   UUID NOT NULL,
  "firstDoneAt" TIMESTAMPTZ(3) NOT NULL,
  "capturedAt"  TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  CONSTRAINT "job_pay_facts_pkey" PRIMARY KEY ("jobId"),
  CONSTRAINT "job_pay_facts_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "jobs"("id", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "job_pay_facts_jobId_companyId_cityId_key" ON "job_pay_facts"("jobId", "companyId", "cityId");
CREATE INDEX "job_pay_facts_companyId_cityId_firstDoneAt_idx" ON "job_pay_facts"("companyId", "cityId", "firstDoneAt");
-- "onCrew" false = was on the job at an earlier DONE but not at the last one; the row stays so their role and rate stay as first seen
CREATE TABLE "job_pay_people" (
  "jobId"     UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "cityId"    UUID NOT NULL,
  "userId"    UUID NOT NULL,
  "role"      "Role" NOT NULL,
  "isLead"    BOOLEAN NOT NULL DEFAULT false,
  "rateMinor" INTEGER,
  "onCrew"    BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "job_pay_people_pkey" PRIMARY KEY ("jobId", "userId"),
  CONSTRAINT "job_pay_people_jobId_companyId_cityId_fkey" FOREIGN KEY ("jobId", "companyId", "cityId") REFERENCES "job_pay_facts"("jobId", "companyId", "cityId") ON DELETE CASCADE ON UPDATE CASCADE,
  -- restrict (SEC-73): deleting a person must never change how the others' shares are split
  CONSTRAINT "job_pay_people_userId_companyId_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Runs inside the completion itself, so it only inserts and never checks anything that could refuse it.
CREATE FUNCTION jobs_pay_facts_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE first_time boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM "job_pay_cutover" c WHERE c."jobId" = NEW."id") THEN RETURN NULL; END IF;
  INSERT INTO "job_pay_facts" ("jobId", "companyId", "cityId", "serviceId", "firstDoneAt")
  -- never later than now (SEC-68): an app completion records now, the seed keeps its past times
  VALUES (NEW."id", NEW."companyId", NEW."cityId", NEW."serviceId", least(coalesce(NEW."completedAt", now()), now()))
  ON CONFLICT ("jobId") DO NOTHING;
  first_time := FOUND;
  IF NOT first_time THEN
    -- done again after a reopen: the crew may be replaced only while nothing has been computed from it or approved
    IF EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = NEW."id")
       OR EXISTS (SELECT 1 FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId" WHERE l."jobId" = NEW."id" AND s."status" <> 'DRAFT') THEN
      RETURN NULL;
    END IF;
    UPDATE "job_pay_facts" SET "capturedAt" = now() WHERE "jobId" = NEW."id";
    UPDATE "job_pay_people" SET "onCrew" = false, "isLead" = false WHERE "jobId" = NEW."id" AND "role" <> 'CITY_MANAGER';
  END IF;
  INSERT INTO "job_pay_people" ("jobId", "companyId", "cityId", "userId", "role", "isLead", "rateMinor")
  SELECT NEW."id", NEW."companyId", NEW."cityId", u."id", u."role", a."isLead", CASE WHEN u."role" = 'SUBCONTRACTOR' THEN u."rateMinor" END
    FROM "job_assignments" a JOIN "users" u ON u."id" = a."userId" AND u."companyId" = a."companyId"
   WHERE a."jobId" = NEW."id" AND u."role" IN ('STAFF', 'SUBCONTRACTOR')
  ON CONFLICT ("jobId", "userId") DO UPDATE SET "onCrew" = true, "isLead" = EXCLUDED."isLead";
  -- the managers are those of the first DONE; "none" (no row) is never filled in later
  IF first_time THEN
    INSERT INTO "job_pay_people" ("jobId", "companyId", "cityId", "userId", "role")
    SELECT NEW."id", NEW."companyId", NEW."cityId", u."id", u."role"
      FROM "user_cities" c JOIN "users" u ON u."id" = c."userId" AND u."companyId" = c."companyId"
     WHERE c."companyId" = NEW."companyId" AND c."cityId" = NEW."cityId" AND u."role" = 'CITY_MANAGER' AND u."active" AND u."deletedAt" IS NULL
    ON CONFLICT ("jobId", "userId") DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER jobs_pay_facts_capture AFTER UPDATE OF "status" ON "jobs" FOR EACH ROW
  WHEN (NEW."status" = 'DONE' AND OLD."status" IS DISTINCT FROM 'DONE') EXECUTE FUNCTION jobs_pay_facts_capture();

INSERT INTO "job_pay_cutover" ("jobId", "companyId", "cityId")
SELECT j."id", j."companyId", j."cityId" FROM "jobs" j
 WHERE j."status" IN ('DONE', 'PAID') OR j."completedAt" IS NOT NULL
    OR EXISTS (SELECT 1 FROM "job_status_events" e WHERE e."jobId" = j."id" AND e."toStatus" IN ('DONE', 'PAID'));

-- Is the SESSION the application's? Works inside SECURITY DEFINER functions too, where current_user is the owner.
CREATE FUNCTION pay_is_app_session() RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(current_setting('role', true), '') IN ('dispatchly_app', 'dispatchly_api') OR session_user IN ('dispatchly_app', 'dispatchly_api') $$;

-- SEC-69: a job that was ever finished is part of the pay history: the app cannot delete it (and so cannot re-create it clean).
CREATE FUNCTION jobs_pay_delete_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
CREATE TRIGGER jobs_pay_delete_guard BEFORE DELETE ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_pay_delete_guard();

-- The owner's clean-up deletes legal records with session_replication_role = replica, where foreign keys do not cascade. ALWAYS, so the
-- pay facts of a deleted job go with it and the RESTRICT on users stays strict. The app never gets here (the guard above).
CREATE FUNCTION jobs_pay_facts_remove() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM "job_pay_people" WHERE "jobId" = OLD."id";
  DELETE FROM "job_pay_facts" WHERE "jobId" = OLD."id";
  DELETE FROM "job_pay_cutover" WHERE "jobId" = OLD."id";
  RETURN NULL;
END $$;
CREATE TRIGGER jobs_pay_facts_remove AFTER DELETE ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_pay_facts_remove();
ALTER TABLE "jobs" ENABLE ALWAYS TRIGGER jobs_pay_facts_remove;

-- SEC-71: for the app, the DONE and PAID times of the history are the database's clock, never a column the writer chose (they decide
-- which pay period a job falls in). Otherwise unchanged from 20261214000300.
CREATE OR REPLACE FUNCTION job_status_events_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."status" IS NOT DISTINCT FROM OLD."status" THEN RETURN NULL; END IF;
  INSERT INTO "job_status_events" ("id", "companyId", "cityId", "jobId", "fromStatus", "toStatus", "actorId", "at")
  VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", NEW."id",
          CASE WHEN TG_OP = 'UPDATE' THEN OLD."status" END, NEW."status", app_user_id(),
          CASE WHEN TG_OP = 'INSERT' THEN NEW."createdAt"
               WHEN NEW."status" IN ('DONE', 'PAID') AND public.pay_is_app_session() THEN now()
               ELSE coalesce(CASE NEW."status" WHEN 'IN_PROGRESS' THEN NEW."startedAt" WHEN 'DONE' THEN NEW."completedAt"
                                               WHEN 'CANCELLED' THEN NEW."cancelledAt" END, NEW."updatedAt") END);
  RETURN NULL;
END $$;

-- For the app role the finish time is the database's own, and it and the service are fixed once the job is finished.
-- The name sorts before jobs_state_machine, so on-site minutes are computed from the same time.
CREATE FUNCTION jobs_pay_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF current_user NOT IN ('dispatchly_app', 'dispatchly_api') THEN RETURN NEW; END IF;
  -- SEC-68: a start in the future would push the finish time into a later rule's window (1 ms for the column's rounding)
  IF NEW."startedAt" > now() + interval '1 millisecond' AND (TG_OP = 'INSERT' OR NEW."startedAt" IS DISTINCT FROM OLD."startedAt") THEN
    RAISE EXCEPTION 'a job cannot have started in the future' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  IF OLD."status" IN ('DONE', 'PAID') THEN
    IF NEW."serviceId" IS DISTINCT FROM OLD."serviceId"
       OR (NEW."completedAt" IS DISTINCT FROM OLD."completedAt" AND NOT (OLD."status" = 'DONE' AND NEW."status" = 'IN_PROGRESS')) THEN
      RAISE EXCEPTION 'job % is finished: its finish time and service cannot change', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NEW."status" = 'DONE' THEN
    NEW."completedAt" := greatest(now(), NEW."startedAt");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER jobs_pay_guard BEFORE INSERT OR UPDATE ON "jobs" FOR EACH ROW EXECUTE FUNCTION jobs_pay_guard();

-- SEC-63: for the app role an assignment never moves to another person or job, and the crew of a finished job does not change.
CREATE FUNCTION job_assignments_crew_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE jid uuid;
BEGIN
  IF current_user IN ('dispatchly_app', 'dispatchly_api') THEN
    IF TG_OP = 'UPDATE' AND (NEW."jobId", NEW."userId", NEW."companyId", NEW."cityId")
                             IS DISTINCT FROM (OLD."jobId", OLD."userId", OLD."companyId", OLD."cityId") THEN
      RAISE EXCEPTION 'an assignment cannot move to another person, job or city: remove it and add a new one' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF TG_OP = 'DELETE' THEN jid := OLD."jobId"; ELSE jid := NEW."jobId"; END IF;
    IF (TG_OP <> 'UPDATE' OR NEW."isLead" IS DISTINCT FROM OLD."isLead")
       AND EXISTS (SELECT 1 FROM "jobs" j WHERE j."id" = jid AND j."status" IN ('DONE', 'PAID')) THEN
      RAISE EXCEPTION 'job % is finished: its crew cannot change', jid USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_assignments_crew_guard BEFORE INSERT OR UPDATE OR DELETE ON "job_assignments"
  FOR EACH ROW EXECUTE FUNCTION job_assignments_crew_guard();

-- A subcontractor's amount cannot change once it is on an approved statement. Every change by a signed-in user is audited here, so the
-- function and a direct write leave the same trail.
CREATE FUNCTION job_assignments_payout_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
CREATE TRIGGER job_assignments_payout_guard BEFORE INSERT OR UPDATE OF "payoutMinor" ON "job_assignments"
  FOR EACH ROW EXECUTE FUNCTION job_assignments_payout_guard();

-- ───── 5. row-level security: SELECT only; nobody but the functions writes ─────
ALTER TABLE "commission_earnings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pay_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pay_statements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pay_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pay_run_warnings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pay_adjustment_keys" ENABLE ROW LEVEL SECURITY;  -- no policy and no grant: only the functions
ALTER TABLE "job_pay_cutover" ENABLE ROW LEVEL SECURITY;      -- the same for the three pay-facts tables
ALTER TABLE "job_pay_facts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "job_pay_people" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "job_pay_cutover", "job_pay_facts", "job_pay_people" FROM PUBLIC, dispatchly_app;
REVOKE ALL ON "commission_earnings", "pay_runs", "pay_statements", "pay_lines", "pay_run_warnings", "pay_adjustment_keys" FROM PUBLIC, dispatchly_app;
GRANT SELECT ON "commission_earnings", "pay_runs", "pay_statements", "pay_lines", "pay_run_warnings" TO dispatchly_app;

-- the snapshot holds rule, base and share count: a manager never reads it for their own pay
CREATE POLICY commission_earnings_select ON "commission_earnings" FOR SELECT
  USING ("companyId" = app_company_id()
         AND (app_is_admin() OR (app_role() = 'CITY_MANAGER' AND app_city_ok("cityId") AND "userId" IS DISTINCT FROM app_user_id())));
CREATE POLICY pay_runs_select ON "pay_runs" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY pay_run_warnings_select ON "pay_run_warnings" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
CREATE POLICY pay_statements_select ON "pay_statements" FOR SELECT
  USING ("companyId" = app_company_id()
         AND ((app_is_manager() AND app_city_ok("cityId")) OR ("userId" = app_user_id() AND "status" <> 'DRAFT')));
CREATE POLICY pay_lines_select ON "pay_lines" FOR SELECT
  USING ("companyId" = app_company_id()
         AND ((app_is_manager() AND app_city_ok("cityId"))
              OR ("userId" = app_user_id() AND EXISTS (SELECT 1 FROM "pay_statements" s WHERE s."id" = "pay_lines"."statementId" AND s."status" <> 'DRAFT'))));

-- ───── 6. the sums (internal; no grant) ─────
-- commissionForJobMinor: rounded half up ONCE. numeric, because amount x rate passes 2^53 and int4.
CREATE FUNCTION pay_commission_minor(p_kind "CommissionKind", p_rate integer, p_flat integer, p_tiers jsonb, p_base integer) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE p_kind
    WHEN 'FLAT' THEN p_flat
    WHEN 'PERCENT' THEN div(2::numeric * p_base * p_rate + 10000, 20000)::integer
    ELSE (SELECT div(2 * coalesce(sum(greatest(least(p_base::numeric, coalesce((t ->> 'toMinor')::numeric, p_base)) - (t ->> 'fromMinor')::numeric, 0) * (t ->> 'rateBps')::numeric), 0) + 10000, 20000)::integer
            FROM jsonb_array_elements(p_tiers) t)
  END $$;

-- commissionDueMinor: the share in step with how much of the invoice is still paid. A zero total counts as paid.
CREATE FUNCTION pay_due_minor(p_share integer, p_total integer, p_paid integer) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_paid >= p_total THEN p_share ELSE div(2::numeric * p_share * p_paid + p_total, 2::numeric * p_total)::integer END $$;

-- splitCommission: the share of the person at place p_rank (1 = the lead, then by user id) of p_people. Spare centavos go to the first.
CREATE FUNCTION pay_share_minor(p_amount integer, p_people integer, p_rank integer) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT p_amount / p_people + CASE WHEN p_rank <= p_amount % p_people THEN 1 ELSE 0 END $$;

-- chooseCommissionRule: in force at completion (from inclusive, to exclusive), most specific first.
CREATE FUNCTION pay_choose_rule(p_company uuid, p_service uuid, p_role "Role", p_at timestamptz) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT r."id" FROM "commission_rules" r
   WHERE r."companyId" = p_company AND (r."serviceId" IS NULL OR r."serviceId" = p_service) AND (r."role" IS NULL OR r."role" = p_role)
     AND r."effectiveFrom" <= p_at AND (r."effectiveTo" IS NULL OR p_at < r."effectiveTo")
     AND (r."kind" <> 'TIERED' OR public.pay_tiers_valid(r."tiers"))
   ORDER BY (CASE WHEN r."serviceId" IS NULL THEN 0 ELSE 2 END) + (CASE WHEN r."role" IS NULL THEN 0 ELSE 1 END) DESC, r."effectiveFrom" DESC, r."id"
   LIMIT 1 $$;

-- Jobs that earn commission: PAID (with the time it first became so), pay facts, a live invoice, and paid in full at least once.
CREATE FUNCTION pay_earned_jobs(p_company uuid, p_city uuid, p_before timestamptz)
RETURNS TABLE (job_id uuid, service_id uuid, done_at timestamptz, earned_at timestamptz, base_minor integer)
LANGUAGE sql STABLE ROWS 100 SET search_path = public, pg_temp AS $$
  SELECT j."id", f."serviceId", f."firstDoneAt", e.at, i."subtotalMinor" - i."discountMinor"
    FROM "jobs" j
    JOIN "job_pay_facts" f ON f."jobId" = j."id"
    CROSS JOIN LATERAL (SELECT min(s."at") AS at FROM "job_status_events" s WHERE s."jobId" = j."id" AND s."toStatus" = 'PAID') e
    JOIN "invoices" i ON i."jobId" = j."id" AND i."companyId" = j."companyId" AND i."status" NOT IN ('DRAFT', 'VOID')
   WHERE j."companyId" = p_company AND j."cityId" = p_city AND j."status" = 'PAID' AND j."deletedAt" IS NULL AND e.at < p_before
     AND (SELECT coalesce(sum(p."amountMinor"), 0) FROM "payments" p WHERE p."invoiceId" = i."id" AND p."status" IN ('SUCCEEDED', 'REFUNDED')) >= i."totalMinor" $$;

-- Who can earn commission on a job, from its pay facts: the STAFF on it at DONE, and the city's managers at its first DONE.
CREATE FUNCTION pay_job_earners(p_job uuid) RETURNS TABLE (user_id uuid, role "Role", is_lead boolean)
LANGUAGE sql STABLE ROWS 5 SET search_path = public, pg_temp AS $$
  SELECT x."userId", x."role", x."isLead" FROM "job_pay_people" x WHERE x."jobId" = p_job AND x."onCrew" AND x."role" IN ('STAFF', 'CITY_MANAGER') $$;

-- "No crew: no commission", for the managers too: somebody (a cleaner or a subcontractor) has to have been on the job.
CREATE FUNCTION pay_job_has_crew(p_job uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM "job_pay_people" x WHERE x."jobId" = p_job AND x."onCrew" AND x."role" IN ('STAFF', 'SUBCONTRACTOR')) $$;

-- The snapshot: once per job and role, when a calculation first sees the job as earned. One statement, so the crew it splits between is
-- one consistent read.
CREATE FUNCTION pay_snapshot_earnings(p_company uuid, p_city uuid, p_before timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  WITH people AS (
    SELECT j.job_id, j.service_id, j.done_at, j.earned_at, j.base_minor, p.user_id, p.role, p.is_lead
      FROM public.pay_earned_jobs(p_company, p_city, p_before) j
      CROSS JOIN LATERAL public.pay_job_earners(j.job_id) p
     WHERE public.pay_job_has_crew(j.job_id)
       AND NOT EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = j.job_id AND e."role" = p.role)
       AND NOT EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = j.job_id AND e."userId" = p.user_id)
       -- someone already paid an agreed amount for this job (their role changed since) is not paid commission on it too
       AND NOT EXISTS (SELECT 1 FROM "pay_lines" l WHERE l."jobId" = j.job_id AND l."userId" = p.user_id AND l."kind" IN ('SUBCONTRACTOR_PAYOUT', 'CORRECTION'))
  ), ranked AS (
    SELECT p.*, count(*) OVER w AS n, row_number() OVER (w ORDER BY p.is_lead DESC, p.user_id) AS rn
      FROM people p WINDOW w AS (PARTITION BY p.job_id, p.role)
  ), priced AS (
    SELECT k.*, r."id" AS rule_id, public.pay_commission_minor(r."kind", r."rateBps", r."flatMinor", r."tiers", k.base_minor) AS commission
      FROM ranked k JOIN "commission_rules" r ON r."id" = public.pay_choose_rule(p_company, k.service_id, k.role, k.done_at)
  ), made AS (
    INSERT INTO "commission_earnings" ("id", "companyId", "cityId", "jobId", "userId", "ruleId", "role", "baseMinor", "jobCommissionMinor", "shareMinor", "sharedBy", "earnedAt")
    SELECT md5('commission:' || job_id::text || ':' || user_id::text)::uuid, p_company, p_city, job_id, user_id, rule_id, role, base_minor, commission,
           public.pay_share_minor(commission, n::integer, rn::integer), n::integer, earned_at
      FROM priced
    ON CONFLICT DO NOTHING
    RETURNING "ruleId"
  )
  UPDATE "commission_rules" SET "usedAt" = now() WHERE "usedAt" IS NULL AND "id" IN (SELECT "ruleId" FROM made);
END $$;

-- payLineDelta for every job and person of the city: due now minus everything on APPROVED or PAID statements. `missing` = a subcontractor
-- is owed something and has neither an agreed amount nor a standard rate.
CREATE FUNCTION pay_pending_lines(p_company uuid, p_city uuid, p_before timestamptz)
RETURNS TABLE (user_id uuid, job_id uuid, kind "PayLineKind", amount integer, refund_id uuid, earning_id uuid, missing boolean, completed_at timestamptz)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH done AS (
    SELECT l."jobId" AS job_id, l."userId" AS user_id, l."kind" IN ('COMMISSION', 'REFUND_DEDUCTION') AS is_commission,
           sum(l."amountMinor")::bigint AS total, max(s."approvedAt") AS last_at,
           (array_agg(l."amountMinor" ORDER BY s."approvedAt") FILTER (WHERE l."kind" = 'SUBCONTRACTOR_PAYOUT'))[1] AS first_payout
      FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId"
     WHERE l."companyId" = p_company AND l."cityId" = p_city AND l."jobId" IS NOT NULL AND s."status" <> 'DRAFT'
     GROUP BY 1, 2, 3
  ), commission AS (
    SELECT e."userId" AS user_id, e."jobId" AS job_id, e."id" AS earning_id, i."id" AS invoice_id, d.last_at, f."firstDoneAt" AS completed_at,
           (CASE WHEN i."id" IS NULL THEN 0 ELSE public.pay_due_minor(e."shareMinor", i."totalMinor", i."paidMinor") END - coalesce(d.total, 0))::integer AS delta
      FROM "commission_earnings" e
      JOIN "job_pay_facts" f ON f."jobId" = e."jobId"
      LEFT JOIN "invoices" i ON i."jobId" = e."jobId" AND i."companyId" = e."companyId" AND i."status" NOT IN ('DRAFT', 'VOID')
      LEFT JOIN done d ON d.job_id = e."jobId" AND d.user_id = e."userId" AND d.is_commission
     WHERE e."companyId" = p_company AND e."cityId" = p_city AND (d.job_id IS NOT NULL OR e."earnedAt" < p_before)
  ), sub_pairs AS (
    SELECT x."jobId" AS job_id, x."userId" AS user_id
      FROM "job_pay_facts" f
      JOIN "jobs" j ON j."id" = f."jobId"
      JOIN "job_pay_people" x ON x."jobId" = f."jobId" AND x."role" = 'SUBCONTRACTOR' AND x."onCrew"
     WHERE f."companyId" = p_company AND f."cityId" = p_city AND f."firstDoneAt" < p_before AND j."status" IN ('DONE', 'PAID')
    UNION
    SELECT d.job_id, d.user_id FROM done d WHERE NOT d.is_commission
  ), sub AS (
    SELECT x.user_id, x.job_id, f."firstDoneAt" AS completed_at, coalesce(d.total, 0) AS already,
           a."id" IS NOT NULL AND coalesce(q."onCrew", false) AND j."status" IN ('DONE', 'PAID') AS owed,
           -- an agreed amount wins; else what was approved before; else the standard rate as it was at DONE
           coalesce(a."payoutMinor"::bigint, nullif(d.total, 0), d.first_payout, q."rateMinor") AS agreed
      FROM sub_pairs x
      JOIN "jobs" j ON j."id" = x.job_id AND j."deletedAt" IS NULL
      JOIN "job_pay_facts" f ON f."jobId" = x.job_id
      LEFT JOIN "job_pay_people" q ON q."jobId" = x.job_id AND q."userId" = x.user_id AND q."role" = 'SUBCONTRACTOR'
      LEFT JOIN "job_assignments" a ON a."jobId" = x.job_id AND a."userId" = x.user_id
      LEFT JOIN done d ON d.job_id = x.job_id AND d.user_id = x.user_id AND NOT d.is_commission
     WHERE NOT EXISTS (SELECT 1 FROM "commission_earnings" e WHERE e."jobId" = x.job_id AND e."userId" = x.user_id)
  )
  SELECT c.user_id, c.job_id, (CASE WHEN c.delta > 0 THEN 'COMMISSION' ELSE 'REFUND_DEDUCTION' END)::"PayLineKind", c.delta,
         CASE WHEN c.delta < 0 THEN
           -- "names the refund when there is exactly one": of the invoice, or else of those since this pair was last approved
           coalesce(
             (SELECT CASE WHEN count(*) = 1 THEN (array_agg(r."id"))[1] END FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId"
               WHERE p."invoiceId" = c.invoice_id AND r."status" = 'SUCCEEDED'),
             (SELECT CASE WHEN count(*) = 1 THEN (array_agg(r."id"))[1] END FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId"
               WHERE p."invoiceId" = c.invoice_id AND r."status" = 'SUCCEEDED' AND coalesce(r."succeededAt", r."createdAt") > c.last_at))
         END,
         c.earning_id, false, c.completed_at
    FROM commission c WHERE c.delta <> 0
  UNION ALL
  SELECT s.user_id, s.job_id,
         (CASE WHEN s.already = 0 THEN 'SUBCONTRACTOR_PAYOUT' ELSE 'CORRECTION' END)::"PayLineKind",
         (CASE WHEN s.owed THEN s.agreed ELSE 0 END - s.already)::integer, NULL, NULL, false, s.completed_at
    FROM sub s WHERE (NOT s.owed OR s.agreed IS NOT NULL) AND CASE WHEN s.owed THEN s.agreed ELSE 0 END <> s.already
  UNION ALL
  SELECT s.user_id, s.job_id, NULL, NULL, NULL, NULL, true, s.completed_at FROM sub s WHERE s.owed AND s.agreed IS NULL $$;

-- "brought forward": the negative remainder of the person's last approved statement in the city, used once, only next to another line.
CREATE FUNCTION pay_carry_sync(p_statement uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE st "pay_statements"%ROWTYPE; last "pay_statements"%ROWTYPE;
BEGIN
  SELECT * INTO st FROM "pay_statements" WHERE "id" = p_statement AND "status" = 'DRAFT';
  IF NOT FOUND THEN RETURN; END IF;
  DELETE FROM "pay_lines" WHERE "statementId" = st."id" AND "kind" = 'BROUGHT_FORWARD';
  IF NOT EXISTS (SELECT 1 FROM "pay_lines" WHERE "statementId" = st."id") THEN RETURN; END IF;
  SELECT * INTO last FROM "pay_statements" s
   WHERE s."companyId" = st."companyId" AND s."cityId" = st."cityId" AND s."userId" = st."userId" AND s."status" <> 'DRAFT'
   ORDER BY s."approvedAt" DESC, s."number" DESC LIMIT 1;
  IF last."netMinor" < 0 AND NOT EXISTS (SELECT 1 FROM "pay_lines" WHERE "broughtFromStatementId" = last."id") THEN
    INSERT INTO "pay_lines" ("id", "companyId", "cityId", "statementId", "userId", "kind", "amountMinor", "broughtFromStatementId")
    VALUES (md5('brought:' || last."id"::text)::uuid, st."companyId", st."cityId", st."id", st."userId", 'BROUGHT_FORWARD', last."netMinor", last."id");
  END IF;
END $$;

CREATE FUNCTION pay_totals_sync(p_statement uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v bigint;
BEGIN
  SELECT coalesce(sum("amountMinor"), 0) INTO v FROM "pay_lines" WHERE "statementId" = p_statement;
  IF abs(v) > 2147483647 THEN RAISE EXCEPTION 'invalid statement total: it exceeds the maximum amount' USING ERRCODE = 'invalid_parameter_value'; END IF;
  UPDATE "pay_statements" SET "netMinor" = v::integer, "payoutMinor" = greatest(v, 0)::integer WHERE "id" = p_statement AND "status" = 'DRAFT';
END $$;

CREATE FUNCTION pay_run_status_sync(p_run uuid) RETURNS "PayStatus" LANGUAGE sql SET search_path = public, pg_temp AS $$
  UPDATE "pay_runs" SET "status" = (
    SELECT (CASE WHEN count(*) = 0 OR bool_or(s."status" = 'DRAFT') THEN 'DRAFT' WHEN bool_and(s."status" = 'PAID') THEN 'PAID' ELSE 'APPROVED' END)::"PayStatus"
      FROM "pay_statements" s WHERE s."payRunId" = p_run)
   WHERE "id" = p_run RETURNING "status" $$;

-- The whole calculation of one run: only DRAFT statements change, and their adjustments stay. The caller holds the city lock.
-- jit off: these are small queries whose guessed row counts would otherwise spend far longer compiling than running.
CREATE FUNCTION pay_run_calculate(p_run uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp SET jit = off AS $$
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
END $$;

-- ───── 7. what the API calls ─────
-- ADMIN or CITY_MANAGER of this company, signed in, and the city is theirs. Returns the city's time zone, holding the city lock.
CREATE FUNCTION pay_gate(p_city uuid) RETURNS text LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE tz text;
BEGIN
  IF coalesce(public.app_role(), '') NOT IN ('ADMIN', 'CITY_MANAGER') OR public.app_user_id() IS NULL OR public.app_company_id() IS NULL
     OR p_city IS NULL OR NOT coalesce(public.app_city_ok(p_city), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT c."timezone" INTO tz FROM "cities" c WHERE c."id" = p_city AND c."companyId" = public.app_company_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pay:' || p_city::text, 0));
  RETURN tz;
END $$;

-- The statement, after the gate on its city and "not my own". Re-read under the lock.
CREATE FUNCTION pay_statement_gate(p_statement uuid) RETURNS "pay_statements" LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE st "pay_statements"%ROWTYPE;
BEGIN
  SELECT * INTO st FROM "pay_statements" s WHERE s."id" = p_statement AND s."companyId" = public.app_company_id();
  PERFORM public.pay_gate(st."cityId");  -- a missing row has no city: 'not allowed'
  SELECT * INTO st FROM "pay_statements" s WHERE s."id" = p_statement FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'pay_run_changed: the statement is gone' USING ERRCODE = 'PC006'; END IF;
  IF st."userId" = public.app_user_id() THEN RAISE EXCEPTION 'pay_statement_own: nobody acts on their own statement' USING ERRCODE = 'PC008'; END IF;
  -- a manager's pay is the ADMIN's to adjust, approve and pay: co-managers never sign each other's (docs/PAYROLL.md P7)
  IF public.app_role() = 'CITY_MANAGER'
     AND (st."role" = 'CITY_MANAGER' OR EXISTS (SELECT 1 FROM "users" u WHERE u."id" = st."userId" AND u."role" = 'CITY_MANAGER')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN st;
END $$;

CREATE FUNCTION pay_audit(p_city uuid, p_action "AuditAction", p_entity text, p_id uuid, p_after jsonb, p_reason text DEFAULT NULL) RETURNS void
LANGUAGE sql SET search_path = public, pg_temp AS $$
  INSERT INTO "audit_logs" ("id", "companyId", "cityId", "actorId", "action", "entity", "entityId", "after", "reason")
  VALUES (gen_random_uuid(), public.app_company_id(), p_city, public.app_user_id(), p_action, p_entity, p_id::text, p_after, p_reason) $$;

CREATE FUNCTION app_pay_run_build(p_city uuid, p_period_start date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE tz text; v_end date; run "pay_runs"%ROWTYPE; other "pay_runs"%ROWTYPE; rid uuid; created boolean := false;
BEGIN
  tz := public.pay_gate(p_city);
  IF p_period_start IS NULL OR NOT isfinite(p_period_start) OR extract(day FROM p_period_start) NOT IN (1, 16)
     OR p_period_start > (now() AT TIME ZONE tz)::date THEN
    RAISE EXCEPTION 'pay_period_invalid: a period is the 1st to 15th or the 16th to month end, and has started' USING ERRCODE = 'PC005';
  END IF;
  v_end := CASE WHEN extract(day FROM p_period_start) = 1 THEN p_period_start + 14
                ELSE (date_trunc('month', p_period_start::timestamp) + interval '1 month - 1 day')::date END;

  SELECT * INTO run FROM "pay_runs" r WHERE r."cityId" = p_city AND r."periodStart" = p_period_start;
  IF FOUND AND run."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: this pay run is already approved' USING ERRCODE = 'PC007';
  END IF;
  SELECT * INTO other FROM "pay_runs" r WHERE r."cityId" = p_city AND r."status" = 'DRAFT' AND r."periodStart" <> p_period_start;
  IF FOUND THEN
    -- a draft with nothing on it holds nobody's money: drop it rather than block the city
    IF EXISTS (SELECT 1 FROM "pay_statements" s WHERE s."payRunId" = other."id") THEN
      RAISE EXCEPTION 'pay_run_draft_exists: %', other."id" USING ERRCODE = 'PC004';
    END IF;
    DELETE FROM "pay_runs" WHERE "id" = other."id";
  END IF;
  IF run."id" IS NULL THEN
    rid := md5('pay_run:' || p_city::text || ':' || to_char(p_period_start, 'YYYY-MM-DD'))::uuid;
    INSERT INTO "pay_runs" ("id", "companyId", "cityId", "periodStart", "periodEnd", "createdById")
    VALUES (rid, public.app_company_id(), p_city, p_period_start, v_end, public.app_user_id());
    created := true;
  ELSE
    rid := run."id";
  END IF;
  PERFORM public.pay_run_calculate(rid);
  PERFORM public.pay_audit(p_city, (CASE WHEN created THEN 'CREATE' ELSE 'UPDATE' END)::"AuditAction", 'pay_run', rid,
    jsonb_build_object('periodStart', p_period_start,
      'netMinor', (SELECT coalesce(sum(s."netMinor"), 0) FROM "pay_statements" s WHERE s."payRunId" = rid),
      'statementCount', (SELECT count(*) FROM "pay_statements" s WHERE s."payRunId" = rid)));
  RETURN (SELECT jsonb_build_object('payRunId', r."id", 'status', r."status", 'created', created,
                   'statementCount', (SELECT count(*) FROM "pay_statements" s WHERE s."payRunId" = r."id"))
            FROM "pay_runs" r WHERE r."id" = rid);
END $f$;

CREATE FUNCTION app_pay_adjustment_add(p_statement uuid, p_amount integer, p_reason text, p_idempotency_key text, p_request_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE st "pay_statements"%ROWTYPE; hit "pay_adjustment_keys"%ROWTYPE; lid uuid; why text;
BEGIN
  -- who and where on the NAMED statement first, then the key (SEC-43)
  st := public.pay_statement_gate(p_statement);
  IF p_idempotency_key IS NULL OR char_length(p_idempotency_key) NOT BETWEEN 8 AND 255 OR p_idempotency_key !~ '^[A-Za-z0-9_:.-]+$'
     OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid idempotency key or request hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO hit FROM "pay_adjustment_keys" k
   WHERE k."companyId" = public.app_company_id() AND k."createdById" = public.app_user_id() AND k."key" = p_idempotency_key;
  IF FOUND THEN
    IF hit."requestHash" <> p_request_hash OR hit."statementId" <> p_statement THEN
      RAISE EXCEPTION 'idempotency key reused' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    RETURN jsonb_build_object('action', 'REPLAY', 'statementId', hit."statementId", 'lineId', hit."lineId");
  END IF;
  why := btrim(p_reason, E' \t\r\n');
  IF p_amount IS NULL OR p_amount = 0 OR p_amount = -2147483648 THEN RAISE EXCEPTION 'invalid adjustment amount' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF why IS NULL OR char_length(why) NOT BETWEEN 3 AND 500 OR why ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
    RAISE EXCEPTION 'invalid adjustment reason' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF st."status" <> 'DRAFT' OR (SELECT count(*) FROM "pay_lines" l WHERE l."statementId" = st."id") >= 999 THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: adjustments go on a draft statement' USING ERRCODE = 'PC007';
  END IF;
  lid := md5('pay_adjustment:' || public.app_company_id()::text || ':' || public.app_user_id()::text || ':' || p_idempotency_key)::uuid;
  INSERT INTO "pay_lines" ("id", "companyId", "cityId", "statementId", "userId", "kind", "amountMinor", "reason", "createdById")
  VALUES (lid, st."companyId", st."cityId", st."id", st."userId", 'ADJUSTMENT', p_amount, why, public.app_user_id());
  INSERT INTO "pay_adjustment_keys" ("companyId", "createdById", "key", "requestHash", "statementId", "lineId")
  VALUES (st."companyId", public.app_user_id(), p_idempotency_key, p_request_hash, st."id", lid);
  PERFORM public.pay_carry_sync(st."id");
  PERFORM public.pay_totals_sync(st."id");
  PERFORM public.pay_audit(st."cityId", 'CREATE', 'pay_line', lid, jsonb_build_object('statementId', st."id", 'amountMinor', p_amount), why);
  RETURN jsonb_build_object('action', 'CREATE', 'statementId', st."id", 'lineId', lid);
END $f$;

CREATE FUNCTION app_pay_adjustment_remove(p_line uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE sid uuid; st "pay_statements"%ROWTYPE; l "pay_lines"%ROWTYPE;
BEGIN
  SELECT x."statementId" INTO sid FROM "pay_lines" x WHERE x."id" = p_line AND x."companyId" = public.app_company_id();
  st := public.pay_statement_gate(sid);
  SELECT * INTO l FROM "pay_lines" x WHERE x."id" = p_line AND x."statementId" = st."id";
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF st."status" <> 'DRAFT' OR l."kind" <> 'ADJUSTMENT' THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: only an adjustment on a draft statement can be removed' USING ERRCODE = 'PC007';
  END IF;
  DELETE FROM "pay_lines" WHERE "id" = l."id";
  PERFORM public.pay_carry_sync(st."id");
  PERFORM public.pay_totals_sync(st."id");
  PERFORM public.pay_audit(st."cityId", 'DELETE', 'pay_line', l."id", jsonb_build_object('statementId', st."id", 'amountMinor', l."amountMinor"), l."reason");
  RETURN jsonb_build_object('statementId', st."id", 'lineId', l."id");
END $f$;

CREATE FUNCTION app_pay_statement_approve(p_statement uuid, p_expected_net integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE st "pay_statements"%ROWTYPE; run "pay_runs"%ROWTYPE; tz text; n integer; num text; rs "PayStatus";
BEGIN
  st := public.pay_statement_gate(p_statement);
  IF st."status" <> 'DRAFT' THEN RAISE EXCEPTION 'pay_statement_invalid_transition: it is already approved' USING ERRCODE = 'PC007'; END IF;
  SELECT * INTO run FROM "pay_runs" r WHERE r."id" = st."payRunId";
  SELECT c."timezone" INTO tz FROM "cities" c WHERE c."id" = st."cityId";
  IF now() < ((run."periodEnd" + 1)::timestamp AT TIME ZONE tz) THEN
    RAISE EXCEPTION 'pay_period_invalid: the period has not ended' USING ERRCODE = 'PC005';
  END IF;

  PERFORM public.pay_run_calculate(run."id");
  SELECT * INTO st FROM "pay_statements" s WHERE s."id" = p_statement;
  IF NOT FOUND THEN RAISE EXCEPTION 'pay_run_changed: net is now 0' USING ERRCODE = 'PC006'; END IF;
  IF st."missingAmountCount" > 0 THEN
    RAISE EXCEPTION 'payout_amount_missing: % job(s) have no agreed amount', st."missingAmountCount" USING ERRCODE = 'PC009';
  END IF;
  IF p_expected_net IS NULL OR st."netMinor" <> p_expected_net THEN
    RAISE EXCEPTION 'pay_run_changed: net is now %', st."netMinor" USING ERRCODE = 'PC006';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "pay_lines" l WHERE l."statementId" = st."id") THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: there is nothing to approve' USING ERRCODE = 'PC007';
  END IF;

  INSERT INTO "company_counters" ("companyId", "key", "last") VALUES (st."companyId", 'pay_statement_number', 1)
    ON CONFLICT ("companyId", "key") DO UPDATE SET "last" = "company_counters"."last" + 1
    RETURNING "last" INTO n;
  num := 'PS-' || CASE WHEN n < 1000000 THEN lpad(n::text, 6, '0') ELSE n::text END;
  UPDATE "pay_statements" SET "status" = 'APPROVED', "number" = num, "approvedAt" = clock_timestamp(), "approvedById" = public.app_user_id() WHERE "id" = st."id";
  rs := public.pay_run_status_sync(run."id");
  PERFORM public.pay_audit(st."cityId", 'UPDATE', 'pay_statement', st."id", jsonb_build_object('status', 'APPROVED', 'number', num, 'netMinor', st."netMinor"));
  RETURN jsonb_build_object('statementId', st."id", 'payRunId', run."id", 'status', 'APPROVED', 'number', num,
    'netMinor', st."netMinor", 'payoutMinor', st."payoutMinor", 'runStatus', rs);
END $f$;

CREATE FUNCTION app_pay_statement_mark_paid(p_statement uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE st "pay_statements"%ROWTYPE; rs "PayStatus";
BEGIN
  st := public.pay_statement_gate(p_statement);
  IF st."status" <> 'APPROVED' THEN
    RAISE EXCEPTION 'pay_statement_invalid_transition: only an approved statement is marked paid' USING ERRCODE = 'PC007';
  END IF;
  UPDATE "pay_statements" SET "status" = 'PAID', "paidAt" = clock_timestamp(), "paidById" = public.app_user_id() WHERE "id" = st."id";
  rs := public.pay_run_status_sync(st."payRunId");
  PERFORM public.pay_audit(st."cityId", 'UPDATE', 'pay_statement', st."id", jsonb_build_object('status', 'PAID', 'number', st."number", 'payoutMinor', st."payoutMinor"));
  RETURN jsonb_build_object('statementId', st."id", 'payRunId', st."payRunId", 'status', 'PAID', 'number', st."number", 'runStatus', rs);
END $f$;

CREATE FUNCTION app_job_payout_set(p_job uuid, p_user uuid, p_amount integer) RETURNS jsonb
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

-- The caller's own APPROVED and PAID statements, shaped as MyPayStatement and nothing more: no rule, rate, base, share count or price.
CREATE FUNCTION app_my_pay_statements(p_statement uuid DEFAULT NULL, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF coalesce(public.app_role(), '') NOT IN ('ADMIN', 'CITY_MANAGER', 'STAFF', 'SUBCONTRACTOR') OR public.app_user_id() IS NULL OR public.app_company_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
      'id', s."id", 'number', s."number", 'status', s."status", 'currency', r."currency"::text,
      'periodStart', to_char(r."periodStart", 'YYYY-MM-DD'), 'periodEnd', to_char(r."periodEnd", 'YYYY-MM-DD'),
      'lines', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'kind', l."kind", 'amountMinor', l."amountMinor", 'jobReference', j."reference", 'serviceName', v."name",
                 'completedAt', public.pay_iso(j."completedAt"), 'reason', l."reason")
               ORDER BY j."completedAt" NULLS LAST, l."kind", l."id")
          FROM "pay_lines" l LEFT JOIN "jobs" j ON j."id" = l."jobId" LEFT JOIN "services" v ON v."id" = j."serviceId"
         WHERE l."statementId" = s."id"), '[]'::jsonb),
      'netMinor', s."netMinor", 'payoutMinor', s."payoutMinor",
      'approvedAt', public.pay_iso(s."approvedAt"), 'paidAt', public.pay_iso(s."paidAt"))
    FROM "pay_statements" s JOIN "pay_runs" r ON r."id" = s."payRunId"
   WHERE s."companyId" = public.app_company_id() AND s."userId" = public.app_user_id() AND s."status" <> 'DRAFT'
     AND (p_statement IS NULL OR s."id" = p_statement)
   ORDER BY r."periodStart" DESC, s."number" DESC
   LIMIT least(greatest(coalesce(p_limit, 50), 0), 100) OFFSET greatest(coalesce(p_offset, 0), 0);
END $f$;

-- ───── 8. grants ─────
REVOKE ALL ON FUNCTION pay_tiers_valid(jsonb), commission_rules_guard(), commission_rules_audit(), commission_earnings_guard(), pay_statements_guard(),
  pay_lines_guard(), job_assignments_payout_guard(), pay_commission_minor("CommissionKind", integer, integer, jsonb, integer),
  pay_due_minor(integer, integer, integer), pay_share_minor(integer, integer, integer), pay_choose_rule(uuid, uuid, "Role", timestamptz), pay_earned_jobs(uuid, uuid, timestamptz),
  pay_job_earners(uuid), pay_job_has_crew(uuid), jobs_pay_facts_capture(), jobs_pay_guard(), job_assignments_crew_guard(), jobs_pay_delete_guard(), jobs_pay_facts_remove(), pay_is_app_session(), pay_snapshot_earnings(uuid, uuid, timestamptz), pay_pending_lines(uuid, uuid, timestamptz),
  pay_carry_sync(uuid), pay_totals_sync(uuid), pay_run_status_sync(uuid), pay_run_calculate(uuid), pay_gate(uuid), pay_statement_gate(uuid),
  pay_audit(uuid, "AuditAction", text, uuid, jsonb, text) FROM PUBLIC;
-- the rules guard runs as the writer (the app role, ADMIN), so that role needs the one helper it calls
GRANT EXECUTE ON FUNCTION pay_tiers_valid(jsonb) TO dispatchly_app;
REVOKE ALL ON FUNCTION app_pay_run_build(uuid, date), app_pay_adjustment_add(uuid, integer, text, text, text), app_pay_adjustment_remove(uuid),
  app_pay_statement_approve(uuid, integer), app_pay_statement_mark_paid(uuid), app_job_payout_set(uuid, uuid, integer),
  app_my_pay_statements(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_pay_run_build(uuid, date), app_pay_adjustment_add(uuid, integer, text, text, text), app_pay_adjustment_remove(uuid),
  app_pay_statement_approve(uuid, integer), app_pay_statement_mark_paid(uuid), app_job_payout_set(uuid, uuid, integer),
  app_my_pay_statements(uuid, integer, integer) TO dispatchly_app;

/* DOWN (manual): pay history is lost (export first).
DROP FUNCTION app_my_pay_statements(uuid, integer, integer), app_job_payout_set(uuid, uuid, integer), app_pay_statement_mark_paid(uuid),
  app_pay_statement_approve(uuid, integer), app_pay_adjustment_remove(uuid), app_pay_adjustment_add(uuid, integer, text, text, text), app_pay_run_build(uuid, date);
DROP TRIGGER job_assignments_crew_guard ON "job_assignments"; DROP TRIGGER jobs_pay_guard ON "jobs"; DROP TRIGGER jobs_pay_facts_capture ON "jobs";
DROP TRIGGER jobs_pay_delete_guard ON "jobs"; DROP TRIGGER jobs_pay_facts_remove ON "jobs";
-- the history writer as 20261214000300 made it
CREATE OR REPLACE FUNCTION job_status_events_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."status" IS NOT DISTINCT FROM OLD."status" THEN RETURN NULL; END IF;
  INSERT INTO "job_status_events" ("id", "companyId", "cityId", "jobId", "fromStatus", "toStatus", "actorId", "at")
  VALUES (gen_random_uuid(), NEW."companyId", NEW."cityId", NEW."id",
          CASE WHEN TG_OP = 'UPDATE' THEN OLD."status" END, NEW."status", app_user_id(),
          CASE WHEN TG_OP = 'INSERT' THEN NEW."createdAt"
               ELSE coalesce(CASE NEW."status" WHEN 'IN_PROGRESS' THEN NEW."startedAt" WHEN 'DONE' THEN NEW."completedAt"
                                               WHEN 'CANCELLED' THEN NEW."cancelledAt" END, NEW."updatedAt") END);
  RETURN NULL;
END $$;

DROP TRIGGER job_assignments_payout_guard ON "job_assignments"; DROP TRIGGER commission_rules_audit ON "commission_rules"; DROP TRIGGER commission_rules_guard ON "commission_rules";
DROP FUNCTION pay_statement_gate(uuid);  -- it returns a pay_statements row
DROP TABLE "job_pay_people", "job_pay_facts", "job_pay_cutover";
DROP FUNCTION jobs_pay_facts_capture(), jobs_pay_guard(), job_assignments_crew_guard(), jobs_pay_delete_guard(), jobs_pay_facts_remove(), pay_is_app_session();
DROP TABLE "pay_adjustment_keys", "pay_run_warnings", "pay_lines", "pay_statements", "pay_runs", "commission_earnings";
DROP FUNCTION pay_audit(uuid, "AuditAction", text, uuid, jsonb, text), pay_gate(uuid), pay_run_calculate(uuid), pay_run_status_sync(uuid),
  pay_totals_sync(uuid), pay_carry_sync(uuid), pay_pending_lines(uuid, uuid, timestamptz), pay_snapshot_earnings(uuid, uuid, timestamptz), pay_job_earners(uuid),
  pay_earned_jobs(uuid, uuid, timestamptz), pay_job_has_crew(uuid), pay_choose_rule(uuid, uuid, "Role", timestamptz), pay_due_minor(integer, integer, integer),
  pay_commission_minor("CommissionKind", integer, integer, jsonb, integer), pay_share_minor(integer, integer, integer), job_assignments_payout_guard(), pay_lines_guard(), pay_statements_guard(),
  commission_earnings_guard(), commission_rules_audit(), commission_rules_guard(), pay_tiers_valid(jsonb);
ALTER TABLE "commission_rules" DROP CONSTRAINT commission_rules_role, DROP COLUMN "usedAt";
DROP INDEX "commission_rules_id_companyId_key";
DROP TYPE "PayRunWarningKind", "PayLineKind", "PayStatus"; */
