# backend → frontend

**Task:** adopt the contract changes of `backend/phase2-security-fixes`.
**Why:** new fields and endpoints replace build-time settings and derived name lists.
**Exact change needed:**
1. Badge leads with `matchUnverified: true`; managers clear it with `POST /leads/:id/verify-match`. Add both to the mock.
2. STAFF may see `routingExplanation` = "Assigned to you by a manager". Do not parse the text.
3. Use `GET /reference` for city, service and assignee names, and `GET /public/widgets/:widgetKey` for `/book` instead of `VITE_WIDGET_CITIES` / `VITE_WIDGET_SERVICES`.
4. `POST /customers`: handle 403 `customer_not_added` and 429. `Retry-After` is readable now.
5. Send every body as `application/json` (415 otherwise).
6. After sign-out elsewhere, a request may answer 401 `session_stale` once; the existing refresh-and-retry covers it.
**Still not built:** HttpOnly refresh cookie, lead status change, reply, manual add, tags, notifications, live push.
**Deployed preview:** its web origin must be in the API's `CORS_ORIGINS`; none is configured yet (nothing is hosted).
**Acceptance:** web typecheck and tests pass against the new schemas.
**Link:** `roles/backend/reports/2026-12-11-phase2-security-fixes.md`
