# db -> backend
**Task:** SEC-33 and SEC-34 from `roles/security/reports/2026-12-15-phase3-review.md`. Branch `db/phase3-security-fixes`, migrations `20261215000100_photo_pending_expiry` and `20261215000200_booking_lock`. Report: `roles/db/reports/2026-12-15-phase3-security-fixes.md`.
**Regenerate the client** is not needed (no table or column changed). Both migrations are function and index changes only.

## 1. SEC-33: photo expiry (you run the cleanup)
- A PENDING photo lives **1 hour** (`SELECT job_photo_pending_ttl()` returns `1 hour`; keep the number in one place, read it from the database if you need it). After that it does not count toward the 40 cap and `PENDING -> READY` is refused with SQLSTATE `23514` ("the upload window of photo ... has expired; announce the photo again"). Map it to 409 `upload_expired` (the confirm route) and tell the client to announce again. The signed upload link already lives 5 minutes, so this only hits stale or replayed confirms.
- The cap error is unchanged: `23514` "job ... already has 40 photos" -> 409 `photo_limit_reached`. It is now exact (per-job lock), and abandoned announces no longer cause it.
- **Sweeper:** `SELECT * FROM app_job_photos_expire_pending(500)` returns `("id", "jobId", "storageKey")` for every row it soft-deleted (`deletedAt = now()`), limit 1..5000, oldest first, skips rows another sweeper has locked. Run it as role `SYSTEM` with `app.company_id` set (one call per company, same pattern as the quote sweep; loop while it returns the full limit). It is idempotent. STAFF and SUBCONTRACTOR get `42501`. A CITY_MANAGER running it would only touch their cities (RLS), so use SYSTEM.
- **After it returns, delete each object** by `storageKey` (ignore "not found"). If the process dies between the commit and the delete, the leftovers are rows with `status = 'PENDING' AND "deletedAt" IS NOT NULL` (read them as SYSTEM and delete the objects again). There is no flag that says "object removed"; deleting an absent object must be harmless.
- Suggested schedule: every 15 minutes. Audit: one summary row per run with the count is enough (the photos are not personal data in themselves; the keys must not be logged with any signed token).
- **Manager delete:** the existing policy already lets a manager of the city soft-delete any photo (`UPDATE job_photos SET "deletedAt" = now() WHERE id = ...`), which frees the slot; crew get `42501` "crew cannot edit or remove a photo". Only the API route is missing (SEC-33 asked for it). Remove the object after the update, as above.
- Reading photos: the field read policy already hides soft-deleted rows; managers still see them (filter `deletedAt IS NULL` in the list query).

## 2. SEC-34: booking lock (nothing to change)
- `job_assignments_slot` (and a reschedule through `jobs_sync_assignments`) now takes `pg_advisory_xact_lock(hashtextextended('job_assignments:' || userId, 0))` for managers and the owner. Same-person bookings queue until the other transaction commits or rolls back; the loser gets the same `23P01` as before (-> 409 "double booked"). Single-use audited overrides are unchanged.
- **Keep the booking transaction short** (do not call out to other services between the assignment insert and the commit): the lock is held until commit.
- **Multi-person writes:** when one request assigns several people, insert them in `userId` order (a deadlock needs two transactions that take two people's locks in opposite orders; the reschedule trigger already orders them). If you ever see `40P01`, retry the whole transaction once.
- Under REPEATABLE READ or SERIALIZABLE the waiting transaction would get `40001`; the API uses READ COMMITTED, which the fix relies on (a fresh snapshot per statement). Do not raise the isolation level on these routes without telling db.

## 3. Not done here
- SEC-32 (crew address window): waiting on a product decision; options are in the report. Backend and db change together when decided.
- SEC-36 (`app_quotes_expire_due(limit)` returning ids): not part of this task; still open. Say so if you want it as `20261215000300`.
