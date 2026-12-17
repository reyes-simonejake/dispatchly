# Frontend report: quote reason and address, reopen override, Add customer sheet
Branch `web/quote-reason-reopen-override`. Screenshots in `screenshots/2026-12-17-quote-reason-reopen/`.

## What changed
1. **Quote sheet** (`components/quotes/quote-sheet.tsx`)
   - Sends `discountReason` (trimmed) with the discount, and leaves it out when there is no discount (fixes the 422 against the real API).
   - "Why the discount?" appears only when a discount is entered; checked with the contract's `DiscountReason` (3 to 500 characters, was max 300). The field is a textarea capped at 500.
   - Address picker ("Address (optional)") for ADMIN and CITY_MANAGER only; the saved-addresses query is not even enabled for anyone else (SEC-39). The sent `addressId` must be in the loaded list. Loading, error and no-saved-address states are written out.
   - API codes mapped to plain words in `api/client.ts`: `discount_reason_required`, `discount_reason_without_discount` (under the reason field), `address_not_found` (under the picker), `quote_frozen`, `quote_address_needs_manager`, `address_required`.
   - Quote summary shows "Why the discount" for staff; the `LEGACY_DISCOUNT_REASON` text is hidden.
2. **Booking sheet**: preselects the quote's `addressId` (then the newest saved address); the manager may change it. `address_required` switches to typing an address with the message under the street field.
3. **Reopen dialog** (`components/jobs/reopen-dialog.tsx`, board and job sheet): now owns the request. On 409 `schedule_conflict` it stays open, says who is busy and why (the shared `ConflictList`, extracted from the booking clash dialog), and for managers shows a required "Why reopen anyway?" (5 to 500) with a "Reopen anyway" button that resends the same request with `override: { reason }`. Non-managers see the clash and no override. Other failures (for example `job_invalid_transition`) show inside the dialog. Reopen is only offered for DONE jobs (board drop DONE to Cleaning now, job sheet button). New non-optimistic `reopen` mutation in `use-job-mutations.ts`.
4. **Add customer sheet** (`routes/customers.tsx`): `CustomersHeader` is rendered once above `QueryView`; the list hands it the download through a ref. The sheet and what was typed now survive loading, empty and loaded states.
5. **Mock mode mirrors the rules** (`mocks/phase3.ts`, `phase3-data.ts`): reason required with a discount and refused without (422), 3 to 500 (400 with field), `address_not_found`, STAFF cannot send `addressId` (403), addresses route managers only, quotes carry `discountReason` and `addressId`, booking defaults to the quote's address and answers `address_required`, reopen checks the crew's calendar (409 `schedule_conflict`, then override with a reason).

## Verified in the browser (Playwright MCP, mock mode)
- Quote with discount: empty reason shows "Say why the discount was given."; "ab" shows the 3 character message; the POST body carried `discountReason` and `addressId`; summary shows the reason. 1280px dark and 360px (hostile 500+ character script-tag text wraps, no horizontal scroll).
- Booking sheet opened on an accepted quote with an address: the quote's address was preselected, not the newest.
- Reopen: clash listed with name and time (time off), override field validated at 5 characters, "Reopen anyway" reopened and showed the toast; 360px and light theme checked.
- Add customer: in the slow scenario, pressed Add customer during loading, typed, waited for the list: sheet stayed open with the text.

## Not covered
- STAFF quote form was not seen in the browser: in the demo the STAFF persona is a cleaner who cannot open Quotes. The code gates on the role.
- `PATCH /quotes/:id` (edit a draft) is not built; no UI asked for it yet.
- Non-manager reopen clash (no override) could not be reached in the demo, since only managers see the dialog.

## Checks
See the PR description for lint, typecheck, unit and e2e mock results.

## For QA
`handoffs/2026-12-17-frontend-to-qa-quote-reason-reopen-override.md`. Flip the `test.fail` in `e2e/real/customers-sheet.spec.ts`: the defect is fixed.
