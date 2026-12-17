# frontend -> qa
**Task:** cover the new quote reason and address, the reopen clash override, and flip the Add customer `test.fail`.
**Report:** roles/frontend/reports/2026-12-17-quote-reason-reopen-override.md

**UI cases**
1. Quote sheet, manager: no discount means no "Why the discount?" field and no `discountReason` in the POST. Type a discount: the field appears, required; empty gives "Say why the discount was given."; "ab" gives "Say why in at least 3 characters."; 500 characters is accepted, the field stops at 500. Clear the discount again: the reason is not sent.
2. Quote sheet, manager: "Address (optional)" lists the customer's saved addresses; the chosen `addressId` is in the POST; leaving it alone sends none. Real API: 422 `address_not_found` shows under the picker.
3. Quote sheet, STAFF (real API): no address picker, and no `GET /customers/:id/addresses` call is made.
4. Quote summary shows "Why the discount" for a discounted quote; a legacy quote with the text "Discount recorded before reasons were required" shows nothing.
5. Booking sheet: for a quote with an `addressId`, that address is preselected (not the newest); changing it books the other one. A quote with no address and no saved ones: 422 `address_required` shows under "Street address".
6. Reopen (board drop and job sheet), DONE job whose crew has time off or another job at that time: dialog stays open, lists the person and the clash; "Why reopen anyway?" needs 5+ characters; "Reopen anyway" resends the same `reason` plus `override: { reason }`; success closes it and the job is In progress. A short reason is refused in the browser. SCHEDULED or IN_PROGRESS never offer reopen; a stale 409 `job_invalid_transition` shows inside the dialog.
7. Customers: press "Add customer" while the list is still loading (slow the second page), type; the sheet stays open with the text after the list lands. Remove the `test.fail` marker in `e2e/real/customers-sheet.spec.ts`.

**Hooks:** test ids unchanged (`reopen-dialog`, `quote-totals`, `quote-summary`); new `quote-discount-reason`, `reopen-problem`.
