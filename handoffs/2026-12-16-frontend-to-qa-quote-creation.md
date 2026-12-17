# frontend -> qa: staff quote creation, booking with saved addresses, one-call reassign
Mock mode: `pnpm --filter @dispatchly/web dev`, persona Morgan (ADMIN, `usr-morgan`) or Liza (CITY_MANAGER). Data modes: `?data=empty|hostile|normal`.

## Routes and selectors
- `/quotes` (ADMIN, CITY_MANAGER; STAFF only against the real API). Header button `New quote`; `?new=1` opens the sheet. Segment tabs (`Show quotes`): All, Drafts, Sent, Accepted, Declined, Expired, with counts. Row menu (`Actions` button, label is "<customer>, <total>"): `Open details` / `Open and send`, `Copy customer link`, `Book this job` (accepted only). `?open=<quoteId>` opens the summary sheet.
- New quote sheet (`role=dialog`, title "New quote"): `#field-customerId`, `#field-serviceId` (select triggers), price list `ul[aria-label="Price list"]`, per item `group[aria-label="Quantity of <item name>"]` with buttons `One more, Quantity of <name>` / `One fewer, ...` and a numeric input; `#quote-discount`, `#quote-discount-reason` (managers only); `data-testid="quote-totals"` (live preview: Subtotal, Discount, VAT 12%, Total; no deposit); `data-testid="quote-problem"` for the 422 price-list codes; submit `Save quote`.
- After saving: `data-testid="quote-summary"` with `data-testid="quote-saved-money"` (deposit and balance come from the API), draft footer `Send quote` and a `#quote-days` select; after sending `data-testid="quote-link-panel"` holds a read-only input with `<origin>/quote/<token>` and a `Copy link` button.
- Customer record: section "Quotes" (`ul[aria-label="Quotes for this customer"]`, `New quote` button; customer is fixed). Inquiry detail: `Make a quote` button (needs a linked customer; passes `leadId`).
- Booking sheet: `initial.quoteId` preselects the quote (from Quotes: row menu `Book this job`). When the quote has a service the field is read-only (`data-testid="booking-service"`); `#bk-address` lists saved addresses plus `A new address` (then `#bk-line1`, `#bk-postcode`, `#bk-access` appear); `data-testid="saved-address-note"`; crew suggestions can show `data-testid="outside-hours"` ("Outside their usual hours") from `/reference` `workingWindows`.

## Flows to cover
1. Create (price items, qty, discount with reason, totals match `computeQuoteMoney` for subtotal/VAT/total) -> save -> send -> copy link -> link opens the public page `/quote/<token>` -> accept -> status Accepted -> Book this job with a saved address.
2. STAFF (real API): no discount fields, no custom lines; a discount sent anyway is 403 `quote_needs_manager`. SUBCONTRACTOR: no Quotes nav, `/quotes` shows the permission state, no price-list request is ever made.
3. 422 `price_item_other_service` and `quote_service_needs_price_item` show plain words in `quote-problem`.
4. Empty (`?data=empty`): "No quotes yet" empty state, customer select says there are no customers. Hostile: long customer and line names wrap, no horizontal scroll at 360.
5. Lane drag to a different person at the same time makes ONE `POST /jobs/:id/reassign` (no reschedule/assign/unassign); a time change plus a new person still uses the old sequence.

## Known gaps (not bugs)
- The discount reason is asked for but `POST /quotes` has no field for it; it is not stored (request sent to backend).
- A quote has no address in the contract; the address is chosen when booking.
- E2E tests that may now fail because of this change (QA-owned, not edited): any that count nav items or assume the Quotes entry is absent; any that open the booking sheet and type `#bk-line1` straight away (it is hidden while the customer has a saved address and `#bk-address` is not set to `A new address`).

## CI result on this PR (first run)
Fail because of this change (QA-owned, not edited): `e2e/tests/smoke.spec.ts:33` "sees exactly the nav items for the role" (admin, aurelia, marisol; Quotes is a new nav item after Inquiries), `smoke.spec.ts:46` role switcher nav list, `e2e/tests/phase3.spec.ts:292` "a quote the customer accepts shows up in the booking list and can be booked" (the street and postcode fields are hidden while a saved address is selected; pick `A new address` or assert the saved one).
Flaky, passed or unrelated: `a11y.spec.ts:88` Inquiries (rows did not load in 7 s), real `story.spec.ts:126` (passed on rerun), `phase3.spec.ts:138` crew phone view (already failing on main).
