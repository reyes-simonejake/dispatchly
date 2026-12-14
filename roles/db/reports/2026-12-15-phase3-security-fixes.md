# DB report: Phase 3 security fixes (SEC-33, SEC-34)
Branch `db/phase3-security-fixes`. Verify: **120/120** on PGlite (fresh migrate + seed) and **120/120 on real PostgreSQL 16.16** (docker `postgres:16-alpine`, `migrate deploy`, seed, verify). Two-session race script on PG 16: passes with the fix, fails without it. SEC-32 not touched (waiting on a decision); SEC-36 not part of this task.

## Migrations (new; no applied migration edited; each has a DOWN block)
1. `20261215000100_photo_pending_expiry` (SEC-33)
   - `job_photo_pending_ttl()` = 1 hour (one place).
   - `job_photos_guard` (replaced): the 40 cap counts READY rows plus PENDING rows younger than the ttl, and runs under a per-job advisory lock so the cap is exact, not approximate. A PENDING to READY move after the ttl is refused (`23514`, "upload window ... expired"). Crew still cannot edit or remove.
   - `app_job_photos_expire_pending(p_limit int default 500)`: SECURITY INVOKER (RLS applies), managers and SYSTEM only (`42501` for crew), soft-deletes stale PENDING rows oldest first, `FOR UPDATE SKIP LOCKED`, returns `id, jobId, storageKey` so backend can remove the objects. Limit 1..5000. Idempotent.
   - Index: `job_photos_pending_live_idx (createdAt) WHERE status='PENDING' AND deletedAt IS NULL` replaces `job_photos_pending_idx` (which kept every swept row and was unused).
   - A manager can already soft-delete any photo of their city (policy `job_photos_manager`, FOR ALL); verify now proves it and that it frees the slot. Only the API route is missing.
2. `20261215000200_booking_lock` (SEC-34): `CREATE OR REPLACE` of `job_assignments_slot` and `jobs_sync_assignments`. Both take `pg_advisory_xact_lock(hashtextextended('job_assignments:' || userId, 0))` (managers and owner only; crew cannot write there and must not queue on a lock). `jobs_sync_assignments` locks a job's people in user-id order so two reschedules sharing crew cannot deadlock. No table, constraint or index change.

## Design choice for SEC-34 (why a lock, not a constraint redesign)
The exclusion constraint stays: it is the race-proof guard for normal vs normal. It cannot see overridden rows (its `WHERE` excludes them), and an override has to stay a deliberate, audited, single-use exception, so the overlap against overridden rows must be a read in the trigger. A read is only safe if writers for one person are serialised, hence the lock. Kept as before: `schedule_overrides` append-only + audit row, `job_assignments_override_once` (unique), override only covers its own job, person and window, SQLSTATE `23P01` (backend's 409 mapping unchanged). The real race needs an override already attached to B (because a third booking C conflicts with B) and a normal A that overlaps B but not C; that is the scene in `race-check.ts`.

## Evidence
| Check | Result |
|---|---|
| `pnpm --filter @dispatchly/db verify` on PGlite | 120 passed, 0 failed |
| same on PostgreSQL 16.16 (docker) | 120 passed, 0 failed |
| `race-check.ts` on PG 16 with the fix | session 1 (overridden B) committed, session 2 (normal A) refused 23P01; only C and B remain |
| same with the OLD `job_assignments_slot` body put back (negative control) | both committed: A and B overlap, A has no override. The race was real and the lock closes it |
| EXPLAIN (seq scan off) sweeper pick | Index Scan using `job_photos_pending_live_idx`, then LockRows, Limit |
| EXPLAIN cap count | Bitmap scan on `job_photos_jobId_kind_createdAt_idx` (40 rows at most per job) |
| `prisma validate`, `tsc --noEmit` | clean (the Prisma schema did not change) |

New verify checks (5): stale PENDING rows do not count (45 abandoned rows, new announce works, the 41st live photo still fails); expired upload cannot be confirmed by owner or crew while a fresh one can; the sweeper (limit, keys, soft delete only, idempotent, READY and fresh untouched, crew refused, other city's manager sees nothing, bad limit refused); manager soft delete frees a slot while crew are refused, and the cap takes the per-job lock; the booking lock is in both function bodies, is actually taken per person on insert (counted in `pg_locks`), a normal row still cannot overlap an overridden row (23P01), and a reschedule of a two-crew job still works.

## What PGlite cannot prove (and what did)
- PGlite runs one connection at a time, so it cannot show any race: the SEC-34 and cap-exactness checks there prove only that the lock is taken (`pg_locks` count, function source) and that the sequential rules still hold. It would pass with or without the fix.
- The concurrency proof is `prisma/race-check.ts` on real PG 16 (two sessions, an open transaction held for 1.5 s), with a negative control. It is not in `verify.ts` because it must commit rows (and `audit_logs` is append-only, so one override audit row stays); run it on a throwaway database and reseed. It is **not in CI yet**: devops can add it to the existing Postgres 16 job after `verify`.
- Not proved by any run: the per-job photo cap lock under two parallel announces (same mechanism, no second script written), deadlock behaviour with a multi-person API transaction in the wrong order (documented to backend), and behaviour on Neon's pooler in transaction mode (advisory transaction locks are safe there; session-level ones would not be, and none are used).
- Hash collisions of `hashtextextended` only make two people's bookings wait for each other for one transaction.

## Notes
- The lock is held until commit: backend should keep the booking transaction short.
- SEC-33 follow-on for backend: the manager delete route and the sweeper job (handoff). Deleting the object after the soft delete must be idempotent; rows with `status = PENDING AND deletedAt IS NOT NULL` are the retry list.
- Existing rows: no data migration. Old PENDING rows older than 1 hour simply stop counting; the first sweep clears them.

## SEC-32 options (preparation only, no change made)
Question: how long crew keep seeing a customer's address block (address, contact name, access notes, coordinates) after a job. Any option that limits the read must be mirrored in RLS for field roles, otherwise a direct API bypass or a bug in the service keeps the exposure. Two shapes in the database:
- **A. Window on `addresses` read** (what the review asks for): the field policy on `addresses` allows a row only if the person has an assignment to a job at that address that is open, or ended less than N hours ago (and starts no more than M hours from now). Pros: one place, covers every query. Cons: a crew member with two jobs at one address keeps access while either is in the window; per-row subquery cost (indexed by `job_assignments_user_slot_idx`); the job screen needs the address after completion for "navigate again" never, so safe to cut.
- **B. Column-level redaction through a view/function** (`app_crew_job_address(job)` returns address with `accessNotes` and contact name nulled outside the window, keeps the city and line 1 withheld): finer (line 1 stays for a day for disputes, contact and gate code do not) but the app must use it; the base table stays readable under A-style RLS unless also tightened.
- **C. Do nothing in the database, enforce in the API only**: cheapest, but breaks the project rule (RLS, not only app code).
Suggested defaults to decide: starts 24 h before the job, ends 48 h after DONE or CANCELLED (per the review), cancelled jobs lose access immediately, and deactivating a person ends access to open jobs. Needs from the owner: the two numbers and whether crew may still see the street (line 1) after the window. Once decided, db ships one migration (policy on `addresses`, plus an index if the EXPLAIN asks) and backend narrows `crew.service.ts` and the mapper in the same PR set.

## Anything backend or others must update
Backend: sweeper job + manager photo delete route + map the confirm error (`handoffs/2026-12-15-db-to-backend-security-fixes.md`). QA: `handoffs/2026-12-15-db-to-qa-security-fixes.md`. Security: no new table or policy; two functions added (`app_job_photos_expire_pending` is INVOKER with `search_path` pinned and PUBLIC revoked; the TTL function is IMMUTABLE and execute-granted to the app role only).
