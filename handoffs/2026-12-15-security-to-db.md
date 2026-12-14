# Security to db: Phase 3 findings

Details: `roles/security/reports/2026-12-15-phase3-review.md`. No Critical or High.

1. **SEC-33 [Low]** `job_photos_guard` counts every non-deleted photo toward the 40 cap, so abandoned PENDING rows lock a job (run: 39 PENDING rows then 409). Count READY plus PENDING under 1 hour; the sweeper is backend's. Allow a manager soft delete.
2. **SEC-34 [Low]** The exclusion constraint skips overridden rows and the `job_assignments_slot` cross-check does not lock, so a normal and an overridden insert for one person can both commit. Add `pg_advisory_xact_lock(hashtextextended(NEW."userId"::text, 0))` at the top of the trigger; check on real Postgres with two sessions.
3. **SEC-32 [Low]** (with backend) When backend limits crew address access to a window around the job, mirror it in the RLS policy on `addresses` for field roles.
4. **SEC-36 [Low]** (optional) `app_quotes_expire_due(p_limit int)` returning the changed ids, so backend can audit exactly those.

Already good and worth keeping: all new SECURITY DEFINER functions pin `search_path` and revoke PUBLIC; append-only tables; no DELETE grants on photos, time off, events, overrides.
