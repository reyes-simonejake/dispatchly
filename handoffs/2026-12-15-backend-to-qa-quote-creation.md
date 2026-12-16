# Backend to QA: quote creation gaps

Please cover in e2e: price list visible to STAFF and hidden from a subcontractor (403) and from other cities; customer addresses 404 for STAFF without a link to the customer; creating a quote with a mismatching `serviceId` (422); `POST /jobs/:id/reassign` success, busy target 409 then override, and that nothing changes after a refusal. Integration coverage is in `apps/api/test/integration/phase3-gaps.int.test.ts`.
