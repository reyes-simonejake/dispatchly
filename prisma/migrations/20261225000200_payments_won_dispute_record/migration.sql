-- Phase 4b follow-up (defect QA-4B-01): a WON dispute whose "closed" event arrives before its "created" event is now recorded.
--
-- Before: nothing was stored for the close, so the late "created" inserted a CHARGEBACK PENDING row that nothing ever settled, and it
-- blocked refunds on the payment. Now apply also accepts REFUND_INSERT CHARGEBACK FAILED for DISPUTE_CLOSED with outcome WON. The late
-- "created" then finds that row by (payment, kind, providerRef) in app_payment_event_begin and changes nothing. A FAILED row moves no money.
--
-- EXPAND ONLY, safe before the API change: one function body, one extra OR branch. Same signature, SECURITY DEFINER and search_path;
-- CREATE OR REPLACE keeps the owner and the grants. Every other check (amount, currency, reference, payment SUCCEEDED, nothing already
-- stored, within what is left to refund, settledAt null unless SUCCEEDED) is unchanged. No table, constraint, trigger or policy change.

CREATE OR REPLACE FUNCTION app_payment_event_apply(p_event_id text, p_decision jsonb) RETURNS jsonb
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
         OR NOT ((fk = 'DISPUTE_OPENED' AND st = 'PENDING') OR (fk = 'DISPUTE_CLOSED' AND (f ->> 'outcome') = 'LOST' AND st = 'SUCCEEDED')
                  OR (fk = 'DISPUTE_CLOSED' AND (f ->> 'outcome') = 'WON' AND st = 'FAILED')) THEN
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

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner in one transaction: take the app_payment_event_apply block of
   20261219000200_payments_phase4b, run it as CREATE OR REPLACE FUNCTION, then
   DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261225000200_payments_won_dispute_record';
   FAILED chargeback rows already written stay (they are records and move no money). */
