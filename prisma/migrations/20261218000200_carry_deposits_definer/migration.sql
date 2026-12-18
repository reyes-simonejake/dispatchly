-- Phase 4a security follow-ups (SEC-41, SEC-42). Review: roles/security/reports/2026-12-18-phase4a-invoice-api-review.md
-- Expand only: one new function and a stricter payments_guard. No table, column or grant changes, so the API on main keeps working
-- (its carry attaches non-FAILED deposits to the DRAFT invoice it just made, which the stricter guard allows).
--
--  SEC-42  payments_guard: a payment may only be attached to an invoice that is DRAFT and in the payment's own city, and a FAILED
--          payment is never attached. Everything else in the guard is unchanged.
--  SEC-41  app_carry_deposits(invoice): the one way a CITY_MANAGER's invoice picks up the deposits of its quote. It replaces the API's
--          in-transaction switch to SYSTEM. It takes no payment ids; every filter comes from the locked invoice.

-- ───── SEC-42: payments_guard (same signature, still SECURITY INVOKER; only the invoiceId branch grows) ─────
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
    SELECT i."status", i."cityId" INTO inv_status, inv_city FROM "invoices" i WHERE i."id" = NEW."invoiceId";
    IF inv_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'payment % can only be carried onto a DRAFT invoice, this one is %', OLD."id", inv_status USING ERRCODE = 'check_violation';
    END IF;
    IF inv_city <> NEW."cityId" THEN
      RAISE EXCEPTION 'payment % is in another city than the invoice it is carried onto', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ───── SEC-41: app_carry_deposits(invoice) ─────
-- SECURITY DEFINER because the API role cannot update payments (RLS: ADMIN/SYSTEM only). It runs as the owner, so every tenant, city and
-- role rule is checked here by hand. Refusals about who you are or what you may see are 42501, with one message, so "not yours" and
-- "does not exist" look the same. Refusals about the invoice's state are 23514 (check_violation), like the guards.
CREATE FUNCTION app_carry_deposits(p_invoice uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE inv "invoices"%ROWTYPE; moved integer;
BEGIN
  IF app_role() IS NULL OR app_role() NOT IN ('ADMIN', 'SYSTEM', 'CITY_MANAGER') OR app_company_id() IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO inv FROM "invoices" WHERE "id" = p_invoice AND "companyId" = app_company_id() FOR UPDATE;
  IF NOT FOUND OR NOT app_city_ok(inv."cityId") THEN  -- app_city_ok is true for ADMIN and SYSTEM, a listed city for a manager
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF inv."status" <> 'DRAFT' OR inv."quoteId" IS NULL OR inv."paidMinor" <> 0 OR inv."deletedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'invoice % is not a DRAFT made from a quote with nothing paid yet: deposits cannot be carried onto it', p_invoice
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "payments" SET "invoiceId" = inv."id"
   WHERE "quoteId" = inv."quoteId" AND "companyId" = inv."companyId" AND "cityId" = inv."cityId"
     AND "kind" = 'DEPOSIT' AND "invoiceId" IS NULL AND "status" <> 'FAILED';
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved > 0 THEN
    -- the same sum the deferred invoices_paid_sum_check proves at COMMIT
    UPDATE "invoices" SET "paidMinor" = (
        SELECT coalesce(sum(p."amountMinor" - p."refundedMinor"), 0) FROM "payments" p
         WHERE p."invoiceId" = inv."id" AND p."status" IN ('SUCCEEDED', 'REFUNDED'))
     WHERE "id" = inv."id";
  END IF;
  RETURN moved;
END $$;
REVOKE ALL ON FUNCTION app_carry_deposits(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_carry_deposits(uuid) TO dispatchly_app;

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner in one transaction. Nothing is lost: no data is written
   by the migration itself. Deposits already carried stay where they are.
BEGIN;
DROP FUNCTION app_carry_deposits(uuid);
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW."id", NEW."companyId", NEW."cityId") IS DISTINCT FROM (OLD."id", OLD."companyId", OLD."cityId") THEN
    RAISE EXCEPTION 'payment % cannot change company or city', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'PENDING'   AND NEW."status" IN ('SUCCEEDED', 'FAILED'))
         OR (OLD."status" = 'SUCCEEDED' AND NEW."status" = 'REFUNDED')
         OR (OLD."status" = 'REFUNDED'  AND NEW."status" = 'SUCCEEDED')) THEN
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
    IF OLD."invoiceId" IS NOT NULL OR NEW."invoiceId" IS NULL THEN
      RAISE EXCEPTION 'payment % is attached to its invoice and cannot be moved', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."quoteId" IS NULL OR NOT EXISTS (
         SELECT 1 FROM "invoices" i WHERE i."id" = NEW."invoiceId" AND i."companyId" = NEW."companyId" AND i."quoteId" = NEW."quoteId") THEN
      RAISE EXCEPTION 'payment % can only be carried onto the invoice made from its own quote', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
*/
