# frontend: staff quote creation
**Branch:** web/quote-creation. **Status:** done, PR open. **Handoff to QA:** handoffs/2026-12-16-frontend-to-qa-quote-creation.md

## Built
- **Quotes screen** `/quotes` (nav "Quotes"; managers, and STAFF on the real API): table with SegmentTabs (all, drafts, sent, accepted, declined, expired; a SENT quote past its date reads Expired), search, mobile cards, row menu (open, copy customer link, book this job). Shared EmptyState / Truncate / SegmentTabs.
- **New quote sheet** (react-hook-form + zod): customer (fixed when opened from a customer or inquiry), type of cleaning, price-list items from `GET /price-items?cityId&serviceId` with quantity steppers (44 px targets on touch), discount (managers only) with a reason, live preview of subtotal, VAT 12% and total via the shared `computeQuoteMoney` and `formatMoney`. The deposit is never computed in the browser: it appears only from the saved quote's `depositMinor`.
- **Summary sheet**: lines, API totals with deposit and balance, Send quote (7, 14 or 30 days), read-only customer link with a Copy button (clipboard on click only, never logged), Book this job for accepted quotes.
- **Plain-language 422s**: `price_item_other_service`, `quote_service_needs_price_item`, `reassign_invalid`, `quote_needs_manager`.
- **Entry points**: customer record section "Quotes"; inquiry detail "Make a quote" (sends `leadId`).
- **Booking sheet**: preselects the quote, takes the service from `quote.service`, lists the customer's saved addresses (`GET /customers/:id/addresses`, sent as `addressId`) or a new one, and flags people outside their usual hours using `/reference` `workingWindows` (hint only; the API still ranks and checks).
- **Reassign**: a same-time person change on the calendar is one `POST /jobs/:id/reassign`.
- **Mocks** (demo only, never in the production bundle; verified `dist` has no msw): price list, addresses, create and send quote with the same 422 rules, reassign, working windows, quote `service`. `?data=empty|hostile` work.

## Skills used (what each changed)
- react-patterns: derived state over effects (address choice, service, line totals are computed in render); no effect-driven copying of query data.
- tanstack-query-best-practices: key factory entries per persona and entity, targeted invalidation (`quotes`, `jobs`), price list staleTime 5 min, queries gated by `enabled`.
- tailwind-v4-shadcn: used existing shadcn Sheet, Select, InputGroup, Field; tokens only (ink, white, lime, glass), no new colours.
- typescript-react-reviewer: found and fixed a bug before merge (booking form validated a hidden address while a saved one was shown); no `any`, no effects for derived state.
- frontend-design / impeccable / ui-ux-pro-max / web-design-guidelines: guided plain words, empty and error copy, 44 px touch targets, labels on every control, `aria-live` totals; accepted quote is the single lime-wash chip because it needs action.
- dataviz: not applicable (no charts).

## Verified in the browser (Playwright, ports 5341)
1280: create, save, send, copy panel, book with saved address, outside-hours hint, customer record entry, inquiry entry. 360 hostile: list cards, summary and price list wrap, no horizontal overflow. 768 empty: empty state, customer select empty message. Checks: lint (warnings are existing), typecheck, unit (65), build, contrast (68 pairs, 0 failing).

## API needs (for Backend)
1. **`discountReason` on `POST /quotes`** (and on `Quote`): managers must justify a discount; the form asks for it but the strict input has no field, so it is not stored.
2. Optional stored `quotes.serviceId` (already suggested by backend) so an all-custom quote can still carry a service.
3. Optional: an `addressId` on the quote so the address is chosen once, at quote time.
4. Confirm whether `POST /quotes/:id/send` emails the customer; the UI says "copy the link and send it" either way.

## Not done
- Custom (non-price-list) lines for managers; discount reason storage (see 1); a detail view for quote history. E2E untouched.
