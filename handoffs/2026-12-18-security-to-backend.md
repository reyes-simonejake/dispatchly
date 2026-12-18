# security → backend
**Task:** PR #92 can merge as is. Two follow-ups: retire the in-transaction SYSTEM step once db ships `app_carry_deposits` (SEC-41), and design 4b with the notes in section 4 of the report.
**Why:**
- The elevation is not exploitable today. Probes run as `dispatchly_api` showed:
  - it is restored on success, on a JS throw, and on a DB error (the aborted transaction gives 25P02);
  - there is no pool leak;
  - cross-quote, cross-city, cross-company and double attaches are all refused.
- But it is a general "run any callback as SYSTEM" method on a shared service, guarded only by a comment. Any query in flight on the same `tx` during the window (for example `Promise.all`) also runs as SYSTEM.

**Exact change needed:**
1. **SEC-41 (Low), now:** add a unit test that `apps/api/src` has exactly one call site of `asSystemInCurrentTransaction(` (in `invoices.service.ts`), so a second use fails CI rather than review.
2. **SEC-41 (Low), when db ships `app_carry_deposits`:**
   - Replace `carryDeposits` with one `SELECT app_carry_deposits($1)`.
   - Compare the returned carried amount with the priced `paidMinor` (409 `state_conflict` on mismatch).
   - Delete `asSystemInCurrentTransaction`.
   - This must happen before any 4b payment or refund route merges.
3. **4b:** do not add a second SYSTEM elevation for manager cash entry or refunds. Ask db for a definer function or a policy instead. The rest of the 4b checklist (signature on the raw body, `webhook_events` insert first, amounts from the server-side invoice and checked against `amount_received`, company from the stored payment, test keys and livemode false enforced at boot, Idempotency-Key on refunds) is in section 4 of the report.

**Acceptance:**
- The guard test is in the unit suite.
- After the db function lands, `grep -rn asSystemInCurrentTransaction apps/api/src` is empty and `invoices.int.test.ts` still passes as `dispatchly_api`.

**Link:** roles/security/reports/2026-12-18-phase4a-invoice-api-review.md
