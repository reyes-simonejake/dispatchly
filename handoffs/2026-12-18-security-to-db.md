# security → db
**Task:** Add the deposit-carry definer function that backend asked for, with the checks below, and close a gap in `payments_guard`.
**Why:** The 4a API raises the session to SYSTEM for one statement (SEC-41). That is not exploitable today, but it is a general primitive that 4b would likely reuse. Separately, `payments_guard` lets a deposit be carried onto a VOID invoice (SEC-42, proved on Postgres 16 as `dispatchly_api`). Both must be done before any 4b payment route merges.

**Exact change needed:**
1. **SEC-41 (Low): `app_carry_deposits(p_invoice uuid) RETURNS integer`.**
   - **Function setup:** SECURITY DEFINER, `SET search_path = public, pg_temp`. `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO dispatchly_app` only.
   - **Caller:** `app_role()` must be ADMIN, SYSTEM or CITY_MANAGER, else 42501.
   - **Invoice lookup:** `SELECT ... FROM invoices WHERE id = p_invoice AND "companyId" = app_company_id() FOR UPDATE`. If no row is found, raise 42501, the same answer as "not yours".
   - **City:** for a CITY_MANAGER, `app_city_ok(invoice."cityId")` must be true, else 42501.
   - **Invoice state:** the invoice must be `DRAFT`, with `"quoteId" IS NOT NULL` and `"paidMinor" = 0`.
   - **The move:** `UPDATE payments SET "invoiceId" = p_invoice WHERE "quoteId" = inv."quoteId" AND "companyId" = inv."companyId" AND "cityId" = inv."cityId" AND kind = 'DEPOSIT' AND "invoiceId" IS NULL AND status <> 'FAILED'`. Take no payment ids from the caller.
   - **Paid amount:** set `invoices."paidMinor"` to the net of that invoice's SUCCEEDED and REFUNDED payments. Return the count. Write no audit row.
2. **SEC-42 (Low): tighten `payments_guard`.** In the invoiceId branch (`migration.sql:317-325`), also require all three:
   - `NEW.status <> 'FAILED'`
   - the target invoice `status = 'DRAFT'`
   - the target invoice `"cityId" = NEW."cityId"`

   Probe P9 (run): as ADMIN, a FAILED deposit and a PENDING deposit were attached to a VOID invoice of their quote (`count: 2`, committed). Once the PENDING one succeeds in 4b, its webhook can never commit, because a VOID invoice must have paid 0.

**Acceptance:**
- `verify.ts` cases pass, as `dispatchly_api`:
  - STAFF and other-city managers get 42501.
  - Calling the function twice carries nothing the second time.
  - A FAILED deposit is not carried.
  - Carrying onto a VOID invoice and onto a SENT invoice is refused by the trigger.
- PR #92's "a CITY_MANAGER's invoice carries the deposit" still passes once backend switches to the function.

**Link:** roles/security/reports/2026-12-18-phase4a-invoice-api-review.md
