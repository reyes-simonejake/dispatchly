# backend -> qa: invoice follow-ups to cover
**From:** role-backend, 2026-12-19. **PR:** `backend/phase4a-invoice-followups`. Already covered by the API suite: `apps/api/test/integration/invoice-followups.int.test.ts` (19 cases), `apps/api/test/unit/invoice-search.test.ts`, additions to `invoice-policy.test.ts`, `db-errors-phase4a.test.ts` and `packages/shared/src/invoice.test.ts`.

**Behaviours (for e2e once the web uses them):**
1. Invoice list tiles show what is still owed (`amountDueMinor`), not totals: a part-paid invoice counts only its balance; a fully covered one counts 0.
2. Search box: by invoice number (part of it, any case), by customer name, by job reference. Combined with a status tab and a page change, results stay inside the tab and pages do not repeat rows.
3. Hostile search text: `%`, `_`, `\`, `'`, `"`, `' OR '1'='1`, 100 characters (200, nothing widened), 101 characters (the UI should stop at 100; the API answers 400), a pasted NUL (400). A manager never finds another city's invoice by name or number, even with `cityId` in the URL.
4. Printed copy shows the company's name from the API (not the mock settings) outside mock mode.
5. Void an invoice whose deposit is still PENDING: refused with "still being processed"; once the payment fails, void works. An invoice with money received still says "refund it before voiding".
6. STAFF and SUBCONTRACTOR still get 403 on `/invoices` with any `q`.

**Edge cases worth an e2e or a fixture:** a customer named with `%` or `_` (the seed has none; the API suite adds them), an erased customer ("Erased customer" is searchable by that text), a job reference search on a VOID invoice (it is still listed under the VOID status).

**How to run the API suite:** see `roles/backend/reports/2026-12-19-phase4a-invoice-followups.md`.
