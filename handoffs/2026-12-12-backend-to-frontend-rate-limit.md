# backend → frontend

**Task:** read the new wait times and the form-closed state; drop the duplicate-line workaround if you added one.
**Why:** the booking form said "wait about a minute" for a block that lasts up to an hour (B3).
**Exact change needed:**
1. `POST /leads` 429 now always sends `Retry-After` (seconds). The hourly per-device block sends the real time left (up to 3600), so show it as minutes or hours. CORS exposes the header.
2. New: `POST /leads` can answer 503 `rate_limit_unavailable` with `Retry-After: 5` while the rate limiter is down. Show "We cannot take requests right now, try again in a moment", not a generic error. Nothing was saved.
3. The lead drawer and customer timeline no longer receive the automatic "Lead received from the website form." line. Keep your generated "Asked about ..." line; do not add the old one back.
4. Routing text now reads like "starts first (Saturday 8:00 AM)". Nothing to parse.
**Acceptance:** `e2e/real/states.spec.ts` "the hourly refusal says how long to wait" passes (remove its `test.fail`).
**Link:** roles/backend/reports/2026-12-12-rate-limit-and-routing-fixes.md
