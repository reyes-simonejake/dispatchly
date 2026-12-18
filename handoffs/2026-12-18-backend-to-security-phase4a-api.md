# backend → security
**Task:** Review the Phase 4a invoice API before merge, in particular the one in-transaction SYSTEM step used to carry a quote's deposit, and keep the 4b payment-path notes below in mind.
**Why:** Money and access. CLAUDE.md requires authorization in the API AND in RLS, and this step deliberately uses a role the caller does not hold.
**Link:** `roles/backend/reports/2026-12-18-phase4a-invoice-api.md`

## Please check
1. **`DbContextService.asSystemInCurrentTransaction`** (`apps/api/src/db/db-context.service.ts`):
   - It sets `app.role=SYSTEM` and clears the user and cities in the current request transaction, then restores them.
   - Its only use is `InvoicesService.carryDeposits`: `UPDATE payments SET invoiceId = <new invoice> WHERE id IN (<ids read under the caller's RLS>) AND invoiceId IS NULL AND kind = 'DEPOSIT'`.
   - Backstops:
     - The payments_guard trigger only allows NULL -> the invoice made from the payment's own quote.
     - The invoice and its quote were read under the caller's RLS plus an API city check.
     - The audit row is written after the restore, so it names the real actor (tested).
   - On a thrown error the session is restored when possible; otherwise the transaction rolls back anyway.
   - Requested: a db definer function to replace it (`handoffs/2026-12-18-backend-to-db-phase4a-carry.md`). Is it acceptable until then?
2. **Access control:**
   - `@Roles("ADMIN","CITY_MANAGER")` on the controller
   - `canAccessCity` checks on every id
   - the list is narrowed to the manager's cities whatever `cityId` says
   - RLS underneath
   - other-city and other-company ids give the same 404 as unknown ids
3. **Tampering:**
   - Inputs are strict Zod: no `number`, no totals, no price on price-list lines.
   - Totals come only from `computeInvoiceTotals` or the strict quote snapshot.
   - A quote whose stored totals do not match its lines is refused with a 500 (logged with ids only).
4. **Information exposure:**
   - Problem responses never carry database text.
   - Commit-time sum failures are a 500 with a generic detail.
   - `job_has_invoice` returns the live invoice's id and number, but only to someone who can see that job (same city).
   - `providerRef` and `providerEventId` are never returned.
5. **Logging:** the invoice service logs only a quote id and a reason string. Money CHECK refusals are now logged as errors (`logAsError`), with no message text.

## For the 4b review (unchanged from the contract handoff)
- Webhook signature verification and replay: the `webhook_events` insert comes first.
- Server-side amounts.
- Test keys only.
- Payments are ADMIN/SYSTEM-write.
- A refund only on a SUCCEEDED payment.
- New 409 codes already mapped for the database backstops: `payment_not_refundable`, `payment_state_conflict`.
