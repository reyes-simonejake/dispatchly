# security → backend
**Task:** close two Low gaps where STAFF can still reach customer site data outside the SEC-32 window.
**Why:** SEC-32 is closed for crew routes, but the new saved-address route (#66) gives STAFF gate codes with no time limit, and the API customer scope relies on RLS alone.
**Exact change needed:**
1. **SEC-39 (Low):** `GET /customers/:id/addresses` (`apps/api/src/customers/customers.controller.ts:81-87`) is open to STAFF through the class `@Roles`. A STAFF member whose only link is a LOST lead from 2025 got every address with `accessNotes` ("Gate code 4821", "Office key 7730"). Make the method `@Roles("ADMIN", "CITY_MANAGER")`. Booking is manager-only and the web app does not call this route, so nothing breaks. If STAFF need it later, drop `accessNotes`, `contactName` and coordinates for STAFF and require an open lead.
2. **SEC-40 (Low, defence in depth):** `customerScopeWhere` (`apps/api/src/customers/customers.service.ts:92-100`) matches any job the STAFF member was ever on. Add the SEC-32 window to the job branch, using `SITE_LEAD_HOURS` and `SITE_RETENTION_HOURS` from `jobs/site-window.ts` (scheduledStart <= now + 24h, and the job is open or was completed or cancelled less than 48h ago). Pin it with a unit test.
**Acceptance:** staff with only an old LOST lead get 403 on `/customers/:id/addresses`; a unit test shows `customerScopeWhere` excludes a job closed more than 48h ago and one starting more than 24h ahead; existing `phase3-gaps` and `security-phase3` suites still pass.
**Link:** roles/security/reports/2026-12-17-phase3-followups-review.md
