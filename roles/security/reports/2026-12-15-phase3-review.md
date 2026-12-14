# security: Phase 3 review (quotes, public accept, booking, scheduling guard, jobs, crew, photos)

**Status:** done
**Skills used (in order):** `security-review` (the merged diff of PR #59 was read in full against `7b7443b`), `owasp-security`, `typescript-react-reviewer` (no Phase 3 web code on `main`: nothing to review client side)
**MCPs used:** none (no new library behaviour was relied on without running it)
**Files changed:** this report and `handoffs/2026-12-15-security-to-{backend,db,devops,qa}.md`. No application code, tests, migrations or config.
**Scope:** `origin/main` at `5696326` (PRs #57, #58, #59). Phase 3 migrations `20261214000100` to `600`, `apps/api/src/{quotes,bookings,scheduling,jobs,photos}`, `common/{json-only,db-errors,problem-details}.ts`, `config/env.ts`.

## How findings were verified

- **Run:** the real API (`AppModule` + `configureApp`) over HTTP with supertest against all 36 migrations on `main`, applied to a throwaway PGlite served on `127.0.0.1:55490` (started and stopped by this review; ports 5173, 5199, 5321, 5330 untouched). Probe tests lived only in a scratch worktree and are not committed.
- **Run:** existing suites on that setup: API unit 398 passed (41 files); integration `phase3` 28, `security-staff` 9, `security-rls` 57, `rls` 15, `openapi` 2, all passed. Each file was run on a fresh database (PGlite keeps prepared statements across connections, so a second file in one run fails with `42P05`: a harness limit, not a product bug). The Redis suites were not run (no Redis).
- **Run:** `pnpm audit --prod` (clean), a pattern grep of the Phase 3 diff for keys and tokens (nothing; the only hit is a test constant).
- **Reading:** everything marked "reading".

**Exposure:** nothing is deployed (no deploy workflow, `roles/devops/deploy-plan.md` is "plan only"). No finding is exploitable on a live system today.

## Verdict

No Critical or High. The core controls hold: tenant isolation, crew data scoping, the override rules and the public quote surface are sound. One Medium is a real gap in the upload control you asked about (the file can be swapped after the type check). Fix SEC-29 before Phase 3 is called done; SEC-30 to SEC-32 are small and should go in the same pass. The rest can follow before a hosted deploy.

| ID | Sev | One line | Proof | Owner |
|---|---|---|---|---|
| SEC-29 | Medium | The upload link can be used again after the photo is READY: bytes are replaced after the magic-byte check | run | backend |
| SEC-30 | Low | A NUL character in a public quote token, typed name or reason gives 500 instead of a uniform 404 or 400 | run | backend (shared) |
| SEC-31 | Low | Quote tokens and signed photo links are written to error logs (path of any 5xx) | reading | backend |
| SEC-32 | Low | Crew keep customer address, contact name and access notes for every past job, with no look-back limit | run / reading | backend + db |
| SEC-33 | Low | Abandoned PENDING photos never expire and count toward the 40-per-job cap | run | db + backend |
| SEC-34 | Low | An override row and a normal booking can race past each other (exclusion constraint skips overridden rows) | reading | db |
| SEC-35 | Low | Reopen needs no reason and wipes `completedAt` and `onSiteMinutes` (the pay basis) | reading | backend |
| SEC-36 | Low | The quote expiry sweep audits only the first 500 expired quotes of a run | reading | backend |
| SEC-37 | Low | The local photo store is the only driver, has no production guard, and `.data/` is not git-ignored | reading | devops + backend |

---

### SEC-29 [Medium] Upload ticket reusable after confirm: stored bytes can change after the type check (CWE-367, CWE-434, A06:2025)
**Location:** `apps/api/src/photos/local-storage.controller.ts:34-48` (PUT checks token, content type and length only), `apps/api/src/photos/local-storage.ts:81-99` (`rename` overwrites), `apps/api/src/photos/photos.service.ts:95-100` (sniff happens once, at confirm), `apps/api/src/photos/storage.port.ts:5-9`
**Attack (run):** staff1 announced a PNG, PUT valid PNG bytes (204), confirmed (READY), then sent a second PUT to the same URL with `content-type: image/png` and the body `<html><script>alert(document.domain)</script></html>`: 204. A manager's download link then returned those bytes, `content-type: image/png`, `x-content-type-options: nosniff`. The token is valid for 5 minutes and is not single-use; the database rule "crew cannot change a confirmed photo" (`job_photos_guard`) only covers the metadata row, not the object. Nothing here is script execution (the type is image and `nosniff` is on), but it defeats the "READY only after the magic-byte check" rule and lets an assigned crew member change evidence photos that a manager already saw, up to the size announced. With the future S3 adapter the same applies unless the signed PUT is conditional.
**Fix (backend):** make the object write-once. Local store: open the final path with exclusive create (or `link` the temp file and fail on `EEXIST`) so a second PUT is 409. Contract for every adapter (add to `storage.port.ts`): the signed PUT must refuse overwrite (S3 `If-None-Match: *`, or a unique key per attempt). Also treat the token as single-use by refusing a PUT once the row is READY (look the row up by key). Add a test: second PUT after confirm is refused and the bytes are unchanged.

### SEC-30 [Low] NUL character in public input gives 500, not the uniform 404 or 400 (CWE-20, CWE-209, A10:2025)
**Location:** `apps/api/src/quotes/public-quotes.controller.ts:11` (token schema), `apps/api/src/quotes/quotes.service.ts:142` (token goes to Postgres), `packages/shared/src/quotes.ts:87-96` (name, reason)
**Evidence (run):** `GET` and `POST .../accept` on `/public/quotes/%00` returned 500. `POST .../accept` with a valid token and `name: "Eve\u0000Mallory"` returned 500, and so did `decline` with `reason: "no\u0000"` (Postgres refuses 0x00 in text). A token longer than 100 characters returns 400 `validation_failed`, not the documented "same 404". The 500 body is generic (no internals), so this is not a data leak. The controller promises "a malformed token must look exactly like an unknown one"; here an anonymous caller can tell, and can raise 5xx noise and error logs at will (see SEC-31).
**Fix (backend):** in the token pipe, 404 anything that is not 20 to 100 characters of `[A-Za-z0-9_-]` (do not 400). In `packages/shared`, reject `\u0000` in every free-text schema (a shared `safeText()` refinement), so the same class of 500 is closed on all routes.

### SEC-31 [Low] Credentials in the URL path are logged on any 5xx (CWE-532, A09:2025)
**Location:** `apps/api/src/common/problem-details.ts:100` (logs `path: req?.path`), `:46-56` (`instance` echoes the path); routes `public/quotes/:token/*` and `storage/local/:token`
**Scenario (reading):** the global filter logs `path` for every 5xx. For the public quote routes that path holds the customer link secret (valid for the life of the quote and readable after); for `storage/local/:token` it holds a 5-minute photo link. A database blip during accept, or SEC-30, writes live tokens to the log sink. Log readers (and a log vendor) could then open quotes, which show names, line items and prices, or accept for the customer. Not reachable from outside by itself.
**Fix (backend):** log the route pattern (`req.route?.path`, e.g. `/public/quotes/:token/accept`) instead of the raw path, or mask the last segment for those prefixes. Same for `instance` in 5xx bodies. Add a unit test that a 5xx on a token route logs no token.

### SEC-32 [Low] Crew keep access to customer details of every past job (CWE-285, GDPR data minimisation)
**Location:** `apps/api/src/jobs/crew.service.ts:40-48` (`from` has no lower bound), `apps/api/src/jobs/job-mapper.ts:49` (`address` with `contactName`, `accessNotes`, coordinates), `prisma/migrations/20261214000300_job_state_machine/migration.sql` and `jobs_field_read` (the assignment never expires)
**Scenario (run for the window, reading for the history):** `GET /crew/jobs?from=...&to=...` accepts any 31-day window, and `GET /crew/jobs/:id` works for any job the person was ever on, DONE, PAID or CANCELLED included. A subcontractor who leaves the company's panel keeps the home address, the contact name and the gate code of every customer they ever served until an admin unassigns them. No pricing or other crew is exposed (checked), so impact is limited to the customer's own location data, but this is what SPEC section 3 and the minimal-collection rule are meant to prevent.
**Fix (backend + db):** crew see a job's address block only from 24 hours before start until 48 hours after completion or cancellation (otherwise address line 1 withheld and `accessNotes` null); limit `from` to about 7 days back; on deactivating a crew account, revoke assignments to open jobs. Mirror the time window in the RLS policy for `addresses` read by field roles.

### SEC-33 [Low] PENDING photo rows never expire and fill the 40-per-job cap (CWE-770, A06:2025)
**Location:** `prisma/migrations/20261214000400_job_photos/migration.sql:75-77` (`job_photos_guard` counts all non-deleted rows), `:56` (`job_photos_pending_idx` exists for "housekeeping" but nothing uses it)
**Evidence (run):** a STAFF member announced photos in a loop without uploading: 39 more PENDING rows were created (one READY photo existed) and the next announce returned 409 `photo_limit_reached`. The per-user limit is 120 link requests an hour, so one assigned crew member blocks all legitimate evidence photos for a job, and a manager cannot clear it (no delete). Photo create also leaves orphaned objects if bytes were uploaded and never confirmed.
**Fix (db + backend):** count only READY rows plus PENDING rows younger than 1 hour; add a sweeper (the quote sweep pattern) that soft-deletes PENDING rows older than 1 hour and removes the object; let a manager soft-delete a photo.

### SEC-34 [Low] Normal booking and overridden booking can race (CWE-362, A06:2025)
**Location:** `prisma/migrations/20261214000500_double_booking_guard/migration.sql` constraint `job_assignments_no_double_booking` (`WHERE active AND overrideId IS NULL`) and trigger `job_assignments_slot` (the cross-check reads committed rows only)
**Scenario (reading, not run: PGlite serialises connections):** the exclusion constraint ignores rows that carry an override, and the trigger's check for those runs under READ COMMITTED without a lock. If a manager inserts an overridden assignment for person P at the same moment another manager inserts a normal overlapping one, neither sees the other and both commit. The result is a double booking with no override reason for one of them. Needs two managers acting on the same person in the same few milliseconds.
**Fix (db):** take `pg_advisory_xact_lock(hashtextextended(NEW."userId"::text, 0))` at the top of `job_assignments_slot` before the overlap read, so assignments for one person serialise. Verify on real Postgres with two concurrent sessions.

### SEC-35 [Low] Reopen needs no reason and erases the on-site time (CWE-778, A09:2025)
**Location:** `apps/api/src/jobs/jobs.controller.ts:88-96`, `apps/api/src/jobs/jobs.service.ts:198-200`, `prisma/migrations/20261214000300_job_state_machine/migration.sql` (`completedAt` and `onSiteMinutes` set to NULL on reopen)
**Scenario (reading):** reopen is manager-only and audited (a status event and an audit row), but it carries no reason, and it clears `completedAt` and `onSiteMinutes`, which Phase 4 will use for pay runs and payouts (SPEC lines 93-94). A manager can reopen and finish again, and the database lets a manager (not crew) supply the times, although no API route exposes that today. Cancel requires a reason; the more sensitive reopen does not.
**Fix (backend):** require `{ reason }` (3 to 500 characters) on reopen and write it to the audit row; keep the previous `completedAt` and `onSiteMinutes` in the audit `before` so the history survives.

### SEC-36 [Low] Quote expiry sweep audits only a part of what it expires (CWE-778, A09:2025)
**Location:** `apps/api/src/quotes/quotes.service.ts:219-225`; `prisma/migrations/20261214000200_quote_acceptance/migration.sql` `app_quotes_expire_due()` (no limit)
**Scenario (reading):** the sweep reads at most `EXPIRY_BATCH` = 500 due quotes to audit, but the database function expires every due quote of the company. After an outage of the worker, quotes beyond the first 500 become EXPIRED with no audit row (the status change is also invisible in the timeline).
**Fix (backend or db):** have the function take a limit and return the ids it changed (`UPDATE ... RETURNING id`), then audit exactly those.

### SEC-37 [Low] Local photo store: no production guard, `.data/` not ignored (CWE-1188, CWE-312)
**Location:** `apps/api/src/config/env.ts:188-190` (`STORAGE_DRIVER` can only be `local`, default `.data/photos`), `apps/api/src/photos/photos.module.ts:20-30`, `/.gitignore` (no `.data` entry)
**Scenario (reading):** (a) there is no S3-compatible adapter, so a hosted deploy would keep customers' home photos on the container disk, served by the API, with no encryption at rest and no backup. Nothing stops `NODE_ENV=production` from booting that way, and without `STORAGE_SIGNING_SECRET` each instance signs with its own random key (links break across instances, only a warning is logged). (b) The default directory is relative to the API working directory and is not git-ignored, so a local demo run followed by `git add -A` commits real-looking customer photos to a public repo.
**Fix (devops + backend):** add `.data/` to `.gitignore` now; in `env.ts` make `STORAGE_SIGNING_SECRET` required and refuse `STORAGE_DRIVER=local` when `NODE_ENV=production` unless an explicit `STORAGE_ALLOW_LOCAL_IN_PRODUCTION=true` is set; write the S3 adapter (private bucket, per-key presign, conditional PUT, server-side encryption) before the first hosted photo.

---

## Areas with no findings (what was checked)

### 1. Photo upload validation
- **Type allow-list (run, reading):** `image/jpeg|png|webp|heic` only, in the Zod schema (`packages/shared/src/jobs.ts:8`), again in `uploadProblem`, again in the DB CHECK `job_photos_mime`. SVG got 400. A client `storageKey` or any extra field got 400 (strict schema).
- **Size caps (run, reading):** 1 byte to 10 MiB in Zod, service and CHECK `job_photos_size`; the PUT needs a `content-length` within the signed `max` and counts the real bytes while streaming (a longer body than announced gets 413 and the temp file is removed). The 40-per-job cap holds (run: 409 `photo_limit_reached` at the 40th) and is enforced in a trigger, not only the API. The trigger count is approximate under concurrency (accepted by db; see SEC-33 for the abuse side).
- **Magic bytes (run):** a non-image body is discarded at confirm (`phase3.int` "a file that is not what was announced"); JPEG, PNG, WebP and HEIC signatures are checked against the announced type. Gap: only at confirm time (SEC-29).
- **Server-built key and path traversal (reading, run):** the key is built only from three server-held UUIDs (`storageKeyFor` throws otherwise), the DB CHECK `job_photos_key_bound` pins the exact shape (the verify suite tries `..` and another job's key), `isWellFormedKey` is a strict regex whose character class has no `.` or `/`, and `LocalStorage.pathOf` also checks the resolved prefix. Token claims are re-checked with the same regex after the signature. No client text reaches a path.
- **Content-type spoofing (run):** a PUT with a different `content-type` than the ticket got 415; the served `content-type` comes from the key's extension, with `nosniff`, `private, no-store` and `inline`. Polyglot files are served as images, which is harmless with `nosniff`.
- **`PUT /storage/local/` exemption in `json-only.ts` (reading):** limited to PUT under that prefix, no cookies exist so CSRF does not apply, and the token still binds key, type and size.

### 2. Signed URL scope and lifetime
- **Lifetime (run):** `expiresAt` is at most 5 minutes (`clampUrlTtl`, test asserts it); expired and tampered tokens were 404 (run); the HMAC is SHA-256 with a constant-time compare, one key per token, one operation per token. `STORAGE_SIGNING_SECRET` must differ from the JWT secrets and pass the weak-secret check.
- **Issued after an RLS read as the caller (run):** download reads the photo row through the caller's transaction first. staff2 (not on the job), the subcontractor, and manager B all got 404 for ticket and link; jobId and photoId are matched together, so a photo from another job is a 404. Cross-company reuse is impossible because the key carries the company and the row is hidden by RLS.
- **Local adapter exposure (reading):** the two routes are public by design, rate-limited and fail closed, 404 on any bad token without saying why, and absent in OpenAPI. See SEC-37 for the deploy side.

### 3. Public quote accept and decline
- **Entropy (reading):** the token is Prisma `uuid()` (random v4, 122 bits) in the app, unique-indexed, and HMAC-derived (43 characters) in the seed; never listed and not returned for DRAFT.
- **Enumeration (run):** unknown, mistyped, and path-like tokens are one identical 404 body; the response for a draft is the same code path. Per-IP limit on every route (30 and 10 a minute) and 20 answers an hour per token, both closed when Redis is down. Guessing 122 bits is not feasible. Exceptions: SEC-30.
- **Replay and state (run, reading):** accept is idempotent, a different answer after the first is 409, and `updateMany ... WHERE status = 'SENT'` makes concurrent accept and decline race safely; expiry is checked in the API and again by the `quotes_guard` trigger. The price is frozen after send by trigger (tested in the verify suite).
- **What the public response reveals (run):** company name, customer first name, lines, totals, dates. No ids, address, phone, email, city, lead or staff name (test asserts it; `PublicQuote` is the only shape returned).
- **Open design note (not a vulnerability):** the link is a bearer credential that stays readable after the answer, and acceptance needs only a typed name. If a quote is forwarded, anyone holding it can accept. A one-time code to the customer's phone before accept is the usual hardening; decide in Phase 4 with payments.

### 4. Subcontractor and STAFF data exposure
- **Crew responses (run, reading):** `CREW_JOB_SELECT` is an explicit select with no customer, booking, quote, invoice, assignment or user relation; the response is parsed through a strict schema on the way out. A probe found no price, payout, customer name, phone, email or other crew member in `GET /crew/jobs/:id` (the only customer-derived fields are the address block, see SEC-32). Status history shows the actor only as `byMe`. Photos show `mine` only.
- **Errors (run):** a job that is not yours and a job that does not exist return the same 404 body; the subcontractor got 403 `role_forbidden` on `/jobs`, `/quotes`, `/schedule/*`, cancel and reopen. The 409 `schedule_conflict` payload (crew names, job ids of the clash) is only produced for ADMIN and CITY_MANAGER routes; the database slot trigger returns early for non-managers so crew get the RLS refusal, never a busy window; `23P01` messages are never echoed.
- **Suggestions and `/schedule/check` (run, reading):** manager-only, return id, name, role, distance, rating and the conflict kinds, no pay rate, phone or email. Manager B asking about a city-A person got 422, so they cannot probe another city's crew.
- **STAFF scope (reading):** quotes for STAFF are limited to their own leads by RLS and the API refuses a STAFF quote without a lead.

### 5. Schedule override, reopen, cancel
- Manager-only at three layers: `@Roles` on every route that takes `override`, `app_schedule_override` refuses any role but ADMIN and CITY_MANAGER (SYSTEM too), and the INSERT policy on `schedule_overrides` requires a manager and `actorId = app_user_id()`. Staff cannot forge one: no crew route accepts an `override` field and extra fields are 400.
- Reason: min 5 characters in Zod, in the function and in CHECK `schedule_overrides_reason_len`. Recorded with actor, window and the conflicts as evidence; the audit row is written by a trigger so it cannot be skipped; the row is append-only for every role (verify suite). One override per assignment (unique index), covers one job and person, and stops covering the row if the job moves outside its window.
- Reopen and cancel: manager-only in the pure state machine and in the DB trigger (crew reopen: 403 `job_reopen_forbidden`; crew cancel: no route). Cancel needs a reason. See SEC-35 for the reopen reason.
- Notes (info, no action): `app_schedule_override` trusts the `p_start` and `p_end` it is given and the override survives an unassign and re-assign of the same person to the same job. The API always passes the job's own times and the re-assign path still shows the conflict first, so this is only reachable by a future caller that bypasses `ScheduleGuard`.

### 6. Tenant isolation and RLS on new tables, SECURITY DEFINER
- Every new table (`time_off`, `availability_windows`, `service_areas`, `checklist_templates`, `job_photos`, `job_status_events`, `schedule_overrides`, `user_rating_stats`) has RLS enabled, a `companyId` and composite foreign keys that bind the child to the same company and city. No DELETE grant on photos, time off, status events, overrides; the verify suite asserts it and tries the negative cases (crew insert on a job they are not on, forged key, second override, edit and delete of append-only rows). Time-off decisions are stamped by trigger and a manager cannot decide their own.
- SECURITY DEFINER functions (`app_schedule_check`, `app_user_visible`, `app_company_by_quote_token`, `job_assignments_slot`, `jobs_sync_assignments`, `job_status_events_write`, `job_photos_guard`, `bookings_quote_guard`, `schedule_overrides_audit`, `jobs_status_guard`) all pin `search_path = public, pg_temp`; the callable ones revoke PUBLIC and grant only `dispatchly_app`; those that return data check the manager role and city first. `app_company_by_quote_token` returns only a company id. `app_crew_suggestion` and `app_schedule_override` are SECURITY INVOKER by design, so RLS applies.
- Existing negative tests are good (phase3.int and verify.ts "who sees what"). Gaps for qa are in the handoff.

### 7. Booking atomicity, state machine, IDOR, mass assignment, error leakage
- **Atomicity (run, reading):** booking, job, checklist copy, crew and lead change run in the one request transaction; a conflict leaves nothing behind (test asserts zero rows). Double submit: `bookings.quoteId` is unique (409 `booking_exists`, and the `23505` is mapped); the exclusion constraint makes two concurrent inserts for one person collide. Not tested under real concurrency (SEC-34).
- **State machine (run):** the pure judge and the trigger agree; skipping a step, SCHEDULED to DONE, a crew reopen, edits to a PAID or CANCELLED job and direct inserts as DONE are refused; the DB stamps start and finish times for crew; `required` is frozen once a job starts. PAID is unreachable through this API.
- **IDOR (run):** every new route was exercised with another city's manager, another crew member and the subcontractor; all gave 404 or 403 with no existence leak. Child ids are always matched with their parent (`{ id: photoId, jobId }`, `{ id: itemId, jobId }`, address of the same customer and city, price items of the same city).
- **Mass assignment (run):** every body is a strict Zod object; `status`, `totalMinor`, `storageKey`, `override` on the wrong route all got 400.
- **Error leakage (run, reading):** database errors map to fixed text; the 500 body is generic; the 23P01 message with user and job ids is never echoed. SEC-30 and SEC-31 are the exceptions.
- **Money (reading):** price-list lines take the price from the database; custom lines and discounts are manager-only; totals are computed server side in integer centavos with range checks; line quantity is capped at 999 and 30 lines.

### 8. Dependencies and secrets of the new code
- No new dependency in the Phase 3 diff (`package.json` and the lockfile are unchanged). `pnpm audit --prod`: no known vulnerabilities.
- No secret, key or token in the diff (grep), no secret in the OpenAPI examples or logs; the signing secret is validated and never logged. `.env.example` is still the only committed env file. Nothing from Phase 3 reaches the web bundle (no client code on `main`).
- Payments and webhooks: not in Phase 3 (no code). Personal data: the quote keeps only the typed acceptance name (no IP or user agent), notes are not copied into audit rows, and the public page shows a first name only. GDPR export and erase (SEC-19) are still open and now also cover quotes, addresses and photos.

## Not reviewed

- Real Redis and BullMQ (rate limit counters, the quote sweep worker), real Postgres under concurrent load, and the hosted storage adapter (it does not exist yet).
- Phase 3 web work (quote page, calendar, crew view): not on `main`.
- Open items from earlier reviews (SEC-16 to SEC-27) were not re-verified here, except that nothing in Phase 3 touches them.

## Before Phase 3 can be called done

1. Fix SEC-29 (write-once upload) and add its regression test.
2. Fix SEC-30 and SEC-31 (uniform 404 for a bad token, no NUL, no token in logs): small and on the public surface.
3. Add `.data/` to `.gitignore` (SEC-37, one line) and decide SEC-32 (how long crew keep an address).
4. SEC-33 to SEC-36 and the rest of SEC-37 can wait for a Phase 3 follow-up, but must be done before a hosted deploy that holds real photos.
