# backend → security
**Task:** re-verify SEC-39 and SEC-40.
**Why:** both findings are fixed in the API; please confirm and close.
**Exact change needed (to check):**
- SEC-39: `GET /customers/:id/addresses` is `@Roles("ADMIN", "CITY_MANAGER")` on the method. Repeat the LOST-lead probe: staff1 should get 403 `role_forbidden` with no address text.
- SEC-40: `customerScopeWhere` (`apps/api/src/customers/customers.service.ts`) adds `siteVisibleJobWhere(now)` (`apps/api/src/jobs/site-window.ts`) to the STAFF job branch, built from `SITE_LEAD_HOURS` and `SITE_RETENTION_HOURS`. The lead branch is unchanged, matching `app_staff_lead_customer_ids()`. Check that the filter matches `app_job_site_visible()` (opens inclusive, closes exclusive, DONE/PAID on completedAt, CANCELLED on cancelledAt).
- The optional db change you suggested (narrowing the lead path in `app_staff_lead_customer_ids()`) was not made; no db handoff written, since the address route no longer serves STAFF. Your call whether it is still wanted.
**Acceptance:** SEC-39 and SEC-40 marked closed in the next security report.
**Link:** roles/backend/reports/2026-12-17-sec39-sec40-customer-scope.md
