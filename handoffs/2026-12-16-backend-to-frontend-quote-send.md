# backend -> frontend (and qa): what "Send quote" does, custom lines, what is NOT there yet
From role-backend, 2026-12-16. Full text: `apps/api/README.md` ("What POST /quotes/:id/send does") and `/docs`.

- `POST /quotes/:id/send` does NOT e-mail or text anyone. It freezes the price, sets `validUntil`, returns `publicToken`, moves an early-stage lead to Quoted and queues ONE row in the messages log (demo-log, masked recipient). The logged text does NOT contain the link. Safe UI copy: "Quote sent. We noted it in the message log. Copy the link and send it to the customer." Do not say "emailed".
- Response shapes are unchanged. No contract change in this PR.
- Custom lines already work for managers: `lines: [{ description, unitPriceMinor, qty }]` (no `priceItemId`). STAFF get 403 `quote_needs_manager`, same as a discount. An all-custom quote has `service: null`; to carry a service, send `serviceId` plus at least one price-list line.
- NOT available yet (waiting on a DB migration, see handoffs/2026-12-16-backend-to-db-quote-discount-reason-address.md): `discountReason` and a quote `addressId`. Keep asking for the reason in the form but do not claim it is saved. Until then the address stays chosen at booking time. I will tell you when the PR lands; both will be additive and optional.
