-- Phase 4b follow-up (security review of PR #105): SEC-51 and SEC-52. Expand only: four function bodies, no table, column, policy or trigger change.
--
-- SEC-51  The RLS policies let ADMIN and SYSTEM write payments and refunds, and the guards only checked the money rules. So a direct write skipped
--         the definer functions: a card link planted with any URL and amount, a CARD SUCCEEDED row (the real webhook then fails forever), a settled
--         forged refund. Inside a SECURITY DEFINER function current_user is the owner, so the guards now tell the app role apart (the same way
--         payment_anomalies_guard does) and refuse with 42501 `not allowed`:
--           payments_insert_guard  any CARD row, any provider reference/intent/URL/expiry, a creator other than the signed-in user
--           payments_guard         any UPDATE of a CARD row (or into CARD)
--           refunds_guard          INSERT other than a PENDING REFUND with no provider id and no settled time, as the signed-in user;
--                                  UPDATE of a chargeback; a provider id set twice; FAILED on a refund that has a provider id;
--                                  SUCCEEDED on a refund of a card payment (or with a provider id)
--         Still allowed for the app role: reading; manual (CASH, BANK) payments created as the signed-in user; a manual refund opened PENDING and
--         settled SUCCEEDED by hand; storing the re_ id once on a PENDING refund (compare-and-set); marking a PENDING refund without a re_ FAILED
--         when Stripe refuses it. The 4a backfill, the seed and every definer function run as the owner and are unaffected.
-- SEC-52  jobs_status_guard: a direct move to PAID needs a PAID invoice on the job, not just any SUCCEEDED payment (a deposit is not enough).
--         pay_recompute_invoice sets the invoice PAID before it moves the job, in the same transaction, so the definer path is unaffected.
--
-- Same function names and signatures as before. DOWN is at the end.

CREATE OR REPLACE FUNCTION payments_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus";
BEGIN
  -- SEC-51: a card payment, a provider reference or a link is only ever created by app_open_card_payment / the webhook (owner), and a payment
  -- is created as the signed-in user (SEC-43 binding). SYSTEM has no user, so only a NULL creator passes for it.
  IF current_user IN ('dispatchly_app', 'dispatchly_api') THEN
    IF NEW."method" = 'CARD' OR NEW."providerRef" IS NOT NULL OR NEW."providerIntentRef" IS NOT NULL OR NEW."providerUrl" IS NOT NULL
       OR NEW."providerExpiresAt" IS NOT NULL OR NEW."createdById" IS DISTINCT FROM public.app_user_id() THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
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

CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE inv_status "InvoiceStatus"; inv_city uuid;
BEGIN
  -- SEC-51: the app role never changes a card payment, and never turns another payment into one. The webhook, attach, close and sweep
  -- functions run as the owner, so current_user tells them apart. Manual (CASH, BANK) payments are untouched.
  IF current_user IN ('dispatchly_app', 'dispatchly_api') AND (OLD."method" = 'CARD' OR NEW."method" = 'CARD') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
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

CREATE OR REPLACE FUNCTION refunds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE ps "PaymentStatus"; pamount integer; counted bigint; pmethod "PaymentMethod";
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- SEC-51: people only open a PENDING REFUND, as themselves, with no provider reference and no settled time. A settled refund, a chargeback
    -- or a refund carrying a provider id comes from the webhook (owner) only.
    IF current_user IN ('dispatchly_app', 'dispatchly_api')
       AND (NEW."status" <> 'PENDING' OR NEW."kind" <> 'REFUND' OR NEW."providerRef" IS NOT NULL OR NEW."succeededAt" IS NOT NULL
            OR NEW."createdById" IS DISTINCT FROM public.app_user_id()) THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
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
  -- SEC-51 (update): the app role stores the Stripe id once on a PENDING refund, fails a PENDING refund that has no Stripe id (Stripe refused it),
  -- and settles a PENDING refund as SUCCEEDED only when the payment is not a card payment (the money goes back by hand). Chargebacks and
  -- everything else about a card refund are the webhook's (owner).
  IF current_user IN ('dispatchly_app', 'dispatchly_api') THEN
    IF OLD."kind" <> 'REFUND' THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."providerRef" IS DISTINCT FROM OLD."providerRef" AND (OLD."providerRef" IS NOT NULL OR OLD."status" <> 'PENDING' OR NEW."status" <> 'PENDING') THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
      IF NEW."status" = 'FAILED' AND OLD."providerRef" IS NOT NULL THEN
        RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';   -- a refund Stripe accepted is settled by its webhook
      END IF;
      IF NEW."status" = 'SUCCEEDED' THEN
        SELECT p."method" INTO pmethod FROM "payments" p WHERE p."id" = OLD."paymentId" AND p."companyId" = OLD."companyId";
        IF NOT FOUND OR pmethod = 'CARD' OR OLD."providerRef" IS NOT NULL OR NEW."providerRef" IS NOT NULL THEN
          RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
        END IF;
      END IF;
    ELSIF NEW."succeededAt" IS DISTINCT FROM OLD."succeededAt" THEN
      RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
    END IF;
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

CREATE OR REPLACE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID')
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id" AND c."required" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id")
       AND EXISTS (SELECT 1 FROM "checklist_templates" t
                    WHERE t."companyId" = NEW."companyId" AND t."serviceId" = NEW."serviceId" AND t."active" AND t."required"
                      AND (t."cityId" IS NULL OR t."cityId" = NEW."cityId")) THEN
      RAISE EXCEPTION 'job % cannot be % without its checklist (the service has a template)', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "invoices" i
      WHERE i."jobId" = NEW."id" AND i."companyId" = NEW."companyId" AND i."status" = 'PAID'
    ) THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner in one transaction. Restores the previous bodies; no data change.
BEGIN;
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

CREATE OR REPLACE FUNCTION jobs_status_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW."status" IN ('DONE', 'PAID')
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id" AND c."required" AND NOT c."done") THEN
      RAISE EXCEPTION 'job % cannot be % with an incomplete checklist', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "checklist_items" c WHERE c."jobId" = NEW."id")
       AND EXISTS (SELECT 1 FROM "checklist_templates" t
                    WHERE t."companyId" = NEW."companyId" AND t."serviceId" = NEW."serviceId" AND t."active" AND t."required"
                      AND (t."cityId" IS NULL OR t."cityId" = NEW."cityId")) THEN
      RAISE EXCEPTION 'job % cannot be % without its checklist (the service has a template)', NEW."id", NEW."status"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" = 'PAID'
     AND (TG_OP = 'INSERT' OR OLD."status" IS DISTINCT FROM NEW."status") THEN
    IF NOT EXISTS (
      SELECT 1 FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
      WHERE i."jobId" = NEW."id" AND i."companyId" = NEW."companyId" AND p."status" = 'SUCCEEDED'
    ) THEN
      RAISE EXCEPTION 'job % cannot be PAID without a successful payment', NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
*/
