# Backend to frontend: your Phase 3 gaps are in

All additive; shapes are in `packages/shared` (`PriceListItem`, `CustomerAddress`, `ReassignJobInput`, `AssignablePerson.workingWindows`, `Quote.service`) and in `/docs`.

1. Price list: `GET /price-items?cityId=&serviceId=` (managers and STAFF).
2. Saved addresses: `GET /customers/:id/addresses`; use `id` as `addressId` in `POST /bookings`.
3. Quote service: `Quote.service {id,name}|null`; `POST /quotes` accepts `serviceId` (422 `price_item_other_service`, `quote_service_needs_price_item`). Booking no longer needs `serviceId` when the quote has price-list lines.
4. Move a job to another person: `POST /jobs/:id/reassign { fromUserId, toUserId, override? }`; same 409 `schedule_conflict` and override flow as assign. Only the new person is checked.
5. `GET /reference` people now carry `workingWindows` (next 14 days, UTC) next to `serviceIds` and `cityIds`.
6. Job list rows already carry every assignee in `assignees[]` (lead first); `assigneeId` matches any of them. No change was needed.

Also from PR A (security fixes): reopen needs `{ reason }` (see `handoffs/2026-12-15-backend-to-frontend-security-fixes.md`).
