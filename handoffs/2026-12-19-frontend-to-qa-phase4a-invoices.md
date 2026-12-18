# frontend -> qa
**Task:** update the specs that still describe the old invoice screen, and add cases for the new one.
**Report:** roles/frontend/reports/2026-12-19-phase4a-invoices.md

**Existing specs that now fail (11), all expected**
1. `a11y.spec.ts` Invoices (light, dark) and `data-modes.spec.ts` "status chips stay readable" Invoices (4 cases): the ready check waits for a "Send reminder" button, which is 4b. Wait for the "All invoices" segment tab or the first `[data-invoice-row]` instead.
2. `data-modes.spec.ts:24` empty Invoices: the action is now the link "See finished jobs" (header: "Invoice a finished job"), not "Create an invoice".
3. `data-modes.spec.ts:156` hostile: the cut text is the invoice number `INV-LIVE-...` shown without the "# " prefix.
4. `access.spec.ts:143` invoices: `/api/invoices` is gone; the path is `/api/v1/invoices` and the body is `{items,total}`.
5. `smoke.spec.ts:33` and `flows.spec.ts:84`: partner teams no longer have "My invoices".

**New UI cases**
1. Manager opens an invoice, Send invoice with 0 days: status Sent, due date equals issued date. A second send is refused with the plain 409 text.
2. Void: 2 characters refused in the browser; 3 accepted; invoice is VOID and the Void tab count rises; a part-paid invoice shows the void button disabled with the reason.
3. Preview and print: shows no discount reason and no void reason; VOID amount due reads "Nothing, it is void".
4. Job sheet on a DONE job: "Create invoice" (no quote opens the editor; quoted job creates a draft and goes to `/invoices?open=id`); a job with a live invoice shows "Open INV-...". Not shown for non-DONE jobs or for STAFF.
5. STAFF and SUBCONTRACTOR: no Invoices nav item; `/invoices` shows the permission-denied page; real API: 403.
6. 360px: no horizontal scroll on the list and sheet, normal and hostile data.

**Hooks:** `data-invoice-row` on list rows; dialogs by role and name ("Send invoice", "Void this invoice", "Preview and print").
