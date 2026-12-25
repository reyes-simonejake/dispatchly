-- Phase 4b follow-up: the lister of expired card links the payment sweeper needs (docs/PAYMENTS.md section 6 step 5, SEC-45).
--
-- EXPAND ONLY: one new function; no table, column, index or existing function changes.
--
-- app_card_links_past_expiry(p_now, p_limit): PENDING CARD PAYMENTs with a Checkout Session ("providerRef") whose "providerExpiresAt" is more
-- than 5 minutes before p_now, oldest expiry first. No context only (same gate as the other sweepers). p_now is clamped to the database clock
-- and p_limit to 1..200 (default 50). It only lists: the API asks Stripe for each session and feeds the real event through begin/apply.
--
-- No new index: "payments_open_card_idx" (partial, PENDING CARD only) already holds exactly the candidate rows.

CREATE FUNCTION app_card_links_past_expiry(p_now timestamptz, p_limit integer DEFAULT 50)
RETURNS TABLE ("paymentId" uuid, "sessionId" text)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp AS $f$
DECLARE t timestamptz;
BEGIN
  PERFORM public.pay_assert_no_context();
  t := least(coalesce(p_now, now()), now());
  RETURN QUERY
    SELECT p."id", p."providerRef" FROM "payments" p
     WHERE p."status" = 'PENDING' AND p."method" = 'CARD' AND p."kind" = 'PAYMENT' AND p."providerRef" IS NOT NULL
       AND p."providerExpiresAt" < t - interval '5 minutes'
     ORDER BY p."providerExpiresAt", p."id" LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
END $f$;

REVOKE ALL ON FUNCTION app_card_links_past_expiry(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_card_links_past_expiry(timestamptz, integer) TO dispatchly_app;

/* DOWN (manual; Prisma does not run down migrations). Run as the table owner. The API skips the expired-links step when the function is absent.

DROP FUNCTION app_card_links_past_expiry(timestamptz, integer);
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261225000100_payments_expired_card_links';

*/
