-- Phase 4a: an invoice cannot be voided while a payment on it is PENDING (handoffs/2026-12-19-backend-to-db-void-pending-payment.md).
-- Expand only: two function bodies replaced (same signatures, still SECURITY INVOKER) and one new BEFORE INSERT trigger. No table, column
-- or grant changes, so the API on main keeps working (it already checks first and answers 409 invoice_has_pending_payment).
--
--  invoices_guard        VOID (from DRAFT or SENT) is refused while any payment on the invoice is PENDING. Message prefix
--                        'invoice <id> has a pending payment' is what mapDatabaseError turns into 409 invoice_has_pending_payment.
--  payments_guard        the attach branch (NULL -> invoiceId) now reads the invoice FOR SHARE. Refusal of a VOID invoice was already there
--                        (SEC-42: only a DRAFT takes a carried payment); the lock closes the race with a void in another transaction.
--  payments_insert_guard new: a payment inserted with an invoiceId locks the invoice FOR SHARE and is refused if it is VOID. Without it a
--                        new PENDING row could be inserted while a void commits (the foreign key only takes FOR KEY SHARE, which does not
--                        conflict with the void's UPDATE).
-- Race-safety: the void's UPDATE holds the invoice row lock before the trigger runs, and each payment-side lock is FOR SHARE on that same row, so
-- the two orders are serialised: attach first -> the void waits, then its EXISTS (new READ COMMITTED snapshot per statement) sees the payment;
-- void first -> the attach waits, then re-reads the invoice as VOID and is refused. Proven in prisma/race-check.ts scene 3.
-- Payments always share the invoice's city (composite FK payments_invoiceId_companyId_cityId_fkey), so the invoker's RLS on payments
-- (managers read their own cities) sees every payment of an invoice the caller may void.

CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."number" IS DISTINCT FROM OLD."number" THEN
    RAISE EXCEPTION 'invoice % number never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'DRAFT'     AND NEW."status" IN ('SENT', 'PART_PAID', 'PAID', 'VOID'))
         OR (OLD."status" = 'SENT'      AND NEW."status" IN ('PART_PAID', 'PAID', 'VOID'))
         OR (OLD."status" = 'PART_PAID' AND NEW."status" IN ('SENT', 'PAID'))
         OR (OLD."status" = 'PAID'      AND NEW."status" IN ('PART_PAID', 'SENT'))) THEN
      RAISE EXCEPTION 'invoice % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    -- A PENDING payment may still succeed. If it did after the void, the webhook would have to raise a VOID invoice's paidMinor, which
    -- invoices_status_money refuses: the money would be stuck. The UPDATE already holds the invoice row lock; payments_guard and
    -- payments_insert_guard take FOR SHARE on the invoice before they attach a payment, so an attach in another transaction either
    -- committed before this statement's snapshot (seen here) or waits for this commit and then finds the invoice VOID (refused there).
    IF NEW."status" = 'VOID' AND EXISTS (SELECT 1 FROM "payments" p WHERE p."invoiceId" = NEW."id" AND p."status" = 'PENDING') THEN
      RAISE EXCEPTION 'invoice % has a pending payment: it cannot be voided until the payment succeeds or fails', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DRAFT' AND NEW."status" <> 'VOID' THEN
      NEW."issuedAt" := coalesce(NEW."issuedAt", now());
    END IF;
    IF NEW."status" = 'VOID' THEN
      NEW."voidedAt" := coalesce(NEW."voidedAt", now());
    END IF;
    IF NEW."status" = 'PAID' THEN
      NEW."paidAt" := coalesce(NEW."paidAt", now());
    ELSIF OLD."status" = 'PAID' THEN
      NEW."paidAt" := NULL;  -- a refund or chargeback took it back below the total
    END IF;
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    IF (NEW."companyId", NEW."cityId", NEW."jobId", NEW."quoteId", NEW."currency", NEW."subtotalMinor", NEW."discountMinor",
        NEW."discountReason", NEW."vatRateBps", NEW."taxMinor", NEW."totalMinor", NEW."issuedAt", NEW."dueAt", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."companyId", OLD."cityId", OLD."jobId", OLD."quoteId", OLD."currency", OLD."subtotalMinor", OLD."discountMinor",
        OLD."discountReason", OLD."vatRateBps", OLD."taxMinor", OLD."totalMinor", OLD."issuedAt", OLD."dueAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'invoice % has been issued: its lines, amounts, dates, city and job are frozen. Void it and make a new one', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."customerId" IS DISTINCT FROM OLD."customerId" AND current_user IN ('dispatchly_app', 'dispatchly_api') THEN
      RAISE EXCEPTION 'invoice % has been issued: its customer is frozen (only a customer merge moves it)', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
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

CREATE FUNCTION payments_insert_guard() RETURNS trigger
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
CREATE TRIGGER payments_insert_guard BEFORE INSERT ON "payments" FOR EACH ROW EXECUTE FUNCTION payments_insert_guard();

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner in one transaction. No data is written by this migration.
BEGIN;
DROP TRIGGER payments_insert_guard ON "payments"; DROP FUNCTION payments_insert_guard();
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
CREATE OR REPLACE FUNCTION invoices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."number" IS DISTINCT FROM OLD."number" THEN
    RAISE EXCEPTION 'invoice % number never changes', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT ((OLD."status" = 'DRAFT'     AND NEW."status" IN ('SENT', 'PART_PAID', 'PAID', 'VOID'))
         OR (OLD."status" = 'SENT'      AND NEW."status" IN ('PART_PAID', 'PAID', 'VOID'))
         OR (OLD."status" = 'PART_PAID' AND NEW."status" IN ('SENT', 'PAID'))
         OR (OLD."status" = 'PAID'      AND NEW."status" IN ('PART_PAID', 'SENT'))) THEN
      RAISE EXCEPTION 'invoice % cannot move from % to %', OLD."id", OLD."status", NEW."status" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."status" = 'DRAFT' AND NEW."status" <> 'VOID' THEN
      NEW."issuedAt" := coalesce(NEW."issuedAt", now());
    END IF;
    IF NEW."status" = 'VOID' THEN
      NEW."voidedAt" := coalesce(NEW."voidedAt", now());
    END IF;
    IF NEW."status" = 'PAID' THEN
      NEW."paidAt" := coalesce(NEW."paidAt", now());
    ELSIF OLD."status" = 'PAID' THEN
      NEW."paidAt" := NULL;  -- a refund or chargeback took it back below the total
    END IF;
  END IF;
  IF OLD."status" <> 'DRAFT' THEN
    IF (NEW."companyId", NEW."cityId", NEW."jobId", NEW."quoteId", NEW."currency", NEW."subtotalMinor", NEW."discountMinor",
        NEW."discountReason", NEW."vatRateBps", NEW."taxMinor", NEW."totalMinor", NEW."issuedAt", NEW."dueAt", NEW."createdAt")
       IS DISTINCT FROM
       (OLD."companyId", OLD."cityId", OLD."jobId", OLD."quoteId", OLD."currency", OLD."subtotalMinor", OLD."discountMinor",
        OLD."discountReason", OLD."vatRateBps", OLD."taxMinor", OLD."totalMinor", OLD."issuedAt", OLD."dueAt", OLD."createdAt") THEN
      RAISE EXCEPTION 'invoice % has been issued: its lines, amounts, dates, city and job are frozen. Void it and make a new one', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."customerId" IS DISTINCT FROM OLD."customerId" AND current_user IN ('dispatchly_app', 'dispatchly_api') THEN
      RAISE EXCEPTION 'invoice % has been issued: its customer is frozen (only a customer merge moves it)', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
*/
