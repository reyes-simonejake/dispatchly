# security → devops
**Task:** make the hosted and example configuration fail closed and use the least-privileged DB login.
**Why:** the runtime `DATABASE_URL` is the owner/superuser, so `RESET ROLE` escapes RLS (confirmed). A host without `NODE_ENV=production` accepts placeholder JWT secrets and serves `/docs`.
**Exact change needed:**
- **SEC-08 (Low)** after PR #15 merges: in `.env.example:8`, set `DATABASE_URL` to `dispatchly_api` (keep `DIRECT_URL` = owner for migrations), and do the same in hosted secrets. Consider a CI integration variant that connects as `dispatchly_api`, after `ALTER ROLE dispatchly_api PASSWORD` in a setup step with a throwaway value.
- **SEC-06 (Medium, host side)**: set `NODE_ENV=production` and generated secrets (`openssl rand -base64 48`) on the API host. Add a post-deploy smoke step: `/docs` returns 404 and `/health/ready` returns 200.
- **SEC-11 (Low)**: decide the public-demo account policy with db (nightly reseed; demo admin cannot change users or settings).
- **SEC-15 (Info)**: align CI `postgres:16-alpine` (`.github/workflows/ci.yml:97`) with compose `postgres:19-alpine`, and pin service images by digest.
**How to retest:** `psql "$DATABASE_URL" -c "select current_user"` on the host prints `dispatchly_api`. Deploy smoke shows `/docs` 404 in production.
**Acceptance:** preview/production env documented and the smoke step present in the deploy workflow.
**Link:** roles/security/reports/2026-12-07-phase0-review.md
