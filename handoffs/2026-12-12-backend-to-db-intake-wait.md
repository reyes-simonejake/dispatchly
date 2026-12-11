# backend → db

**Task (optional, low):** make the public-intake hourly refusal say how long to wait.
**Why:** `app_public_lead_intake` raises `P0429` when a device used its hour but not when it opens again. The API now estimates it from a Redis counter; after a restart or flush the estimate is a flat 600 s.
**Exact change needed:** in the `P0429` raise, add `DETAIL = '<seconds>'` where seconds = the oldest of the device's counted leads + 1 hour - `p_now`, rounded up, at least 1. No schema change; a new migration replacing the function. Tell backend and the API will read it from the error and drop the estimate.
**Edge cases:** the counted leads are those with the same fingerprint in the last hour (as today).
**Acceptance:** a refused call carries the seconds in the error detail.
**Link:** roles/backend/reports/2026-12-12-rate-limit-and-routing-fixes.md
