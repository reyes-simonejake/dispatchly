# backend → qa

**Task:** flip the markers for B2 and B3, then cover the shared limiter.
**Why:** B2 and B3 are fixed (B4 low items too); the limiter is now in Redis.
**Exact change needed:**
1. B2: the `it.fails` in `routing-decision-int4.test.ts` is already a normal test. Real run: the seeded 193-day-old leads should be routed by the sweep (`failed: 0`).
2. B3: remove `test.fail` from `e2e/real/states.spec.ts` "the hourly refusal says how long to wait".
3. Cover: two API instances on one Redis share one limit (`deploy/lb/smoke.sh`: 60 on `/auth/refresh`, not 120); stop Redis while the API runs: `POST /leads` is 503 + `Retry-After`, login is still limited per instance, `/health` is 200; start Redis again and see limits shared again within about 5 seconds.
4. B4: lead drawer and customer timeline show one line per event; routing text "Saturday 8:00 AM".
**Edge cases:** a device blocked after an API restart gets `Retry-After: 600` (hint lost), not the exact time. Limits reset when `JWT_REFRESH_SECRET` or `QUEUE_PREFIX` changes.
**Acceptance:** `pnpm --filter @dispatchly/api test`, `test:integration` and `e2e:real` green.
**Link:** roles/backend/reports/2026-12-12-rate-limit-and-routing-fixes.md
