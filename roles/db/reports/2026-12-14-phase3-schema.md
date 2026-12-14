# DB report: Phase 3 (booking, scheduling, jobs)
Branch `db/phase3-booking-jobs`. Verify: 115/115 on a fresh migrate + seed (PGlite with btree_gist); fails on main's schema. api integration tests: 150 passed, 2 skipped (no Redis suites).

## Migrations (new, hand-written, each with a DOWN block; DOWN blocks run in reverse order and leave a schema identical to main's)
1. `20261214000100_scheduling_data`: time_off, availability_windows, service_areas, checklist_templates, `cities.travelBufferMin`, `checklist_items.required`, `app_job_checklist_apply`, `app_in_service_area`.
2. `20261214000200_quote_acceptance`: acceptance/decline fields, transition + freeze trigger, expiry sweep, token lookup, booking-needs-accepted-quote guard.
3. `20261214000300_job_state_machine`: cancel fields, `jobs_state_machine`, DONE guard (required items, template), append-only `job_status_events`.
4. `20261214000400_job_photos`: metadata table, key/mime/size CHECKs, 40 cap, crew RLS.
5. `20261214000500_double_booking_guard`: btree_gist exclusion on person + time (+ city travel buffer), `schedule_overrides` (append-only, audited), `app_schedule_check`, `app_schedule_override`.
6. `20261214000600_crew_suggestion`: coordinates, `user_rating_stats`, `app_distance_km`, `app_crew_suggestion`.

## Indexes
`job_assignments_user_slot_idx` (userId, slotStart) WHERE active; exclusion index `job_assignments_no_double_booking`; time_off (userId, startsAt, endsAt); job_photos (jobId, kind, createdAt); job_status_events (jobId, at); `quotes_open_expiry_idx`; unique service_areas / checklist_templates. EXPLAIN (seq scan disabled) checks in verify confirm each is used.

## Decisions
- Busy window = job + city travel buffer, stored on the assignment and owned by a trigger. Override rows are single-use and tied to job + person + window; the trigger also checks against overridden rows so a normal booking cannot overlap one.
- Crew cannot create assignments, so they never see clash details (BEFORE trigger runs ahead of RLS WITH CHECK).
- `customerId` is not frozen on non-draft quotes (customer merge re-points it).
- Cancelled jobs hold no slot. Reopen (DONE -> IN_PROGRESS) is manager-only.
- Seed stays deterministic (no new PRNG draws); fictional PHP data.
- Extra fix (QA): seeded routing candidates now carry `openLeads` (full `RoutingCandidate` shape); verify checks it.

## Not done
- No Redis-backed API suites run (no Redis). No Neon use. Signed-URL issuing is backend's job (rules in README + handoff).

## Backend must update
See `handoffs/2026-12-14-db-to-backend-phase3.md`: contract enums, 23P01 -> 409, override flow, photo key format.
