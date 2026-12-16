# backend: Phase 3 gaps for quote creation and the calendar

**Status:** done, PR open. Additive contract only; no existing response lost a field. Crew responses are unchanged (still no price or customer billing).
**Source:** `handoffs/2026-12-15-frontend-to-backend-phase3.md` (PR #62).

## Endpoints
| Method and path | Roles | What |
|---|---|---|
| `GET /price-items?cityId&serviceId` | ADMIN, CITY_MANAGER, STAFF | Active price-list items: `{ id, serviceId, serviceName, cityId, kind, name, sizeLabel, unitPriceMinor, currency }`. VAT-exclusive minor units. RLS hides other cities' prices; `cityId` is also checked by the guard (403 outside your cities). Subcontractors get 403. |
| `GET /customers/:id/addresses` | ADMIN, CITY_MANAGER, STAFF | Saved addresses, newest first (id, cityId, label, line1, line2, postcode, contactName, accessNotes, latitude, longitude). Same customer scope as `GET /customers/:id` (STAFF: only customers they work with; others 404). The `id` is the booking `addressId`. |
| `POST /jobs/:id/reassign` `{ fromUserId, toUserId, override? }` | ADMIN, CITY_MANAGER | One call for the lane drag: the old person leaves, the new one joins at the same time and takes the lead flag. Only the new person is checked (409 `schedule_conflict` with `conflicts` and `overrideAllowed`; repeat with `override.reason`). 422 `reassign_invalid` (old person not on the job, or new one already on it) and `crew_not_eligible`. All in the request transaction, audited as `job_assignment` UPDATE (OVERRIDE when overridden). |

## Changed responses and inputs (all additive)
- `Quote.service: { id, name } | null` on create, get and list. Derived from the quote's price-list lines (first BASE line, else first priced line); null for an all-custom quote.
- `POST /quotes` takes optional `serviceId`. Every price-list line must belong to it (422 `price_item_other_service`) and at least one price-list line must exist to carry it (422 `quote_service_needs_price_item`).
- `POST /bookings`: when `serviceId` is missing and the quote has no lead, the service now comes from the quote's price-list lines (before: 422 `service_required`). Order: input, lead, quote lines.
- `GET /reference`: each person has `workingWindows: [{ startsAt, endsAt }]` (their availability windows overlapping the next 14 days, at most 60, UTC). `serviceIds` and `cityIds` were already there. Time off and booked jobs are not in it: use `GET /schedule/check`.
- `GET /jobs` rows already return every assignee (`assignees[]`, lead first) and `assigneeId` finds the job through any of them. Nothing to change; now covered by a test.
- New problem codes: `price_item_other_service`, `quote_service_needs_price_item`, `reassign_invalid`.

## Schema changes needed from the DB role
None required. Optional: a stored `quotes.serviceId` (today the service lives only in the quote's price-list lines, so a quote of custom lines only has no service, and a service cannot change after send). If added, `Quote.service` can read it with no contract change.

## How to run
`pnpm --filter @dispatchly/api typecheck lint test`; integration on throwaway PGlite, one fresh database per file: `phase3-gaps.int.test.ts` (11 tests) covers all of the above, plus the existing `phase3`, `openapi`, `reference`, `security-staff` and `leads-routing` suites.
