# backend → devops

**Task:** match deploy config and `.env.example` to the new boot rules.
**Why:** a production API now refuses to start without them (SEC-26, SEC-08).
**Exact change needed:**
1. `TRUST_PROXY` must be set in production: `1` behind one platform proxy. Add a smoke check that a forged `X-Forwarded-For` does not change the rate-limit bucket, and that two real clients get separate buckets.
2. `DATABASE_URL` must be `dispatchly_api` (not the owner, not a superuser or BYPASSRLS role, nor a member of one). The database must be reachable at boot.
3. Add to `.env.example`: `INTAKE_COMPANY_MAX_PER_HOUR=200`, `SESSION_MAX_DAYS=30`.
4. Run one API instance until the in-memory limiters move to Redis.
**Acceptance:** hosted API boots, `/health/ready` is 200.
**Link:** `roles/backend/reports/2026-12-11-phase2-security-fixes.md`
