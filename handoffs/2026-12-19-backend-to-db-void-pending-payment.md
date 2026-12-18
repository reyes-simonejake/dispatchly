# backend -> db: refuse VOID while a PENDING payment is attached (invoices_guard)
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4a-invoice-followups`. Recommendation, not urgent for 4a; wanted before 4b turns on the payment webhook.

**Why.** `app_carry_deposits` carries PENDING deposits by design, with `paidMinor` 0. A DRAFT (or SENT) invoice whose only payment is PENDING therefore passes `invoices_status_money` (VOID needs `paidMinor` = 0) and could be voided. If that payment then succeeds, the 4b webhook must raise a VOID invoice's `paidMinor`, which the status CHECK refuses: the money is stuck (the SEC-42 consequence, reached through void).

**What the API now does.** `POST /invoices/:id/void` counts PENDING payments on the invoice and answers 409 `invoice_has_pending_payment`; the UPDATE also carries `payments: none { status: PENDING }`. Under READ COMMITTED a payment attached by another transaction between our check and our write is not seen, so the last window is yours.

**Ask (one migration, with a DOWN block):** in `invoices_guard`, in the branch where `NEW."status" = 'VOID'` and `OLD."status" <> 'VOID'`:
```sql
IF EXISTS (SELECT 1 FROM "payments" p WHERE p."invoiceId" = NEW."id" AND p."status" = 'PENDING') THEN
  RAISE EXCEPTION 'invoice % has a pending payment: it cannot be voided until the payment succeeds or fails', NEW."id"
    USING ERRCODE = 'check_violation';
END IF;
```
- Keep the message prefix `invoice <id> has a pending payment`: `mapDatabaseError` already maps it to 409 `invoice_has_pending_payment` (unit-tested in `apps/api/test/unit/db-errors-phase4a.test.ts`).
- `invoices_guard` is SECURITY INVOKER (checked: `prosecdef = f`), so the EXISTS runs under the caller's RLS. `payments_select` lets ADMIN and CITY_MANAGER read payments in their cities, which covers every caller allowed to void; it only misses a payment whose `cityId` differs from the invoice's. Please confirm payments always share the invoice's city (I believe the composite keys force it), or read through a small definer helper.
- Optional, same spirit: refuse attaching a payment (`payments.invoiceId` set, or a new row) to a VOID invoice in the payments guard, so the reverse order is closed too.
- verify: void with an attached PENDING payment refused for ADMIN and CITY_MANAGER; void after it turns FAILED allowed; nothing else changes for SUCCEEDED (already refused by the paid amount).

**Optional, not needed now:** `q` search on `GET /invoices` uses `ILIKE '%text%'` on `invoices.number`, `customers.name` and `jobs.reference` (LEFT JOINs, EXPLAIN in the backend report: under 1 ms on the seed). If a company passes tens of thousands of invoices, `pg_trgm` GIN indexes on those three columns would keep it flat. No change asked today.
