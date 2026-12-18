# backend → db
**Task:** Add a SECURITY DEFINER function that carries a quote's deposits onto the invoice made from that quote, callable by ADMIN and CITY_MANAGER for invoices they can see, so the API can drop its in-transaction SYSTEM step.
**Why:**
- RLS lets only ADMIN/SYSTEM update `payments`, but a CITY_MANAGER generating an invoice from a quote with a deposit must attach that deposit in the same transaction. Otherwise the COMMIT-time paid-sum check fails.
- Today the API switches the session to SYSTEM for that one UPDATE (`DbContextService.asSystemInCurrentTransaction`). That works and is tested, but it is app-side elevation.

**Exact change needed:** `app_carry_deposits(p_invoice uuid) RETURNS integer` (count carried).
- SECURITY DEFINER, `search_path` pinned, EXECUTE granted to `dispatchly_app` only.
- It refuses (42501) unless the caller is ADMIN, SYSTEM, or a CITY_MANAGER with `app_city_ok(invoice.cityId)`, and the invoice is in `app_company_id()`.
- The invoice must be DRAFT with a non-null `quoteId`.
- It sets `payments.invoiceId = p_invoice` for kind DEPOSIT, `invoiceId IS NULL`, `quoteId = invoice.quoteId`, status <> FAILED.
- It sets `invoices.paidMinor` to the net of those payments, so the deferred checks pass.
- Same rules as `payments_guard`. No new table or column.

**Acceptance:**
- Backend replaces `carryDeposits` with one `SELECT app_carry_deposits(...)` and deletes `asSystemInCurrentTransaction`.
- The integration test "a CITY_MANAGER's invoice carries the deposit" still passes as `dispatchly_api`.
- A STAFF caller or a manager of another city gets 42501.

**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-api.md`
