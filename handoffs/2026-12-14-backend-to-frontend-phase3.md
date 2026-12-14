# backend -> frontend
**Task:** Phase 3 API. Contract in `packages/shared` (`quotes.ts`, `jobs.ts`, `scheduling.ts`, `problem-codes.ts`); live docs at `/docs`. Report: `roles/backend/reports/2026-12-14-phase3-api.md`.

- Quote flow: `POST /quotes` (send `priceItemId` + `qty`; never a price), `POST /quotes/:id/send` returns `publicToken` (share link = your public route + token). Customer page: `GET /public/quotes/:token`, then `POST .../accept { name }` or `.../decline`. Show `canRespond` and `status` (EXPIRED appears at once).
- Booking: `POST /bookings`. On 409 `schedule_conflict` render `conflicts[]` (userName, kind, startsAt, endsAt). If `overrideAllowed`, ask for a reason (5+ chars) and resend the SAME body with `override: { reason }`. 422 `outside_service_area`: offer `allowOutsideArea: true`.
- Slot picking: `GET /schedule/check` (free vs conflicts) and `GET /schedule/crew-suggestions` (`explanation` is ready-made plain language).
- Crew app: `/crew/jobs/today`, start, tick, finish. 409 `job_checklist_incomplete` means required items are open. Crew views contain no prices or customer data by design.
- Photos: POST announce, `PUT` bytes to `upload.url` with `upload.headers` (content type must match), POST confirm, then `GET .../url` for a 5-minute link. Never cache or store the link.
- New codes: see `Phase3ProblemCode`. Deposit is `depositMinor` (30%), `balanceMinor` the rest.
