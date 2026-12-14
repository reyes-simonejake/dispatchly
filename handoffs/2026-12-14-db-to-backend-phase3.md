# db -> backend
**Task:** Phase 3 database contracts (booking, scheduling, jobs). Branch `db/phase3-booking-jobs`, six migrations `20261214000100` .. `20261214000600`. Report: `roles/db/reports/2026-12-14-phase3-schema.md`.
**Regenerate the client:** `pnpm --filter @dispatchly/db generate`. All functions below are `EXECUTE` for `dispatchly_app` only and pin `search_path`. Cast uuid / timestamptz parameters. `count(*)` is `bigint`.

## 1. Contract enums to add in `packages/shared` (names match the Prisma enums)
- `TimeOffKind`: `VACATION | SICK | PERSONAL | OTHER`
- `TimeOffStatus`: `PENDING | APPROVED | REJECTED | CANCELLED`
- `PhotoKind`: `BEFORE | AFTER`
- `PhotoStatus`: `PENDING | READY`
- Schedule check kinds (text, not an enum): `DOUBLE_BOOKED | TIME_OFF | OUTSIDE_HOURS`

## 2. New columns
`cities.travelBufferMin` (0..240, default 30) | `checklist_items.required` (default true) | `quotes.acceptedByName, declinedAt, declineReason` | `jobs.cancelledAt, cancelReason` | `addresses.latitude, longitude` (both or neither) | `job_assignments.slotStart, slotEnd, active, overrideId` (database-owned: never write them).
New tables: `time_off`, `availability_windows`, `service_areas`, `checklist_templates`, `job_photos`, `job_status_events` (append-only, written by trigger), `schedule_overrides` (append-only), `user_rating_stats`.

## 3. Functions
| Call | Returns | Who |
|---|---|---|
| `app_schedule_check(user, city, start, end [, excludeJob])` | rows `kind, refId, startsAt, endsAt` (empty = free) | managers (42501 otherwise) |
| `app_schedule_override(job, user, start, end, reason)` | override id (uuid) | ADMIN, CITY_MANAGER; reason >= 5 chars; 22023-style errors when nothing to override |
| `app_crew_suggestion(city, service, start, end [, address, excludeJob, limit=8])` | `rank, userId, name, role, isFree, conflicts text[], distanceKm, rating, ratingCount, jobsThatDay` | managers of the city (42501 otherwise) |
| `app_job_checklist_apply(job)` | int rows copied (0 if the job already has items) | managers |
| `app_in_service_area(city, service, postcode)` | boolean (no area rows = unrestricted) | any session |
| `app_company_by_quote_token(token)` | company uuid or NULL | before a session (public quote link) |
| `app_quotes_expire_due()` | int expired | SYSTEM sweep per company |

## 4. Error mapping
- `23P01` exclusion_violation on `job_assignments` INSERT/UPDATE or on a `jobs` reschedule: person is busy -> HTTP 409 with the message (it names the clash) and the HINT. Never for STAFF/SUBCONTRACTOR: they get an RLS error (they cannot assign).
- `23514` check_violation: bad state move (SCHEDULED->DONE, back-steps, cancel without `cancelReason`, expired quote accepted, DONE with open required items) -> 409/422.
- `42501`: not allowed (crew editing server-stamped times, crew reopening, self-approving time off) -> 403.
- `23505` on `schedule_overrides`-linked insert: the override was already used.

## 5. Override flow
1. Try the assignment (or reschedule). 2. On `23P01` ask the manager for a reason. 3. `SELECT app_schedule_override(job, user, start, end, reason)`. 4. Repeat the SAME statement: the trigger attaches the override. An override is single-use, covers only that job + person + window, and is dropped if the job moves outside it. It writes an `audit_logs` row (action `OVERRIDE`).

## 6. Rules that are tighter now (what your code must respect)
- New jobs must be inserted `SCHEDULED`. Move one step at a time: SCHEDULED->IN_PROGRESS->DONE->PAID. Only a manager reopens (DONE->IN_PROGRESS). CANCELLED needs `cancelReason`; cancelled jobs free the slot.
- Crew: `startedAt`, `completedAt`, `onSiteMinutes` are stamped by the database from its clock; sending them is ignored, editing them later is refused.
- DONE needs every REQUIRED checklist item ticked; a service with an active template cannot be DONE with an empty checklist. `required` freezes when the job starts.
- Quotes: DRAFT->SENT->ACCEPTED|DECLINED|EXPIRED. Price, lines and token freeze once sent. ACCEPTED needs `acceptedByName` and a quote not past `validUntil`. A booking with `quoteId` needs an ACCEPTED quote of the same customer and city.
- Time off: a person requests their own; only a manager of a shared city decides (the database stamps `decidedById/decidedAt`); nobody decides their own request except ADMIN.

## 7. Photos (metadata only)
Server builds `storageKey = jobs/<companyId>/<jobId>/<photoId>.<jpg|png|webp|heic>`; mime allow-list; 1..10485760 bytes; max 40 live photos per job. Crew insert PENDING while the job is SCHEDULED/IN_PROGRESS, then confirm READY (own row only). Signed URLs: one key, <= 5 minutes, issue only after reading the `job_photos` row under the caller's RLS context. Subcontractors never get other crews' photos.

## 8. Existing API tests
Ran `apps/api` integration tests on a throwaway PGlite with the new migrations and seed: 13 files, 150 passed, 2 skipped, none broken (the two Redis suites were not run; no Redis). No change needed in `apps/**`.

## 9. Seed fix (QA finding)
`GET /leads/:id` returned 500 because seeded `lead_routing_decisions.candidates` lacked `openLeads`. Fixed in `prisma/seed.ts`: every candidate now has `userId, name, eligible, selected, reasons, openLeads, capacity, weight`; `verify.ts` checks the shape. Reseed to pick it up.
