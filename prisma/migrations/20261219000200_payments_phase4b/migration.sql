-- Phase 4b: payments (handoff backend -> db 2026-12-19; design docs/PAYMENTS.md sections 4, 9, 14; security review SEC-43 to SEC-50).
--
-- EXPAND ONLY. Nothing the API on main uses changes meaning: every new column is nullable, the API does not write payments yet, and
-- the only data change is the backfill of legacy provider references below (the seed's `pi_demo_N` and `dep_demo_N` values).
--
-- WHAT THIS DOES
--   enum        ReconciliationMismatchKind (10 values, in the order of packages/shared/src/payments.ts).
--   payments    + providerIntentRef, providerUrl, providerExpiresAt, failureCode, reference, createdById, idempotencyKey, requestHash.
--               providerRef is a Stripe Checkout Session id only (CARD, cs_...); the intent is pi_...; a bank or receipt number goes in
--               `reference` and never in providerRef (SEC-46). CHECKs for every shape. Stripe ids are unique ACROSS companies.
--               One open (PENDING) card payment per invoice. Idempotency key unique per (company, creator, key) (SEC-43).
--   refunds     + idempotencyKey, requestHash (same rules); providerRef prefix CHECK with the kind matching the prefix; a refund can
--               never be inserted above what is left to refund (payment row locked in the guard, SEC-50 / refund-vs-refund race).
--   webhook_events  + facts, companyId, cityId, lockedPaymentId, lockedRefundId, lockedTxid. INSERT and UPDATE are REVOKED from the app
--               role: only the definer functions below write it (SEC-44). webhook_events_guard (it exists since 4a) now also freezes facts
--               and makes the new columns set-once.
--   payment_anomalies  new table (+ enum above): what reconciliation shows as a mismatch. No INSERT for the app role, ADMIN resolves once.
--   guards      payments_guard (provider fields set once, amount and currency frozen once a session is attached, intent only with the
--               PENDING -> SUCCEEDED/FAILED move), payments_insert_guard (+ no manual payment while a card link is open), refunds_guard.
--   functions   SECURITY DEFINER, search_path = public, pg_temp, REVOKE ALL FROM PUBLIC, GRANT EXECUTE to dispatchly_app only, own
--               function calls schema-qualified:
--                 app_payment_event_begin / app_payment_event_apply     webhook, NO user context allowed (42501), facts stored and
--                                                                       re-checked, same transaction only (SEC-44, 45, 46, 49)
--                 app_open_card_payment / app_attach_checkout_session / app_close_card_payment
--                                                                       people: who and where on the NAMED target first, then the key (SEC-43)
--                 app_sweep_card_payments                               no context, no ids (SEC-45)
--                 app_refunds_unresolved / app_flag_stale_refunds / app_fail_unresolved_refund
--                                                                       no context: what the sweeper needs for a PENDING refund (SEC-50)
--               plus internal helpers (pay_*): no grant at all, only the definer functions (owner) can call them.
--   indexes     reconciliation and sweeper paths (EXPLAIN in prisma/verify.ts).
--
-- LOCK ORDER (one order everywhere, so the webhook, the link functions and the refund guard cannot deadlock): invoice, then payment, then
-- refund. begin finds the payment unlocked, locks its invoice, then locks the payment.
--
-- ERRORS THE API MAPS (SQLSTATE, message prefix):
--   42501  'not allowed'                                   who/where/target refusals (user functions) and the no-context gate (webhook, sweeper)
--   42501  'payment event ... decision refused: <check>'   apply disagrees with the stored facts (a code defect: answer 500)
--   42501  'payment event <id> was not begun in this transaction'
--   22022/22023 'invalid ...'                              bad shape in a fact or an argument (500 for facts, 400-class for people input)
--   22023  'idempotency key reused'                        same key, other request, target or caller: 422 idempotency_key_reused
--   23514  'invoice <id> is not payable'                   409 invoice_not_payable
--   23514  'invoice <id> has a pending payment ...'        409 invoice_has_pending_payment (also the manual-payment guard)
--   23514  'payment <id> is not ...'                       409 payment_state_conflict
--   23514  'refund of N exceeds ...'                       422 refund_exceeds_payment
--   23505  payments_provider_intent_global_key | refunds_provider_ref_global_key | refunds_companyId_providerRef_key   inside apply: NOOP + DUPLICATE

-- ───── 1. enum ─────
CREATE TYPE "ReconciliationMismatchKind" AS ENUM (
  'AMOUNT_MISMATCH', 'MISSING_PAYMENT', 'ORPHAN_PAYMENT', 'DUPLICATE', 'CURRENCY_MISMATCH',
  'REFUND_UNMATCHED', 'CHARGEBACK', 'OVERPAID', 'STATUS_MISMATCH', 'STALE_PENDING');

-- ───── 2. payments and refunds: columns ─────
ALTER TABLE "payments"
  ADD COLUMN "providerIntentRef" TEXT,
  ADD COLUMN "providerUrl"       TEXT,
  ADD COLUMN "providerExpiresAt" TIMESTAMPTZ(3),
  ADD COLUMN "failureCode"       TEXT,
  ADD COLUMN "reference"         TEXT,
  ADD COLUMN "createdById"       UUID,
  ADD COLUMN "idempotencyKey"    TEXT,
  ADD COLUMN "requestHash"       TEXT;
ALTER TABLE "refunds"
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "requestHash"    TEXT;

-- Backfill of legacy references (before the CHECKs). The 4a seed wrote `pi_demo_N` on CARD rows and `dep_demo_N` on bank rows. The guard is
-- switched off for these two statements only (settled payments freeze providerRef); the migration runs as the owner in one transaction.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "payments" WHERE "method" = 'CARD' AND "providerRef" IS NOT NULL AND "providerRef" !~ '^(cs|pi)_[A-Za-z0-9_]{1,250}$') THEN
    RAISE EXCEPTION 'a CARD payment has a provider reference that is neither a Checkout Session (cs_) nor a PaymentIntent (pi_) id: decide what to do with it before this migration';
  END IF;
  IF EXISTS (SELECT 1 FROM "payments" WHERE "method" <> 'CARD' AND "providerRef" IS NOT NULL
               AND (char_length(btrim("providerRef")) < 1 OR char_length("providerRef") > 100 OR "providerRef" ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'a manual payment has a provider reference that cannot become a reference (empty, over 100 characters or control characters): decide before this migration';
  END IF;
END $$;
ALTER TABLE "payments" DISABLE TRIGGER payments_guard;
UPDATE "payments" SET "providerIntentRef" = "providerRef", "providerRef" = NULL WHERE "method" = 'CARD' AND "providerRef" ~ '^pi_';
UPDATE "payments" SET "reference" = "providerRef", "providerRef" = NULL WHERE "method" <> 'CARD' AND "providerRef" IS NOT NULL;
ALTER TABLE "payments" ENABLE TRIGGER payments_guard;

-- ───── 3. payments and refunds: CHECKs, foreign key, uniqueness ─────
ALTER TABLE "payments"
  ADD CONSTRAINT payments_provider_ref_shape CHECK ("providerRef" IS NULL OR ("method" = 'CARD' AND "providerRef" ~ '^cs_[A-Za-z0-9_]{1,250}$')),
  ADD CONSTRAINT payments_provider_intent_shape CHECK ("providerIntentRef" IS NULL OR ("method" = 'CARD' AND "providerIntentRef" ~ '^pi_[A-Za-z0-9_]{1,250}$')),
  ADD CONSTRAINT payments_provider_url_shape CHECK (
    ("providerUrl" IS NULL) = ("providerExpiresAt" IS NULL)
    AND ("providerUrl" IS NULL OR ("providerRef" IS NOT NULL AND "providerUrl" LIKE 'https://checkout.stripe.com/%'
         AND char_length("providerUrl") <= 2048 AND "providerUrl" !~ '[[:space:][:cntrl:]]'))),
  -- Legacy FAILED rows keep a NULL failureCode (not backfilled: nothing says why they failed). New FAILED rows always carry one.
  ADD CONSTRAINT payments_failure_code CHECK ("failureCode" IS NULL OR ("status" = 'FAILED'
    AND "failureCode" IN ('expired', 'async_failed', 'amount_mismatch', 'currency_mismatch', 'provider_error', 'cancelled'))),
  ADD CONSTRAINT payments_reference_shape CHECK ("reference" IS NULL OR ("method" <> 'CARD'
    AND char_length(btrim("reference")) >= 1 AND char_length("reference") <= 100 AND "reference" !~ '[[:cntrl:]]')),
  ADD CONSTRAINT payments_idempotency_shape CHECK (
    ("idempotencyKey" IS NULL) = ("requestHash" IS NULL)
    AND ("idempotencyKey" IS NULL OR ("createdById" IS NOT NULL AND char_length("idempotencyKey") BETWEEN 8 AND 255
         AND "idempotencyKey" ~ '^[A-Za-z0-9_:.-]+$' AND "requestHash" ~ '^[0-9a-f]{64}$')));
ALTER TABLE "payments" ADD CONSTRAINT "payments_createdById_companyId_fkey"
  FOREIGN KEY ("createdById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "refunds"
  ADD CONSTRAINT refunds_provider_ref_shape CHECK ("providerRef" IS NULL OR (
    "providerRef" ~ '^(re|pyr|dp|du)_[A-Za-z0-9_]{1,250}$'
    AND (("kind" = 'REFUND' AND "providerRef" ~ '^(re|pyr)_') OR ("kind" = 'CHARGEBACK' AND "providerRef" ~ '^(dp|du)_')))),
  ADD CONSTRAINT refunds_idempotency_shape CHECK (
    ("idempotencyKey" IS NULL) = ("requestHash" IS NULL)
    AND ("idempotencyKey" IS NULL OR ("createdById" IS NOT NULL AND char_length("idempotencyKey") BETWEEN 8 AND 255
         AND "idempotencyKey" ~ '^[A-Za-z0-9_:.-]+$' AND "requestHash" ~ '^[0-9a-f]{64}$')));

-- Stripe ids are unique across companies (the old per-company unique indexes stay). A provider id never belongs to two tenants.
CREATE UNIQUE INDEX "payments_provider_ref_global_key"    ON "payments"("providerRef")       WHERE "providerRef" IS NOT NULL;
CREATE UNIQUE INDEX "payments_provider_intent_global_key" ON "payments"("providerIntentRef") WHERE "providerIntentRef" IS NOT NULL;
CREATE UNIQUE INDEX "refunds_provider_ref_global_key"     ON "refunds"("providerRef")        WHERE "providerRef" IS NOT NULL;
-- At most one open card link per invoice.
CREATE UNIQUE INDEX "payments_one_open_card" ON "payments"("invoiceId") WHERE "status" = 'PENDING' AND "method" = 'CARD' AND "invoiceId" IS NOT NULL;
-- SEC-43: a key belongs to the person who sent it, not to the company.
CREATE UNIQUE INDEX "payments_idempotency_key" ON "payments"("companyId", "createdById", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;
CREATE UNIQUE INDEX "refunds_idempotency_key"  ON "refunds"("companyId", "createdById", "idempotencyKey")  WHERE "idempotencyKey" IS NOT NULL;
-- composite parent key so webhook_events and payment_anomalies can point at a refund inside the same company and city
CREATE UNIQUE INDEX "refunds_id_companyId_cityId_key" ON "refunds"("id", "companyId", "cityId");

-- Reconciliation and sweeper access paths.
CREATE INDEX "invoices_issued_city_idx" ON "invoices"("companyId", "cityId", "issuedAt") WHERE "status" <> 'DRAFT';
CREATE INDEX "payments_open_card_idx"   ON "payments"("createdAt") WHERE "status" = 'PENDING' AND "method" = 'CARD';
CREATE INDEX "refunds_pending_idx"      ON "refunds"("createdAt") WHERE "status" = 'PENDING';

-- ───── 4. webhook_events: facts and locks on the row, function-only writes ─────
ALTER TABLE "webhook_events"
  ADD COLUMN "facts"           JSONB,
  ADD COLUMN "companyId"       UUID,
  ADD COLUMN "cityId"          UUID,
  ADD COLUMN "lockedPaymentId" UUID,
  ADD COLUMN "lockedRefundId"  UUID,
  ADD COLUMN "lockedTxid"      BIGINT;
ALTER TABLE "webhook_events"
  -- the table has no writer before this migration (4b is the first); the CHECK is validated, so a stray legacy row stops the migration
  ADD CONSTRAINT webhook_events_facts_shape CHECK ("facts" IS NOT NULL AND jsonb_typeof("facts") = 'object'),
  ADD CONSTRAINT webhook_events_lock_shape CHECK (
    ("lockedPaymentId" IS NULL OR ("companyId" IS NOT NULL AND "cityId" IS NOT NULL AND "lockedTxid" IS NOT NULL))
    AND ("lockedRefundId" IS NULL OR "lockedPaymentId" IS NOT NULL)),
  ADD CONSTRAINT "webhook_events_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "webhook_events_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "webhook_events_lockedPaymentId_fkey" FOREIGN KEY ("lockedPaymentId", "companyId", "cityId")
    REFERENCES "payments"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "webhook_events_lockedRefundId_fkey" FOREIGN KEY ("lockedRefundId", "companyId", "cityId")
    REFERENCES "refunds"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- webhook_events_guard exists since 4a (only processedAt, once). Now: facts never change; company, city, locks and txid are set once.
CREATE OR REPLACE FUNCTION webhook_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW."provider", NEW."eventId", NEW."type", NEW."receivedAt", NEW."facts") IS DISTINCT FROM (OLD."provider", OLD."eventId", OLD."type", OLD."receivedAt", OLD."facts")
     OR (OLD."processedAt" IS NOT NULL AND NEW."processedAt" IS DISTINCT FROM OLD."processedAt") THEN
    RAISE EXCEPTION 'webhook event % is a record: only processedAt can be set, once', OLD."eventId" USING ERRCODE = 'check_violation';
  END IF;
  IF (OLD."companyId" IS NOT NULL AND NEW."companyId" IS DISTINCT FROM OLD."companyId")
     OR (OLD."cityId" IS NOT NULL AND NEW."cityId" IS DISTINCT FROM OLD."cityId")
     OR (OLD."lockedPaymentId" IS NOT NULL AND NEW."lockedPaymentId" IS DISTINCT FROM OLD."lockedPaymentId")
     OR (OLD."lockedRefundId" IS NOT NULL AND NEW."lockedRefundId" IS DISTINCT FROM OLD."lockedRefundId")
     OR (OLD."lockedTxid" IS NOT NULL AND NEW."lockedTxid" IS DISTINCT FROM OLD."lockedTxid") THEN
    RAISE EXCEPTION 'webhook event % is a record: its company, city and locks are set once', OLD."eventId" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- SEC-44: only the definer functions write webhook_events. The SYSTEM INSERT/UPDATE policies go too (no policy, no privilege).
DROP POLICY webhook_events_insert ON "webhook_events";
DROP POLICY webhook_events_update ON "webhook_events";
REVOKE INSERT, UPDATE, DELETE ON "webhook_events" FROM dispatchly_app;

-- ───── 5. payment_anomalies ─────
CREATE TABLE "payment_anomalies" (
  "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
  "companyId"    UUID NOT NULL,
  "cityId"       UUID NOT NULL,
  "invoiceId"    UUID,
  "paymentId"    UUID,
  "refundId"     UUID,
  "kind"         "ReconciliationMismatchKind" NOT NULL,
  "eventId"      TEXT NOT NULL,
  "amountMinor"  INTEGER,
  "detectedAt"   TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  "resolvedAt"   TIMESTAMPTZ(3),
  "resolvedById" UUID,
  "note"         TEXT,
  CONSTRAINT "payment_anomalies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT payment_anomalies_event_shape CHECK (char_length("eventId") BETWEEN 1 AND 255),
  CONSTRAINT payment_anomalies_amount_nonneg CHECK ("amountMinor" IS NULL OR "amountMinor" >= 0),
  CONSTRAINT payment_anomalies_note_shape CHECK ("note" IS NULL OR (char_length(btrim("note")) >= 1 AND char_length("note") <= 500 AND "note" !~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]')),
  CONSTRAINT payment_anomalies_resolved_shape CHECK (("resolvedAt" IS NULL) = ("resolvedById" IS NULL) AND ("resolvedAt" IS NULL) = ("note" IS NULL)),
  CONSTRAINT "payment_anomalies_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_anomalies_cityId_companyId_fkey" FOREIGN KEY ("cityId", "companyId") REFERENCES "cities"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_anomalies_invoiceId_fkey" FOREIGN KEY ("invoiceId", "companyId", "cityId") REFERENCES "invoices"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_anomalies_paymentId_fkey" FOREIGN KEY ("paymentId", "companyId", "cityId") REFERENCES "payments"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_anomalies_refundId_fkey" FOREIGN KEY ("refundId", "companyId", "cityId") REFERENCES "refunds"("id", "companyId", "cityId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_anomalies_resolvedById_fkey" FOREIGN KEY ("resolvedById", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "payment_anomalies_eventId_kind_key" ON "payment_anomalies"("eventId", "kind");
CREATE INDEX "payment_anomalies_company_resolved_invoice_idx" ON "payment_anomalies"("companyId", "resolvedAt", "invoiceId");
CREATE INDEX "payment_anomalies_paymentId_idx" ON "payment_anomalies"("paymentId") WHERE "paymentId" IS NOT NULL;

-- Only resolvedAt, resolvedById and note may change, once, by the caller.
CREATE FUNCTION payment_anomalies_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['resolvedAt', 'resolvedById', 'note']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['resolvedAt', 'resolvedById', 'note']) THEN
    RAISE EXCEPTION 'payment anomaly % is a record: only its resolution can be set', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."resolvedAt" IS NOT NULL AND (NEW."resolvedAt", NEW."resolvedById", NEW."note") IS DISTINCT FROM (OLD."resolvedAt", OLD."resolvedById", OLD."note") THEN
    RAISE EXCEPTION 'payment anomaly % is already resolved and cannot change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."resolvedAt" IS NULL AND NEW."resolvedAt" IS NOT NULL THEN
    NEW."resolvedAt" := now();   -- the server stamps the time
    IF current_user IN ('dispatchly_app', 'dispatchly_api') AND NEW."resolvedById" IS DISTINCT FROM app_user_id() THEN
      RAISE EXCEPTION 'payment anomaly % must be resolved as the signed-in user', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_anomalies_guard BEFORE UPDATE ON "payment_anomalies" FOR EACH ROW EXECUTE FUNCTION payment_anomalies_guard();
CREATE TRIGGER payment_anomalies_no_delete BEFORE DELETE ON "payment_anomalies" FOR EACH ROW EXECUTE FUNCTION legal_record_no_delete();

ALTER TABLE "payment_anomalies" ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_anomalies_select ON "payment_anomalies" FOR SELECT
  USING ("companyId" = app_company_id() AND app_is_manager() AND app_city_ok("cityId"));
-- ADMIN only (SYSTEM is not a person), only while unresolved. No INSERT and no DELETE policy for anyone.
CREATE POLICY payment_anomalies_resolve ON "payment_anomalies" FOR UPDATE
  USING ("companyId" = app_company_id() AND app_role() = 'ADMIN' AND "resolvedAt" IS NULL)
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'ADMIN');
GRANT SELECT ON "payment_anomalies" TO dispatchly_app;
GRANT UPDATE ("resolvedAt", "resolvedById", "note") ON "payment_anomalies" TO dispatchly_app;

-- ───── 6. guards (same signatures, still SECURITY INVOKER) ─────
-- payments_guard: 20261219000100 + (a) a Checkout Session, once attached, freezes amount and currency even while PENDING (SEC-46);
-- (b) providerRef, URL and expiry are set once, together, while PENDING; (c) the intent id is set once, with the PENDING -> SUCCEEDED/FAILED move;
-- (d) failureCode is set once, with the move to FAILED; (e) reference, createdById, idempotencyKey and requestHash never change.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus"; inv_city uuid;
BEGIN
  IF (NEW."id", NEW."companyId", NEW."cityId") IS DISTINCT FROM (OLD."id", OLD."companyId", OLD."cityId") THEN
    RAISE EXCEPTION 'payment % cannot change company or city', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'PENDING'   AND NEW."status" IN ('SUCCEEDED', 'FAILED'))
         OR (OLD."status" = 'SUCCEEDED' AND NEW."status" = 'REFUNDED')
         OR (OLD."status" = 'REFUNDED'  AND NEW."status" = 'SUCCEEDED')) THEN  -- REFUNDED -> SUCCEEDED: a reversed chargeback
      RAISE EXCEPTION 'payment % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'SUCCEEDED' AND OLD."status" = 'PENDING' THEN
      NEW."paidAt" := coalesce(NEW."paidAt", now());
    END IF;
  END IF;
  IF OLD."status" <> 'PENDING' AND
     (NEW."amountMinor", NEW."kind", NEW."method", NEW."currency", NEW."quoteId", NEW."providerRef")
     IS DISTINCT FROM
     (OLD."amountMinor", OLD."kind", OLD."method", OLD."currency", OLD."quoteId", OLD."providerRef") THEN
    RAISE EXCEPTION 'payment % is settled: its amount, kind, method and reference are frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."providerRef" IS NOT NULL AND (NEW."amountMinor", NEW."currency", NEW."providerRef") IS DISTINCT FROM (OLD."amountMinor", OLD."currency", OLD."providerRef") THEN
    RAISE EXCEPTION 'payment % has a Checkout Session: its amount, currency and session are frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."providerRef", NEW."providerUrl", NEW."providerExpiresAt") IS DISTINCT FROM (OLD."providerRef", OLD."providerUrl", OLD."providerExpiresAt") THEN
    IF OLD."providerRef" IS NOT NULL OR OLD."status" <> 'PENDING' OR OLD."method" <> 'CARD'
       OR NEW."providerRef" IS NULL OR NEW."providerUrl" IS NULL OR NEW."providerExpiresAt" IS NULL THEN
      RAISE EXCEPTION 'payment % can only get its Checkout Session, link and expiry once, together, while PENDING', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."providerIntentRef" IS DISTINCT FROM OLD."providerIntentRef" THEN
    IF OLD."providerIntentRef" IS NOT NULL OR OLD."status" <> 'PENDING' OR NEW."status" NOT IN ('SUCCEEDED', 'FAILED') OR OLD."method" <> 'CARD' THEN
      RAISE EXCEPTION 'payment % can only get its PaymentIntent id once, with the move out of PENDING', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."failureCode" IS DISTINCT FROM OLD."failureCode" THEN
    IF OLD."failureCode" IS NOT NULL OR OLD."status" <> 'PENDING' OR NEW."status" <> 'FAILED' THEN
      RAISE EXCEPTION 'payment % can only get its failure code once, with the move to FAILED', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF (NEW."reference", NEW."createdById", NEW."idempotencyKey", NEW."requestHash")
     IS DISTINCT FROM (OLD."reference", OLD."createdById", OLD."idempotencyKey", OLD."requestHash") THEN
    RAISE EXCEPTION 'payment % is a record: its reference, creator and idempotency key never change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."paidAt" IS NOT NULL AND NEW."paidAt" IS DISTINCT FROM OLD."paidAt" THEN
    RAISE EXCEPTION 'payment % is settled: its paid time is frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."refundedMinor" IS DISTINCT FROM OLD."refundedMinor" AND OLD."status" NOT IN ('SUCCEEDED', 'REFUNDED') THEN
    RAISE EXCEPTION 'payment % was not received: it cannot be refunded', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" THEN
    -- NULL -> value exactly once: a deposit carried onto the invoice made from the same quote. Never moved or removed after.
    IF OLD."invoiceId" IS NOT NULL OR NEW."invoiceId" IS NULL THEN
      RAISE EXCEPTION 'payment % is attached to its invoice and cannot be moved', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."quoteId" IS NULL OR NOT EXISTS (
         SELECT 1 FROM "invoices" i WHERE i."id" = NEW."invoiceId" AND i."companyId" = NEW."companyId" AND i."quoteId" = NEW."quoteId") THEN
      RAISE EXCEPTION 'payment % can only be carried onto the invoice made from its own quote', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    -- SEC-42: a payment that never arrived is not carried, and only a DRAFT invoice takes a carried payment (never a SENT or VOID one)
    IF NEW."status" = 'FAILED' THEN
      RAISE EXCEPTION 'payment % failed: it cannot be attached to an invoice', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    SELECT i."status", i."cityId" INTO inv_status, inv_city FROM "invoices" i WHERE i."id" = NEW."invoiceId" FOR SHARE;  -- FOR SHARE: a concurrent void waits for this commit and then sees the payment
    IF inv_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'payment % can only be carried onto a DRAFT invoice, this one is %', OLD."id", inv_status USING ERRCODE = 'check_violation';
    END IF;
    IF inv_city <> NEW."cityId" THEN
      RAISE EXCEPTION 'payment % is in another city than the invoice it is carried onto', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- payments_insert_guard: 20261219000100 (never onto a VOID invoice) + FOR UPDATE instead of FOR SHARE, so a manual payment, a card link and a
-- void on one invoice are serialised (FOR SHARE would let two inserts pass each other) + SEC-46: a manual (non-CARD) payment is refused while a
-- card link is open on the invoice. The message prefix is the one mapDatabaseError turns into 409 invoice_has_pending_payment.
CREATE OR REPLACE FUNCTION payments_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus";
BEGIN
  IF NEW."invoiceId" IS NOT NULL THEN
    SELECT i."status" INTO inv_status FROM "invoices" i WHERE i."id" = NEW."invoiceId" AND i."companyId" = NEW."companyId" FOR UPDATE;
    IF FOUND AND inv_status = 'VOID' THEN
      RAISE EXCEPTION 'payment % can only be carried onto a live invoice, this one is VOID', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
    IF FOUND AND NEW."method" <> 'CARD' AND NEW."status" <> 'FAILED' AND EXISTS (
         SELECT 1 FROM "payments" p WHERE p."invoiceId" = NEW."invoiceId" AND p."status" = 'PENDING' AND p."method" = 'CARD') THEN
      RAISE EXCEPTION 'invoice % has a pending payment: a card link is open, so no manual payment can be recorded until it is paid, expires or is cancelled', NEW."invoiceId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;  -- an unknown invoice is reported by the foreign key (23503)
END $$;

-- refunds_guard: 4a + idempotencyKey/requestHash frozen + on INSERT the payment row is locked and the refund may not exceed what is left
-- (amount minus every PENDING and SUCCEEDED refund and chargeback). Two refunds at once serialise on the payment lock: the second sees the first.
CREATE OR REPLACE FUNCTION refunds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE ps "PaymentStatus"; pamount integer; counted bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p."status", p."amountMinor" INTO ps, pamount FROM "payments" p WHERE p."id" = NEW."paymentId" AND p."companyId" = NEW."companyId" FOR UPDATE;
    IF FOUND AND ps <> 'SUCCEEDED' THEN
      RAISE EXCEPTION 'payment % was not received (or is already refunded in full): nothing to refund', NEW."paymentId" USING ERRCODE = 'check_violation';
    END IF;
    IF FOUND AND NEW."status" IN ('PENDING', 'SUCCEEDED') THEN
      SELECT coalesce(sum(r."amountMinor"), 0) INTO counted FROM "refunds" r WHERE r."paymentId" = NEW."paymentId" AND r."status" IN ('PENDING', 'SUCCEEDED');
      IF NEW."amountMinor" > pamount - counted THEN
        RAISE EXCEPTION 'refund of % exceeds the % left to refund on payment %', NEW."amountMinor", pamount - counted, NEW."paymentId" USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (OLD."status" = 'PENDING' AND NEW."status" IN ('SUCCEEDED', 'FAILED')) THEN
      RAISE EXCEPTION 'refund % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'SUCCEEDED' THEN NEW."succeededAt" := coalesce(NEW."succeededAt", now()); END IF;
  END IF;
  IF (NEW."id", NEW."companyId", NEW."cityId", NEW."paymentId", NEW."kind", NEW."amountMinor", NEW."reason", NEW."createdById", NEW."createdAt", NEW."idempotencyKey", NEW."requestHash")
     IS DISTINCT FROM
     (OLD."id", OLD."companyId", OLD."cityId", OLD."paymentId", OLD."kind", OLD."amountMinor", OLD."reason", OLD."createdById", OLD."createdAt", OLD."idempotencyKey", OLD."requestHash") THEN
    RAISE EXCEPTION 'refund % is a legal record: only its status, provider reference and settled time change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'PENDING' AND (NEW."providerRef", NEW."succeededAt") IS DISTINCT FROM (OLD."providerRef", OLD."succeededAt") THEN
    RAISE EXCEPTION 'refund % is settled and cannot change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ───── 7. internal helpers (no grant: only the definer functions below, which run as the owner, can call them) ─────
CREATE FUNCTION pay_assert_no_context() RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
BEGIN
  -- A correctness gate, not a security boundary (docs/PAYMENTS.md section 4, SEC-45): a user's request transaction and a runAsSystem worker
  -- carry a context and are refused. No gate is ever widened to SYSTEM.
  IF public.app_role() IS NOT NULL OR public.app_company_id() IS NOT NULL OR public.app_user_id() IS NOT NULL
     OR nullif(current_setting('app.city_ids', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

-- ISO-8601 UTC with milliseconds, the way JSON.stringify(new Date()) writes it
CREATE FUNCTION pay_iso(ts timestamptz) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT to_char(ts AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;
-- text -> timestamptz, only for the exact JSON.stringify(Date) shape; NULL when it is anything else
CREATE FUNCTION pay_ts(v text) RETURNS timestamptz LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF v IS NULL OR v !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$' THEN RETURN NULL; END IF;
  RETURN v::timestamptz;
EXCEPTION WHEN others THEN RETURN NULL;
END $$;
-- a JSON number that is an integer in 0..2147483647, else NULL
CREATE FUNCTION pay_minor(j jsonb, k text) RETURNS integer LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE n numeric;
BEGIN
  IF j IS NULL OR jsonb_typeof(j -> k) IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
  n := (j ->> k)::numeric;
  IF n <> trunc(n) OR n < 0 OR n > 2147483647 THEN RETURN NULL; END IF;
  RETURN n::integer;
END $$;
-- a JSON string matching a pattern, else NULL
CREATE FUNCTION pay_text(j jsonb, k text, pat text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN jsonb_typeof(j -> k) = 'string' AND (j ->> k) ~ pat THEN j ->> k END $$;
-- exactly these keys: all of `required`, nothing outside `allowed`
CREATE FUNCTION pay_keys_ok(j jsonb, required text[], allowed text[]) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
DECLARE ks text[];
BEGIN
  IF j IS NULL OR jsonb_typeof(j) <> 'object' THEN RETURN false; END IF;
  SELECT coalesce(array_agg(x), '{}') INTO ks FROM jsonb_object_keys(j) x;
  RETURN ks <@ allowed AND required <@ ks;
END $$;
-- what the API may see of a payment
CREATE FUNCTION pay_json(p "payments") RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object('id', p."id", 'invoiceId', p."invoiceId", 'cityId', p."cityId", 'status', p."status"::text, 'amountMinor', p."amountMinor",
    'currency', p."currency"::text, 'providerRef', p."providerRef", 'providerUrl', p."providerUrl", 'providerExpiresAt', public.pay_iso(p."providerExpiresAt"),
    'failureCode', p."failureCode", 'createdAt', public.pay_iso(p."createdAt")) $$;

-- Recompute an invoice from its payments (the same sum as app_carry_deposits and the deferred check), never moving a DRAFT or VOID invoice,
-- and move its job DONE -> PAID when the invoice became PAID (rule 3). A PAID job is never moved back (D3). Returns the resulting statuses.
CREATE FUNCTION pay_recompute_invoice(p_invoice uuid, p_company uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv "invoices"%ROWTYPE; paid bigint; st "InvoiceStatus"; js "JobStatus";
BEGIN
  SELECT * INTO inv FROM "invoices" WHERE "id" = p_invoice AND "companyId" = p_company FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('invoiceId', NULL, 'invoiceStatus', NULL, 'jobStatus', NULL); END IF;
  IF inv."status" NOT IN ('DRAFT', 'VOID') THEN
    SELECT coalesce(sum(p."amountMinor" - p."refundedMinor"), 0) INTO paid FROM "payments" p WHERE p."invoiceId" = inv."id" AND p."status" IN ('SUCCEEDED', 'REFUNDED');
    st := CASE WHEN paid >= inv."totalMinor" THEN 'PAID' WHEN paid = 0 THEN 'SENT' ELSE 'PART_PAID' END;
    IF paid <> inv."paidMinor" OR st <> inv."status" THEN
      UPDATE "invoices" SET "paidMinor" = paid::integer, "status" = st, "updatedAt" = now() WHERE "id" = inv."id";
      inv."status" := st;
    END IF;
    IF st = 'PAID' AND inv."jobId" IS NOT NULL THEN
      UPDATE "jobs" SET "status" = 'PAID', "updatedAt" = now() WHERE "id" = inv."jobId" AND "companyId" = inv."companyId" AND "status" = 'DONE';
    END IF;
  END IF;
  IF inv."jobId" IS NOT NULL THEN SELECT j."status" INTO js FROM "jobs" j WHERE j."id" = inv."jobId" AND j."companyId" = inv."companyId"; END IF;
  RETURN jsonb_build_object('invoiceId', inv."id", 'invoiceStatus', inv."status"::text, 'jobStatus', js::text);
END $$;

REVOKE ALL ON FUNCTION pay_assert_no_context(), pay_iso(timestamptz), pay_ts(text), pay_minor(jsonb, text), pay_text(jsonb, text, text),
  pay_keys_ok(jsonb, text[], text[]), pay_json("payments"), pay_recompute_invoice(uuid, uuid) FROM PUBLIC;

-- ───── 8. the webhook: begin and apply ─────
-- app_payment_event_begin: validates the normalized facts, inserts the webhook_events row FIRST (ON CONFLICT DO NOTHING = duplicate), finds
-- the target payment (and refund) by the event's own provider reference across companies, locks it, and writes the locked ids, company, city and
-- txid_current() on the row. Company and city come from the stored payment, never from the event. No GUC.
-- A committed row with processedAt NULL (a transaction that began and committed without apply: a code defect) is not a duplicate: it is
-- replaced, so Stripe's retry is never swallowed. Concurrent identical deliveries wait on the primary key; the second sees the first's row.
CREATE FUNCTION app_payment_event_begin(p_provider text, p_event_id text, p_event_type text, p_event jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE
  k text; req text[]; allowed text[]; types text[]; n integer; amt integer; refrefs text; rk "RefundKind"; rref text; hint text;
  pay_id uuid; inv_id uuid; pay "payments"%ROWTYPE; rf "refunds"%ROWTYPE; have_ref boolean := false;
BEGIN
  PERFORM public.pay_assert_no_context();
  IF p_provider IS DISTINCT FROM 'stripe' THEN RAISE EXCEPTION 'invalid payment event: unsupported provider' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event_id IS NULL OR p_event_id !~ '^evt_[A-Za-z0-9_]{1,250}$' THEN RAISE EXCEPTION 'invalid payment event: event id' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event_type IS NULL OR NOT p_event_type = ANY (ARRAY['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
       'checkout.session.expired', 'payment_intent.succeeded', 'payment_intent.payment_failed', 'charge.refunded', 'refund.created', 'refund.updated', 'refund.failed',
       'charge.dispute.created', 'charge.dispute.closed']) THEN
    RAISE EXCEPTION 'invalid payment event: type' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_event IS NULL OR jsonb_typeof(p_event) <> 'object' OR jsonb_typeof(p_event -> 'kind') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'invalid payment event: facts' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  k := p_event ->> 'kind';
  CASE k
    WHEN 'CHECKOUT_PAID'     THEN req := ARRAY['kind', 'sessionId', 'intentId', 'amountMinor', 'currency', 'createdAt']; allowed := req;
                                  types := ARRAY['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
    WHEN 'CHECKOUT_UNPAID'   THEN req := ARRAY['kind', 'sessionId', 'createdAt']; allowed := req;
                                  types := ARRAY['checkout.session.completed', 'checkout.session.async_payment_succeeded'];
    WHEN 'CHECKOUT_FAILED'   THEN req := ARRAY['kind', 'sessionId', 'reason', 'createdAt']; allowed := req;
                                  types := ARRAY['checkout.session.expired', 'checkout.session.async_payment_failed'];
    WHEN 'INTENT_SUCCEEDED'  THEN req := ARRAY['kind', 'intentId', 'amountMinor', 'currency', 'createdAt']; allowed := req;
                                  types := ARRAY['payment_intent.succeeded'];
    WHEN 'INTENT_FAILED'     THEN req := ARRAY['kind', 'intentId', 'createdAt']; allowed := req; types := ARRAY['payment_intent.payment_failed'];
    WHEN 'CHARGE_REFUNDED'   THEN req := ARRAY['kind', 'intentId', 'amountRefundedMinor', 'currency', 'createdAt']; allowed := req; types := ARRAY['charge.refunded'];
    WHEN 'REFUND'            THEN req := ARRAY['kind', 'refundRef', 'intentId', 'amountMinor', 'currency', 'status', 'createdAt']; allowed := req || ARRAY['refundHint'];
                                  types := ARRAY['refund.created', 'refund.updated', 'refund.failed'];
    WHEN 'DISPUTE_OPENED'    THEN req := ARRAY['kind', 'disputeRef', 'intentId', 'amountMinor', 'currency', 'createdAt']; allowed := req; types := ARRAY['charge.dispute.created'];
    WHEN 'DISPUTE_CLOSED'    THEN req := ARRAY['kind', 'disputeRef', 'intentId', 'amountMinor', 'currency', 'outcome', 'createdAt']; allowed := req; types := ARRAY['charge.dispute.closed'];
    ELSE RAISE EXCEPTION 'invalid payment event: kind' USING ERRCODE = 'invalid_parameter_value';
  END CASE;
  IF NOT public.pay_keys_ok(p_event, req, allowed) THEN RAISE EXCEPTION 'invalid payment event: unexpected or missing facts' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF NOT p_event_type = ANY (types) THEN RAISE EXCEPTION 'invalid payment event: type does not fit the kind' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF public.pay_ts(p_event ->> 'createdAt') IS NULL THEN RAISE EXCEPTION 'invalid payment event: createdAt' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'sessionId' AND public.pay_text(p_event, 'sessionId', '^cs_[A-Za-z0-9_]{1,250}$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: sessionId' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'intentId' AND public.pay_text(p_event, 'intentId', '^pi_[A-Za-z0-9_]{1,250}$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: intentId' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'refundRef' AND public.pay_text(p_event, 'refundRef', '^(re|pyr)_[A-Za-z0-9_]{1,250}$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: refundRef' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'disputeRef' AND public.pay_text(p_event, 'disputeRef', '^(dp|du)_[A-Za-z0-9_]{1,250}$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: disputeRef' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'amountMinor' AND public.pay_minor(p_event, 'amountMinor') IS NULL THEN RAISE EXCEPTION 'invalid payment event: amountMinor' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'amountRefundedMinor' AND public.pay_minor(p_event, 'amountRefundedMinor') IS NULL THEN RAISE EXCEPTION 'invalid payment event: amountRefundedMinor' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'currency' AND public.pay_text(p_event, 'currency', '^[A-Z]{3}$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: currency' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'status' AND public.pay_text(p_event, 'status', '^(PENDING|SUCCEEDED|FAILED)$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: status' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'outcome' AND public.pay_text(p_event, 'outcome', '^(LOST|WON)$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: outcome' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_event ? 'reason' AND public.pay_text(p_event, 'reason', '^(expired|async_failed)$') IS NULL THEN RAISE EXCEPTION 'invalid payment event: reason' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF k = 'CHECKOUT_FAILED' AND (p_event ->> 'reason') <> (SELECT CASE WHEN p_event_type = 'checkout.session.expired' THEN 'expired' ELSE 'async_failed' END) THEN
    RAISE EXCEPTION 'invalid payment event: reason does not fit the type' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_event ? 'refundHint' AND jsonb_typeof(p_event -> 'refundHint') <> 'null'
     AND public.pay_text(p_event, 'refundHint', '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$') IS NULL THEN
    RAISE EXCEPTION 'invalid payment event: refundHint' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO "webhook_events" ("provider", "eventId", "type", "facts") VALUES ('stripe', p_event_id, p_event_type, p_event) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 0 THEN
    DELETE FROM "webhook_events" WHERE "provider" = 'stripe' AND "eventId" = p_event_id AND "processedAt" IS NULL;  -- abandoned: never applied
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'duplicate'); END IF;
    INSERT INTO "webhook_events" ("provider", "eventId", "type", "facts") VALUES ('stripe', p_event_id, p_event_type, p_event);
  END IF;

  -- find the payment WITHOUT a lock, lock its invoice, then lock the payment (invoice -> payment -> refund everywhere), then read the snapshot
  IF k IN ('CHECKOUT_PAID', 'CHECKOUT_UNPAID', 'CHECKOUT_FAILED') THEN
    SELECT p."id", p."invoiceId" INTO pay_id, inv_id FROM "payments" p WHERE p."providerRef" = (p_event ->> 'sessionId') AND p."method" = 'CARD' AND p."kind" = 'PAYMENT';
  ELSE
    SELECT p."id", p."invoiceId" INTO pay_id, inv_id FROM "payments" p WHERE p."providerIntentRef" = (p_event ->> 'intentId') AND p."method" = 'CARD' AND p."kind" = 'PAYMENT';
  END IF;
  IF pay_id IS NULL THEN
    UPDATE "webhook_events" SET "processedAt" = now() WHERE "provider" = 'stripe' AND "eventId" = p_event_id;
    RETURN jsonb_build_object('result', 'unknown_target');
  END IF;
  IF inv_id IS NOT NULL THEN PERFORM 1 FROM "invoices" i WHERE i."id" = inv_id FOR UPDATE; END IF;
  SELECT * INTO pay FROM "payments" p WHERE p."id" = pay_id FOR UPDATE;

  IF k IN ('REFUND', 'DISPUTE_OPENED', 'DISPUTE_CLOSED') THEN
    IF k = 'REFUND' THEN rk := 'REFUND'; rref := p_event ->> 'refundRef'; ELSE rk := 'CHARGEBACK'; rref := p_event ->> 'disputeRef'; END IF;
    -- SEC-46: only a refund of THIS payment, of the kind the reference's prefix says
    SELECT * INTO rf FROM "refunds" r WHERE r."paymentId" = pay."id" AND r."companyId" = pay."companyId" AND r."kind" = rk AND r."providerRef" = rref FOR UPDATE;
    have_ref := FOUND;
    hint := CASE WHEN jsonb_typeof(p_event -> 'refundHint') = 'string' THEN p_event ->> 'refundHint' END;
    IF NOT have_ref AND k = 'REFUND' AND hint IS NOT NULL THEN
      SELECT * INTO rf FROM "refunds" r WHERE r."id" = hint::uuid AND r."paymentId" = pay."id" AND r."companyId" = pay."companyId" AND r."kind" = 'REFUND'
         AND r."status" = 'PENDING' AND r."providerRef" IS NULL AND r."amountMinor" = (p_event ->> 'amountMinor')::integer FOR UPDATE;
      have_ref := FOUND;
    END IF;
  END IF;

  UPDATE "webhook_events" SET "companyId" = pay."companyId", "cityId" = pay."cityId", "lockedPaymentId" = pay."id",
         "lockedRefundId" = CASE WHEN have_ref THEN rf."id" END, "lockedTxid" = txid_current()
   WHERE "provider" = 'stripe' AND "eventId" = p_event_id;

  RETURN jsonb_build_object(
    'result', 'found', 'companyId', pay."companyId", 'cityId', pay."cityId", 'paymentId', pay."id",
    'payment', jsonb_build_object('status', pay."status"::text, 'amountMinor', pay."amountMinor", 'refundedMinor', pay."refundedMinor",
                                  'currency', pay."currency"::text, 'providerIntentRef', pay."providerIntentRef"),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('id', r."id", 'kind', r."kind"::text, 'status', r."status"::text, 'amountMinor', r."amountMinor") ORDER BY r."createdAt", r."id")
                           FROM "refunds" r WHERE r."paymentId" = pay."id"), '[]'::jsonb),
    'refund', CASE WHEN have_ref THEN jsonb_build_object('id', rf."id", 'kind', rf."kind"::text, 'status', rf."status"::text, 'amountMinor', rf."amountMinor") END);
END $f$;

-- app_payment_event_apply: acts ONLY on the ids begin locked, in the SAME transaction (txid_current()), and re-checks the decision against the
-- stored facts and the locked rows. Any disagreement is 42501 'payment event decision refused: <check>' (a code defect in the caller).
CREATE FUNCTION app_payment_event_apply(p_event_id text, p_decision jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE
  ev "webhook_events"%ROWTYPE; f jsonb; fk text; f_amt integer; f_created timestamptz; f_cur text;
  d jsonb := p_decision; act text; an jsonb; an_kind text; an_amt integer; have_anomaly boolean := false;
  pay "payments"%ROWTYPE; rf "refunds"%ROWTYPE; have_ref boolean := false; inv "invoices"%ROWTYPE;
  amt integer; st text; settled timestamptz; pending bigint; refunded_new bigint; new_ref uuid; res jsonb := '{}'::jsonb; fc text;
  rk text; pref text; keys_ok boolean; cname text;
BEGIN
  PERFORM public.pay_assert_no_context();
  SELECT * INTO ev FROM "webhook_events" w WHERE w."provider" = 'stripe' AND w."eventId" = p_event_id AND w."processedAt" IS NULL AND w."lockedTxid" = txid_current() FOR UPDATE;
  IF NOT FOUND OR ev."lockedPaymentId" IS NULL THEN
    RAISE EXCEPTION 'payment event % was not begun in this transaction', coalesce(p_event_id, '?') USING ERRCODE = 'insufficient_privilege';
  END IF;
  f := ev."facts"; fk := f ->> 'kind'; f_created := public.pay_ts(f ->> 'createdAt'); f_amt := public.pay_minor(f, 'amountMinor'); f_cur := f ->> 'currency';
  IF d IS NULL OR jsonb_typeof(d) <> 'object' OR jsonb_typeof(d -> 'action') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'payment event % decision refused: shape', p_event_id USING ERRCODE = 'insufficient_privilege';
  END IF;
  act := d ->> 'action';
  -- the keys each action may carry (nothing else is read or stored)
  keys_ok := CASE act
      WHEN 'NOOP'              THEN public.pay_keys_ok(d, ARRAY['action', 'reason'], ARRAY['action', 'reason', 'anomaly'])
      WHEN 'PAYMENT_SUCCEEDED' THEN public.pay_keys_ok(d, ARRAY['action', 'intentId', 'paidAt'], ARRAY['action', 'intentId', 'paidAt', 'anomaly'])
      WHEN 'PAYMENT_FAILED'    THEN public.pay_keys_ok(d, ARRAY['action', 'failureCode'], ARRAY['action', 'failureCode', 'intentId', 'anomaly'])
      WHEN 'REFUND_INSERT'     THEN public.pay_keys_ok(d, ARRAY['action', 'kind', 'status', 'amountMinor', 'providerRef', 'settledAt'], ARRAY['action', 'kind', 'status', 'amountMinor', 'providerRef', 'settledAt', 'anomaly'])
      WHEN 'REFUND_SETTLE'     THEN public.pay_keys_ok(d, ARRAY['action', 'status', 'providerRef', 'settledAt'], ARRAY['action', 'status', 'providerRef', 'settledAt', 'anomaly'])
      ELSE false END;
  IF NOT keys_ok THEN
    RAISE EXCEPTION 'payment event % decision refused: action or keys', p_event_id USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- the anomaly, if any: a ReconciliationMismatchKind, and an amount that is null or the event's own amount
  an := d -> 'anomaly';
  IF an IS NOT NULL AND jsonb_typeof(an) <> 'null' THEN
    have_anomaly := true;
    IF NOT public.pay_keys_ok(an, ARRAY['kind'], ARRAY['kind', 'amountMinor']) THEN RAISE EXCEPTION 'payment event % decision refused: anomaly shape', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    an_kind := an ->> 'kind';
    IF an_kind IS NULL OR NOT an_kind = ANY (enum_range(NULL::"ReconciliationMismatchKind")::text[]) THEN
      RAISE EXCEPTION 'payment event % decision refused: anomaly kind', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF an ? 'amountMinor' AND jsonb_typeof(an -> 'amountMinor') <> 'null' THEN
      an_amt := public.pay_minor(an, 'amountMinor');
      IF an_amt IS NULL OR f_amt IS NULL OR an_amt <> f_amt THEN RAISE EXCEPTION 'payment event % decision refused: anomaly amount', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    END IF;
  END IF;

  -- lock order: invoice, payment, refund (begin already holds them in this transaction; these re-reads take no new wait)
  SELECT * INTO pay FROM "payments" p WHERE p."id" = ev."lockedPaymentId" AND p."companyId" = ev."companyId";
  IF pay."invoiceId" IS NOT NULL THEN SELECT * INTO inv FROM "invoices" i WHERE i."id" = pay."invoiceId" AND i."companyId" = pay."companyId" FOR UPDATE; END IF;
  SELECT * INTO pay FROM "payments" p WHERE p."id" = ev."lockedPaymentId" FOR UPDATE;
  IF ev."lockedRefundId" IS NOT NULL THEN SELECT * INTO rf FROM "refunds" r WHERE r."id" = ev."lockedRefundId" AND r."paymentId" = pay."id" FOR UPDATE; have_ref := FOUND; END IF;

  -- the writes run in a sub-block: a unique violation on a Stripe id we already hold (the same intent or refund reference on another row) rolls the
  -- sub-block back and becomes NOOP + a DUPLICATE anomaly, so Stripe is answered 200 and does not retry for ever. Any other violation still raises.
  BEGIN
  IF act = 'NOOP' THEN
    IF NOT (d ->> 'reason') = ANY (ARRAY['unknown_target', 'already_applied', 'stale_event', 'awaiting_async', 'attempt_failed', 'informational']) THEN
      RAISE EXCEPTION 'payment event % decision refused: noop reason', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;

  ELSIF act = 'PAYMENT_SUCCEEDED' THEN
    IF fk IS DISTINCT FROM 'CHECKOUT_PAID' THEN RAISE EXCEPTION 'payment event % decision refused: event is not a paid checkout', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF pay."status" <> 'PENDING' OR pay."method" <> 'CARD' OR pay."kind" <> 'PAYMENT' OR pay."providerRef" IS DISTINCT FROM (f ->> 'sessionId') THEN
      RAISE EXCEPTION 'payment event % decision refused: payment is not the pending card payment of this session', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF f_amt IS DISTINCT FROM pay."amountMinor" THEN RAISE EXCEPTION 'payment event % decision refused: amount differs from the stored payment', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF f_cur IS DISTINCT FROM 'PHP' OR pay."currency" <> 'PHP' THEN RAISE EXCEPTION 'payment event % decision refused: currency is not PHP on both sides', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF (d ->> 'intentId') IS DISTINCT FROM (f ->> 'intentId') THEN RAISE EXCEPTION 'payment event % decision refused: intent differs from the event', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF public.pay_ts(d ->> 'paidAt') IS DISTINCT FROM f_created THEN RAISE EXCEPTION 'payment event % decision refused: paidAt is not the event time', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF have_anomaly THEN RAISE EXCEPTION 'payment event % decision refused: a credit carries no anomaly', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF inv."id" IS NULL OR inv."status" NOT IN ('SENT', 'PART_PAID') OR inv."currency" <> 'PHP' THEN
      RAISE EXCEPTION 'payment event % decision refused: invoice is not open for payment', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE "payments" SET "status" = 'SUCCEEDED', "providerIntentRef" = d ->> 'intentId', "paidAt" = f_created, "updatedAt" = now() WHERE "id" = pay."id";
    res := public.pay_recompute_invoice(pay."invoiceId", pay."companyId");

  ELSIF act = 'PAYMENT_FAILED' THEN
    fc := d ->> 'failureCode';
    IF pay."status" <> 'PENDING' OR pay."method" <> 'CARD' OR pay."kind" <> 'PAYMENT' OR pay."providerRef" IS DISTINCT FROM (f ->> 'sessionId') THEN
      RAISE EXCEPTION 'payment event % decision refused: payment is not the pending card payment of this session', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF fk = 'CHECKOUT_FAILED' THEN
      IF fc IS DISTINCT FROM (f ->> 'reason') OR (d ? 'intentId' AND jsonb_typeof(d -> 'intentId') <> 'null') OR have_anomaly THEN
        RAISE EXCEPTION 'payment event % decision refused: failure code or intent does not fit the closing event', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF fk = 'CHECKOUT_PAID' THEN
      IF (d ->> 'intentId') IS DISTINCT FROM (f ->> 'intentId') OR NOT have_anomaly THEN
        RAISE EXCEPTION 'payment event % decision refused: a rejected payment carries the event intent and an anomaly', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF NOT ((fc = 'amount_mismatch' AND f_amt <> pay."amountMinor" AND an_kind = 'AMOUNT_MISMATCH')
           OR (fc = 'currency_mismatch' AND f_cur <> 'PHP' AND an_kind = 'CURRENCY_MISMATCH')) THEN
        RAISE EXCEPTION 'payment event % decision refused: the stored facts show no such mismatch', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSE
      RAISE EXCEPTION 'payment event % decision refused: event cannot fail a payment', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    UPDATE "payments" SET "status" = 'FAILED', "failureCode" = fc, "providerIntentRef" = d ->> 'intentId', "updatedAt" = now() WHERE "id" = pay."id";
    res := jsonb_build_object('invoiceId', inv."id", 'invoiceStatus', inv."status"::text, 'jobStatus', NULL);

  ELSIF act = 'REFUND_INSERT' THEN
    amt := public.pay_minor(d, 'amountMinor'); st := d ->> 'status'; rk := d ->> 'kind'; pref := d ->> 'providerRef'; settled := public.pay_ts(d ->> 'settledAt');
    IF have_ref THEN RAISE EXCEPTION 'payment event % decision refused: a refund is already stored for this event', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF pay."status" <> 'SUCCEEDED' THEN RAISE EXCEPTION 'payment event % decision refused: payment is not SUCCEEDED', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF f_cur IS DISTINCT FROM 'PHP' OR pay."currency" <> 'PHP' THEN RAISE EXCEPTION 'payment event % decision refused: currency is not PHP on both sides', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF amt IS NULL OR f_amt IS NULL OR amt <> f_amt OR amt < 1 THEN RAISE EXCEPTION 'payment event % decision refused: amount differs from the event', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    SELECT coalesce(sum(r."amountMinor"), 0) INTO pending FROM "refunds" r WHERE r."paymentId" = pay."id" AND r."status" = 'PENDING';
    IF amt > pay."amountMinor" - pay."refundedMinor" - pending THEN RAISE EXCEPTION 'payment event % decision refused: more than is left to refund', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF rk = 'REFUND' THEN
      IF fk IS DISTINCT FROM 'REFUND' OR pref IS DISTINCT FROM (f ->> 'refundRef') OR st IS DISTINCT FROM (f ->> 'status') THEN
        RAISE EXCEPTION 'payment event % decision refused: reference or status is not the refund event''s', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSIF rk = 'CHARGEBACK' THEN
      IF pref IS DISTINCT FROM (f ->> 'disputeRef')
         OR NOT ((fk = 'DISPUTE_OPENED' AND st = 'PENDING') OR (fk = 'DISPUTE_CLOSED' AND (f ->> 'outcome') = 'LOST' AND st = 'SUCCEEDED')) THEN
        RAISE EXCEPTION 'payment event % decision refused: reference or status is not the dispute event''s', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSE
      RAISE EXCEPTION 'payment event % decision refused: refund kind', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    -- SEC-49: settledAt is the event time for a SUCCEEDED row and null otherwise
    IF st = 'SUCCEEDED' THEN
      IF settled IS DISTINCT FROM f_created THEN RAISE EXCEPTION 'payment event % decision refused: settledAt is not the event time', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    ELSIF jsonb_typeof(d -> 'settledAt') <> 'null' THEN
      RAISE EXCEPTION 'payment event % decision refused: settledAt on an unsettled refund', p_event_id USING ERRCODE = 'insufficient_privilege';
    END IF;
    new_ref := gen_random_uuid();
    INSERT INTO "refunds" ("id", "companyId", "cityId", "paymentId", "kind", "status", "amountMinor", "providerRef", "succeededAt")
      VALUES (new_ref, pay."companyId", pay."cityId", pay."id", rk::"RefundKind", st::"RefundStatus", amt, pref, CASE WHEN st = 'SUCCEEDED' THEN f_created END);

  ELSIF act = 'REFUND_SETTLE' THEN
    st := d ->> 'status'; pref := d ->> 'providerRef'; settled := public.pay_ts(d ->> 'settledAt');
    IF NOT have_ref OR rf."status" <> 'PENDING' THEN RAISE EXCEPTION 'payment event % decision refused: no pending refund is locked', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF st NOT IN ('SUCCEEDED', 'FAILED') THEN RAISE EXCEPTION 'payment event % decision refused: settle status', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF f_cur IS DISTINCT FROM 'PHP' OR pay."currency" <> 'PHP' THEN RAISE EXCEPTION 'payment event % decision refused: currency is not PHP on both sides', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF settled IS DISTINCT FROM f_created THEN RAISE EXCEPTION 'payment event % decision refused: settledAt is not the event time', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    IF rf."kind" = 'REFUND' THEN
      IF fk IS DISTINCT FROM 'REFUND' OR st IS DISTINCT FROM (f ->> 'status') OR pref IS DISTINCT FROM (f ->> 'refundRef') OR f_amt IS DISTINCT FROM rf."amountMinor" THEN
        RAISE EXCEPTION 'payment event % decision refused: status, reference or amount is not the refund event''s', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSE
      IF fk IS DISTINCT FROM 'DISPUTE_CLOSED' OR pref IS DISTINCT FROM (f ->> 'disputeRef')
         OR NOT (((f ->> 'outcome') = 'LOST' AND st = 'SUCCEEDED') OR ((f ->> 'outcome') = 'WON' AND st = 'FAILED')) THEN
        RAISE EXCEPTION 'payment event % decision refused: outcome, status or reference is not the dispute event''s', p_event_id USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
    IF rf."providerRef" IS NOT NULL AND rf."providerRef" <> pref THEN RAISE EXCEPTION 'payment event % decision refused: the refund already has another reference', p_event_id USING ERRCODE = 'insufficient_privilege'; END IF;
    UPDATE "refunds" SET "status" = st::"RefundStatus", "providerRef" = pref, "succeededAt" = CASE WHEN st = 'SUCCEEDED' THEN f_created END WHERE "id" = rf."id";
    new_ref := rf."id";
  END IF;

  -- money recompute after a SUCCEEDED refund row: payment.refundedMinor = sum of SUCCEEDED refunds, then the invoice (and a PAID job never goes back)
  IF act IN ('REFUND_INSERT', 'REFUND_SETTLE') AND st = 'SUCCEEDED' THEN
    SELECT coalesce(sum(r."amountMinor"), 0) INTO refunded_new FROM "refunds" r WHERE r."paymentId" = pay."id" AND r."status" = 'SUCCEEDED';
    UPDATE "payments" SET "refundedMinor" = refunded_new::integer,
           "status" = CASE WHEN refunded_new = "amountMinor" AND refunded_new > 0 THEN 'REFUNDED'::"PaymentStatus" ELSE 'SUCCEEDED'::"PaymentStatus" END, "updatedAt" = now()
     WHERE "id" = pay."id";
    res := public.pay_recompute_invoice(pay."invoiceId", pay."companyId");
  ELSIF act IN ('REFUND_INSERT', 'REFUND_SETTLE') THEN
    res := jsonb_build_object('invoiceId', inv."id", 'invoiceStatus', inv."status"::text, 'jobStatus', NULL);
  ELSIF act = 'NOOP' THEN
    res := jsonb_build_object('invoiceId', inv."id", 'invoiceStatus', inv."status"::text, 'jobStatus', NULL);
  END IF;

  IF have_anomaly THEN
    INSERT INTO "payment_anomalies" ("companyId", "cityId", "invoiceId", "paymentId", "refundId", "kind", "eventId", "amountMinor")
      VALUES (pay."companyId", pay."cityId", pay."invoiceId", pay."id", coalesce(new_ref, CASE WHEN have_ref THEN rf."id" END), an_kind::"ReconciliationMismatchKind", p_event_id, an_amt);
  END IF;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS cname = CONSTRAINT_NAME;
    IF cname IS NULL OR cname NOT IN ('payments_provider_intent_global_key', 'refunds_provider_ref_global_key', 'refunds_companyId_providerRef_key') THEN RAISE; END IF;
    INSERT INTO "payment_anomalies" ("companyId", "cityId", "invoiceId", "paymentId", "kind", "eventId")
      VALUES (pay."companyId", pay."cityId", pay."invoiceId", pay."id", 'DUPLICATE', p_event_id) ON CONFLICT ("eventId", "kind") DO NOTHING;
    UPDATE "webhook_events" SET "processedAt" = now() WHERE "provider" = 'stripe' AND "eventId" = p_event_id;
    RETURN jsonb_build_object('result', 'applied', 'action', 'NOOP', 'paymentId', pay."id", 'refundId', NULL, 'invoiceId', inv."id", 'invoiceStatus', inv."status"::text, 'jobStatus', NULL);
  END;
  UPDATE "webhook_events" SET "processedAt" = now() WHERE "provider" = 'stripe' AND "eventId" = p_event_id;
  RETURN jsonb_build_object('result', 'applied', 'action', act, 'paymentId', pay."id", 'refundId', coalesce(new_ref, CASE WHEN have_ref THEN rf."id" END)) || coalesce(res, '{}'::jsonb);
END $f$;

-- ───── 9. functions for people (SEC-43): who and where on the NAMED target first, then the key ─────
-- Every refusal about who you are or what you may see is 42501 'not allowed' (the app_carry_deposits wording), so "not yours" and "does not exist"
-- look the same. The key lookup is filtered by company AND creator; a found row is returned only for the same hash and the same target.
CREATE FUNCTION app_open_card_payment(p_invoice uuid, p_idempotency_key text, p_request_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE inv "invoices"%ROWTYPE; city uuid; hit "payments"%ROWTYPE; open_p "payments"%ROWTYPE; have_open boolean; due integer; new_p "payments"%ROWTYPE;
        left_ms bigint; closed uuid := NULL; grace constant interval := interval '5 minutes';
BEGIN
  IF public.app_role() IS NULL OR public.app_role() NOT IN ('ADMIN', 'CITY_MANAGER') OR public.app_company_id() IS NULL OR public.app_user_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT i."cityId" INTO city FROM "invoices" i WHERE i."id" = p_invoice AND i."companyId" = public.app_company_id();   -- no lock until the caller is known to be allowed
  IF NOT FOUND OR NOT public.app_city_ok(city) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_idempotency_key IS NULL OR char_length(p_idempotency_key) NOT BETWEEN 8 AND 255 OR p_idempotency_key !~ '^[A-Za-z0-9_:.-]+$' OR p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid idempotency key or request hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO inv FROM "invoices" i WHERE i."id" = p_invoice AND i."companyId" = public.app_company_id() FOR UPDATE;
  SELECT * INTO hit FROM "payments" p WHERE p."companyId" = public.app_company_id() AND p."createdById" = public.app_user_id() AND p."idempotencyKey" = p_idempotency_key;
  IF FOUND THEN
    IF hit."requestHash" IS DISTINCT FROM p_request_hash OR hit."invoiceId" IS DISTINCT FROM p_invoice THEN
      RAISE EXCEPTION 'idempotency key reused' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    RETURN jsonb_build_object('action', 'REPLAY', 'closedPaymentId', NULL, 'payment', public.pay_json(hit));
  END IF;
  IF inv."status" NOT IN ('SENT', 'PART_PAID') OR inv."totalMinor" - inv."paidMinor" <= 0 THEN
    RAISE EXCEPTION 'invoice % is not payable', p_invoice USING ERRCODE = 'check_violation';
  END IF;
  due := inv."totalMinor" - inv."paidMinor";
  SELECT * INTO open_p FROM "payments" p WHERE p."invoiceId" = p_invoice AND p."status" = 'PENDING' AND p."method" = 'CARD' FOR UPDATE;
  have_open := FOUND;
  IF have_open THEN
    -- the same plan as paymentLinkPlan in packages/shared
    IF open_p."providerExpiresAt" IS NULL THEN
      IF now() - open_p."createdAt" > grace THEN
        UPDATE "payments" SET "status" = 'FAILED', "failureCode" = 'provider_error', "updatedAt" = now() WHERE "id" = open_p."id"; closed := open_p."id";
      ELSE
        RAISE EXCEPTION 'invoice % has a pending payment: a card link is being made, try again in a few minutes', p_invoice USING ERRCODE = 'check_violation';
      END IF;
    ELSIF open_p."providerExpiresAt" - now() >= interval '10 minutes' THEN
      RETURN jsonb_build_object('action', 'REUSE', 'closedPaymentId', NULL, 'payment', public.pay_json(open_p));
    ELSIF now() - open_p."providerExpiresAt" > grace THEN
      UPDATE "payments" SET "status" = 'FAILED', "failureCode" = 'expired', "updatedAt" = now() WHERE "id" = open_p."id"; closed := open_p."id";
    ELSE
      RAISE EXCEPTION 'invoice % has a pending payment: the open link is about to expire, try again in a few minutes', p_invoice USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- the amount is computed HERE from the locked invoice; there is no amount parameter
  INSERT INTO "payments" ("id", "companyId", "cityId", "invoiceId", "kind", "status", "method", "amountMinor", "currency", "createdById", "idempotencyKey", "requestHash", "updatedAt")
    VALUES (gen_random_uuid(), inv."companyId", inv."cityId", inv."id", 'PAYMENT', 'PENDING', 'CARD', due, 'PHP', public.app_user_id(), p_idempotency_key, p_request_hash, now())
    RETURNING * INTO new_p;
  RETURN jsonb_build_object('action', 'CREATE', 'closedPaymentId', closed, 'payment', public.pay_json(new_p));
END $f$;

CREATE FUNCTION app_attach_checkout_session(p_payment uuid, p_session_id text, p_url text, p_expires_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE target "payments"%ROWTYPE; pay "payments"%ROWTYPE;
BEGIN
  IF public.app_role() IS NULL OR public.app_role() NOT IN ('ADMIN', 'CITY_MANAGER') OR public.app_company_id() IS NULL OR public.app_user_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO target FROM "payments" p WHERE p."id" = p_payment AND p."companyId" = public.app_company_id();
  IF NOT FOUND OR NOT public.app_city_ok(target."cityId") THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_session_id IS NULL OR p_session_id !~ '^cs_[A-Za-z0-9_]{1,250}$' THEN RAISE EXCEPTION 'invalid checkout session id' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF p_url IS NULL OR p_url NOT LIKE 'https://checkout.stripe.com/%' OR char_length(p_url) > 2048 OR p_url ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid checkout url' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_expires_at IS NULL OR NOT (now() < p_expires_at AND p_expires_at <= now() + interval '24 hours 5 minutes') THEN
    RAISE EXCEPTION 'invalid checkout expiry' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO pay FROM "payments" p WHERE p."id" = p_payment FOR UPDATE;
  IF pay."status" = 'PENDING' AND pay."method" = 'CARD' AND pay."kind" = 'PAYMENT' AND pay."providerRef" = p_session_id THEN
    RETURN jsonb_build_object('attached', false, 'payment', public.pay_json(pay));    -- the same attach again (a retry): nothing changes
  END IF;
  IF pay."status" <> 'PENDING' OR pay."method" <> 'CARD' OR pay."kind" <> 'PAYMENT' OR pay."providerRef" IS NOT NULL THEN
    RAISE EXCEPTION 'payment % is not an open card payment waiting for its session', p_payment USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "payments" SET "providerRef" = p_session_id, "providerUrl" = p_url, "providerExpiresAt" = p_expires_at, "updatedAt" = now() WHERE "id" = p_payment RETURNING * INTO pay;
  RETURN jsonb_build_object('attached', true, 'payment', public.pay_json(pay));
END $f$;

CREATE FUNCTION app_close_card_payment(p_payment uuid, p_failure_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE target "payments"%ROWTYPE; pay "payments"%ROWTYPE;
BEGIN
  IF public.app_role() IS NULL OR public.app_role() NOT IN ('ADMIN', 'CITY_MANAGER') OR public.app_company_id() IS NULL OR public.app_user_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO target FROM "payments" p WHERE p."id" = p_payment AND p."companyId" = public.app_company_id();
  IF NOT FOUND OR NOT public.app_city_ok(target."cityId") THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege'; END IF;
  IF p_failure_code IS NULL OR p_failure_code NOT IN ('provider_error', 'cancelled', 'expired') THEN RAISE EXCEPTION 'invalid failure code' USING ERRCODE = 'invalid_parameter_value'; END IF;
  SELECT * INTO pay FROM "payments" p WHERE p."id" = p_payment FOR UPDATE;
  IF pay."method" <> 'CARD' OR pay."kind" <> 'PAYMENT' THEN RAISE EXCEPTION 'payment % is not a card payment', p_payment USING ERRCODE = 'check_violation'; END IF;
  IF pay."status" = 'FAILED' AND pay."failureCode" = p_failure_code THEN RETURN jsonb_build_object('closed', false, 'payment', public.pay_json(pay)); END IF;  -- a retry
  IF pay."status" <> 'PENDING' THEN RAISE EXCEPTION 'payment % is not open: it is %', p_payment, pay."status" USING ERRCODE = 'check_violation'; END IF;
  UPDATE "payments" SET "status" = 'FAILED', "failureCode" = p_failure_code, "updatedAt" = now() WHERE "id" = p_payment RETURNING * INTO pay;
  RETURN jsonb_build_object('closed', true, 'payment', public.pay_json(pay));
END $f$;

-- ───── 10. the sweepers: no context at all, no ids from the caller (SEC-45, SEC-50) ─────
-- p_now is clamped to the database clock: a caller cannot age things by passing a later time. SKIP LOCKED: never waits behind the webhook.
CREATE FUNCTION app_sweep_card_payments(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE n integer; t timestamptz;
BEGIN
  PERFORM public.pay_assert_no_context();
  t := least(coalesce(p_now, now()), now());
  WITH due AS (
    SELECT p."id" FROM "payments" p
     WHERE p."status" = 'PENDING' AND p."method" = 'CARD' AND p."kind" = 'PAYMENT' AND p."providerRef" IS NULL AND p."createdAt" < t - interval '5 minutes'
     ORDER BY p."createdAt" LIMIT 500 FOR UPDATE SKIP LOCKED)
  UPDATE "payments" p SET "status" = 'FAILED', "failureCode" = 'provider_error', "updatedAt" = now() FROM due WHERE p."id" = due."id";
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;

-- SEC-50, what the sweeper needs for a card refund that has no Stripe reference yet (the request timed out, or never reached Stripe).
-- 1. app_refunds_unresolved: the PENDING REFUND rows older than 1 hour without a provider reference, on a card payment that has its intent.
--    The sweeper asks Stripe (refunds.list by payment_intent), matches metadata.dispatchly_refund_id, and feeds the real event through begin/apply
--    (the hint finds the refund: same payment, PENDING, no reference, same amount). "recallable" = still younger than 23 hours: only then may the
--    API call refunds.create again with the same Idempotency-Key (Stripe forgets keys after about 24 hours).
CREATE FUNCTION app_refunds_unresolved(p_now timestamptz, p_limit integer DEFAULT 50)
RETURNS TABLE ("refundId" uuid, "paymentIntent" text, "amountMinor" integer, "createdAt" timestamptz, "ageMinutes" integer, "recallable" boolean)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $f$
DECLARE t timestamptz;
BEGIN
  PERFORM public.pay_assert_no_context();
  t := least(coalesce(p_now, now()), now());
  RETURN QUERY
    SELECT r."id", p."providerIntentRef", r."amountMinor", r."createdAt", (extract(epoch FROM (t - r."createdAt")) / 60)::integer, (t - r."createdAt") < interval '23 hours'
      FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId" AND p."companyId" = r."companyId"
     WHERE r."status" = 'PENDING' AND r."kind" = 'REFUND' AND r."providerRef" IS NULL AND r."createdAt" < t - interval '1 hour'
       AND p."method" = 'CARD' AND p."providerIntentRef" IS NOT NULL
     ORDER BY r."createdAt" LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
END $f$;
-- 2. app_flag_stale_refunds: every PENDING REFUND older than 24 hours becomes one REFUND_UNMATCHED anomaly for reconciliation (once: the
--    synthetic eventId 'sweep:refund:<id>' makes it idempotent). Returns how many were newly flagged.
CREATE FUNCTION app_flag_stale_refunds(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE n integer; t timestamptz;
BEGIN
  PERFORM public.pay_assert_no_context();
  t := least(coalesce(p_now, now()), now());
  INSERT INTO "payment_anomalies" ("companyId", "cityId", "invoiceId", "paymentId", "refundId", "kind", "eventId", "amountMinor")
    SELECT r."companyId", r."cityId", p."invoiceId", p."id", r."id", 'REFUND_UNMATCHED', 'sweep:refund:' || r."id"::text, r."amountMinor"
      FROM "refunds" r JOIN "payments" p ON p."id" = r."paymentId" AND p."companyId" = r."companyId"
     WHERE r."status" = 'PENDING' AND r."kind" = 'REFUND' AND r."createdAt" < t - interval '24 hours'
     ORDER BY r."createdAt" LIMIT 500
    ON CONFLICT ("eventId", "kind") DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $f$;
-- 3. app_fail_unresolved_refund: call ONLY after Stripe has no refund for it. The database enforces what it can: PENDING, a REFUND, no provider
--    reference, 24 hours old. Returns true when it moved the refund to FAILED. (A refund Stripe did make later arrives as an event on a FAILED row:
--    the state machine answers NOOP + REFUND_UNMATCHED.)
CREATE FUNCTION app_fail_unresolved_refund(p_refund uuid, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE t timestamptz; pid uuid; inv uuid; rf "refunds"%ROWTYPE;
BEGIN
  PERFORM public.pay_assert_no_context();
  t := least(coalesce(p_now, now()), now());
  SELECT r."paymentId" INTO pid FROM "refunds" r WHERE r."id" = p_refund;
  IF pid IS NULL THEN RETURN false; END IF;
  SELECT p."invoiceId" INTO inv FROM "payments" p WHERE p."id" = pid;
  IF inv IS NOT NULL THEN PERFORM 1 FROM "invoices" i WHERE i."id" = inv FOR UPDATE; END IF;   -- invoice -> payment -> refund, like everything else
  PERFORM 1 FROM "payments" p WHERE p."id" = pid FOR UPDATE;
  SELECT * INTO rf FROM "refunds" r WHERE r."id" = p_refund FOR UPDATE;
  IF rf."status" <> 'PENDING' OR rf."kind" <> 'REFUND' OR rf."providerRef" IS NOT NULL OR rf."createdAt" >= t - interval '24 hours' THEN RETURN false; END IF;
  UPDATE "refunds" SET "status" = 'FAILED' WHERE "id" = p_refund;
  RETURN true;
END $f$;

-- ───── 11. privileges: the API role may call the public functions and nothing else ─────
REVOKE ALL ON FUNCTION
  app_payment_event_begin(text, text, text, jsonb), app_payment_event_apply(text, jsonb),
  app_open_card_payment(uuid, text, text), app_attach_checkout_session(uuid, text, text, timestamptz), app_close_card_payment(uuid, text),
  app_sweep_card_payments(timestamptz), app_refunds_unresolved(timestamptz, integer), app_flag_stale_refunds(timestamptz), app_fail_unresolved_refund(uuid, timestamptz)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app_payment_event_begin(text, text, text, jsonb), app_payment_event_apply(text, jsonb),
  app_open_card_payment(uuid, text, text), app_attach_checkout_session(uuid, text, text, timestamptz), app_close_card_payment(uuid, text),
  app_sweep_card_payments(timestamptz), app_refunds_unresolved(timestamptz, integer), app_flag_stale_refunds(timestamptz), app_fail_unresolved_refund(uuid, timestamptz)
  TO dispatchly_app;

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner in ONE transaction, on a database where no payment has used the
   new columns (it drops them). Webhook rows and anomalies written by 4b are dropped with their tables/columns. The backfill of legacy references
   is not undone (the old shape cannot be told apart from a new one; `pi_` ids stay in providerIntentRef).
BEGIN;
DROP FUNCTION app_fail_unresolved_refund(uuid, timestamptz), app_flag_stale_refunds(timestamptz), app_refunds_unresolved(timestamptz, integer), app_sweep_card_payments(timestamptz),
  app_close_card_payment(uuid, text), app_attach_checkout_session(uuid, text, text, timestamptz), app_open_card_payment(uuid, text, text),
  app_payment_event_apply(text, jsonb), app_payment_event_begin(text, text, text, jsonb);
DROP FUNCTION pay_recompute_invoice(uuid, uuid), pay_json("payments"), pay_keys_ok(jsonb, text[], text[]), pay_text(jsonb, text, text), pay_minor(jsonb, text), pay_ts(text), pay_iso(timestamptz), pay_assert_no_context();
DROP TABLE "payment_anomalies"; DROP FUNCTION payment_anomalies_guard();
GRANT INSERT, UPDATE ON "webhook_events" TO dispatchly_app;
CREATE POLICY webhook_events_insert ON "webhook_events" FOR INSERT WITH CHECK (app_role() = 'SYSTEM');
CREATE POLICY webhook_events_update ON "webhook_events" FOR UPDATE USING (app_role() = 'SYSTEM') WITH CHECK (app_role() = 'SYSTEM');
CREATE OR REPLACE FUNCTION webhook_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW."provider", NEW."eventId", NEW."type", NEW."receivedAt") IS DISTINCT FROM (OLD."provider", OLD."eventId", OLD."type", OLD."receivedAt")
     OR (OLD."processedAt" IS NOT NULL AND NEW."processedAt" IS DISTINCT FROM OLD."processedAt") THEN
    RAISE EXCEPTION 'webhook event % is a record: only processedAt can be set, once', OLD."eventId" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE "webhook_events"
  DROP CONSTRAINT "webhook_events_lockedRefundId_fkey", DROP CONSTRAINT "webhook_events_lockedPaymentId_fkey", DROP CONSTRAINT "webhook_events_cityId_companyId_fkey",
  DROP CONSTRAINT "webhook_events_companyId_fkey", DROP CONSTRAINT webhook_events_lock_shape, DROP CONSTRAINT webhook_events_facts_shape,
  DROP COLUMN "lockedTxid", DROP COLUMN "lockedRefundId", DROP COLUMN "lockedPaymentId", DROP COLUMN "cityId", DROP COLUMN "companyId", DROP COLUMN "facts";
DROP INDEX "refunds_pending_idx", "payments_open_card_idx", "invoices_issued_city_idx", "refunds_id_companyId_cityId_key", "refunds_idempotency_key", "payments_idempotency_key",
  "payments_one_open_card", "refunds_provider_ref_global_key", "payments_provider_intent_global_key", "payments_provider_ref_global_key";
CREATE OR REPLACE FUNCTION refunds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE ps "PaymentStatus";
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT "status" INTO ps FROM "payments" WHERE "id" = NEW."paymentId" AND "companyId" = NEW."companyId";
    IF FOUND AND ps <> 'SUCCEEDED' THEN
      RAISE EXCEPTION 'payment % was not received (or is already refunded in full): nothing to refund', NEW."paymentId" USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (OLD."status" = 'PENDING' AND NEW."status" IN ('SUCCEEDED', 'FAILED')) THEN
      RAISE EXCEPTION 'refund % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'SUCCEEDED' THEN NEW."succeededAt" := coalesce(NEW."succeededAt", now()); END IF;
  END IF;
  IF (NEW."id", NEW."companyId", NEW."cityId", NEW."paymentId", NEW."kind", NEW."amountMinor", NEW."reason", NEW."createdById", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."companyId", OLD."cityId", OLD."paymentId", OLD."kind", OLD."amountMinor", OLD."reason", OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'refund % is a legal record: only its status, provider reference and settled time change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" <> 'PENDING' AND (NEW."providerRef", NEW."succeededAt") IS DISTINCT FROM (OLD."providerRef", OLD."succeededAt") THEN
    RAISE EXCEPTION 'refund % is settled and cannot change', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION payments_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus";
BEGIN
  IF NEW."invoiceId" IS NOT NULL THEN
    SELECT i."status" INTO inv_status FROM "invoices" i WHERE i."id" = NEW."invoiceId" AND i."companyId" = NEW."companyId" FOR SHARE;
    IF FOUND AND inv_status = 'VOID' THEN
      RAISE EXCEPTION 'payment % can only be carried onto a live invoice, this one is VOID', NEW."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;  -- an unknown invoice is reported by the foreign key (23503)
END $$;
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus"; inv_city uuid;
BEGIN
  IF (NEW."id", NEW."companyId", NEW."cityId") IS DISTINCT FROM (OLD."id", OLD."companyId", OLD."cityId") THEN
    RAISE EXCEPTION 'payment % cannot change company or city', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'PENDING'   AND NEW."status" IN ('SUCCEEDED', 'FAILED'))
         OR (OLD."status" = 'SUCCEEDED' AND NEW."status" = 'REFUNDED')
         OR (OLD."status" = 'REFUNDED'  AND NEW."status" = 'SUCCEEDED')) THEN  -- REFUNDED -> SUCCEEDED: a reversed chargeback
      RAISE EXCEPTION 'payment % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" = 'SUCCEEDED' AND OLD."status" = 'PENDING' THEN
      NEW."paidAt" := coalesce(NEW."paidAt", now());
    END IF;
  END IF;
  IF OLD."status" <> 'PENDING' AND
     (NEW."amountMinor", NEW."kind", NEW."method", NEW."currency", NEW."quoteId", NEW."providerRef")
     IS DISTINCT FROM
     (OLD."amountMinor", OLD."kind", OLD."method", OLD."currency", OLD."quoteId", OLD."providerRef") THEN
    RAISE EXCEPTION 'payment % is settled: its amount, kind, method and reference are frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."paidAt" IS NOT NULL AND NEW."paidAt" IS DISTINCT FROM OLD."paidAt" THEN
    RAISE EXCEPTION 'payment % is settled: its paid time is frozen', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."refundedMinor" IS DISTINCT FROM OLD."refundedMinor" AND OLD."status" NOT IN ('SUCCEEDED', 'REFUNDED') THEN
    RAISE EXCEPTION 'payment % was not received: it cannot be refunded', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."invoiceId" IS DISTINCT FROM OLD."invoiceId" THEN
    -- NULL -> value exactly once: a deposit carried onto the invoice made from the same quote. Never moved or removed after.
    IF OLD."invoiceId" IS NOT NULL OR NEW."invoiceId" IS NULL THEN
      RAISE EXCEPTION 'payment % is attached to its invoice and cannot be moved', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."quoteId" IS NULL OR NOT EXISTS (
         SELECT 1 FROM "invoices" i WHERE i."id" = NEW."invoiceId" AND i."companyId" = NEW."companyId" AND i."quoteId" = NEW."quoteId") THEN
      RAISE EXCEPTION 'payment % can only be carried onto the invoice made from its own quote', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    -- SEC-42: a payment that never arrived is not carried, and only a DRAFT invoice takes a carried payment (never a SENT or VOID one)
    IF NEW."status" = 'FAILED' THEN
      RAISE EXCEPTION 'payment % failed: it cannot be attached to an invoice', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    SELECT i."status", i."cityId" INTO inv_status, inv_city FROM "invoices" i WHERE i."id" = NEW."invoiceId" FOR SHARE;  -- FOR SHARE: a concurrent void waits for this commit and then sees the payment
    IF inv_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'payment % can only be carried onto a DRAFT invoice, this one is %', OLD."id", inv_status USING ERRCODE = 'check_violation';
    END IF;
    IF inv_city <> NEW."cityId" THEN
      RAISE EXCEPTION 'payment % is in another city than the invoice it is carried onto', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE "refunds" DROP CONSTRAINT refunds_idempotency_shape, DROP CONSTRAINT refunds_provider_ref_shape, DROP COLUMN "requestHash", DROP COLUMN "idempotencyKey";
ALTER TABLE "payments" DROP CONSTRAINT "payments_createdById_companyId_fkey", DROP CONSTRAINT payments_idempotency_shape, DROP CONSTRAINT payments_reference_shape,
  DROP CONSTRAINT payments_failure_code, DROP CONSTRAINT payments_provider_url_shape, DROP CONSTRAINT payments_provider_intent_shape, DROP CONSTRAINT payments_provider_ref_shape,
  DROP COLUMN "requestHash", DROP COLUMN "idempotencyKey", DROP COLUMN "createdById", DROP COLUMN "reference", DROP COLUMN "failureCode",
  DROP COLUMN "providerExpiresAt", DROP COLUMN "providerUrl", DROP COLUMN "providerIntentRef";
DROP TYPE "ReconciliationMismatchKind";
COMMIT;
*/
