# db -> security
**Please review** (branch `db/phase3-booking-jobs`, migrations 20261214000100..600):
- SECURITY DEFINER: `app_schedule_check`, `app_user_visible`, `job_assignments_slot` trigger, `job_status_events_write`, `job_photos_guard`, `bookings_quote_guard`, `app_company_by_quote_token`. All pin `search_path = public, pg_temp`, EXECUTE revoked from PUBLIC.
- Info leak closed: a BEFORE trigger runs before an INSERT RLS check, so the slot trigger returns early for non-managers; crew get the RLS refusal, never a busy window. A job id appears in a clash message only if the other job's city is visible to the caller.
- Subcontractor: no money column except own `job_assignments.payoutMinor`; `app_crew_suggestion` / `app_schedule_check` refuse them; verify scans every money-looking column.
- Append-only: `job_status_events`, `schedule_overrides` (no UPDATE/DELETE, owner included). Override audit row written by trigger with the actor.
- Photos: bytes never in the DB; key bound by CHECK to company/job/photo id; signed-URL rule (one key, <= 5 min, after an RLS read) must be enforced by backend.
- Open point: `quotes.publicToken` lookup (`app_company_by_quote_token`) returns only a company id; rate-limit it in the API.
