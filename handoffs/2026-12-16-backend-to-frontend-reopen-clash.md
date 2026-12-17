# backend → frontend
**Task:** add an override prompt to the reopen dialog (no code from backend; `apps/web` is yours).
**Why:** `POST /jobs/:id/reopen` can now answer 409 `schedule_conflict` when the crew has another job, time off or is off shift at that time.
**Exact change needed / how to run:**
- Request is now `{ reason, override?: { reason } }` (`ReopenJobInput` in `@dispatchly/shared`, `override` optional).
- On 409 with `code: "schedule_conflict"`: keep the dialog open, list `conflicts[]` (`userName`, `kind`, `startsAt`, `endsAt`), and if `overrideAllowed` is true show a second required field "Why reopen anyway?" (5 to 500 characters, same wording and component as the booking override). Submit the SAME request again with `override: { reason }`. The page only opens for managers, so `overrideAllowed` will be true.
- Reopen is only offered for DONE jobs. A SCHEDULED job now returns 409 `job_invalid_transition` (it used to start the job), so hide the reopen action unless the status is DONE.
- Validation errors stay 400 `validation_failed`. Mock mode: mirror the same rules (clash, then override with a reason) so the demo matches the real API.
**Acceptance:** conflict shown with names and times, override needs a reason, success closes the dialog and the job shows In progress.
**Link:** roles/backend/reports/2026-12-16-reopen-clash-override.md
